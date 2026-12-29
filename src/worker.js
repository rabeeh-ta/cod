// Saltline on Cloudflare.
//   Worker          — serves the game (static assets) and a small API.
//   Room (DO)       — one Durable Object per room code. Holds up to 10 WebSockets, relays each player's presence
//                     (position, aim, hits, …) to everyone else, and relays WebRTC signalling for voice chat.
//   Matchmaker (DO) — one per continent, map and mode. Knows the public rooms there and how full they are, so quick
//                     play can drop a player into an open match on the map and mode they picked, or start a new one.
//   Census (DO)     — one for the whole game. Every room, public or private, reports its player count here, so the
//                     first screen and the HUD can show how many people are online and where.
//
// API
//   POST /api/quick   {map?, mode?, build?} -> 200 { code, map, mode, build }   quick play: an open public room near you, on that map,
//                                                                 for that mode (Team deathmatch players meet only each other)
//   POST /api/rooms   {map?, mode?, build?} -> 201 { code, max, map, mode, build }  create a private room on that map
//   GET  /api/rooms/:code        -> 200 { exists, players, max, map, mode, build }  check before joining (the page loads the room's map)
//                                   A room starts on the map it was made with; anyone in a private room can change it
//                                   (the 'map' message below). No map, or one this server doesn't know, means the harbour ("terminal"). mode is 'dm' (Deathmatch) or 'tdm' (Team
//                                   deathmatch): the mode a room opens on; players in a room can still pick either.
//   GET  /api/rooms/:code/ws     -> WebSocket upgrade            join (?peer=…&uid=…&k=…; k is the tab's own secret:
//                                   while a socket that came with one is in the room, its peer id is only given
//                                   to the same k. Pages from before k send none and work as they did)
//   GET  /api/ice?room=CODE      -> 200 { iceServers }           STUN for voice, for pages from before the room's own
//                                   answer below. TURN credentials (when a key is configured) go only to a player
//                                   connected to the room, over its socket: {t:'ice'}
//   GET  /api/online             -> 200 { online, dm:{players, matches}, rooms:{players, rooms} }
//                                                                 players connected right now: in quick-play
//                                                                 Deathmatch (public rooms) and in private rooms
//
// Wire protocol (JSON text frames; "ping" -> "pong" is answered without waking the object)
//   server -> client  {t:'hello', you, j, code, max, now, map, peers:[{peer, by, j, p}]}   j: the order players came in
//                     {t:'join', peer, by, j} · {t:'leave', peer} · {t:'p', peer, d, full?} · {t:'sig', from, d}
//                     {t:'map', map, peer}   the room's map changed (to everyone, the one who changed it too): every
//                                            page reloads into it
//                     {t:'error', code}  followed by a close (4000 bad request, 4001 full, 4003 taken: that peer id
//                                        belongs to a tab with another key, 4004 no such room)
//                     other closes: 4008 flooding, 4009 replaced by a newer socket of the same peer id
//                     {t:'ice', iceServers, ttl?}   voice servers, to the one who asked; ttl: seconds the TURN
//                                                   credentials in it stay good (none: STUN only, no end)
//   client -> server  {t:'p', d:{…changed presence keys…}, full?:true} · {t:'sig', to, d}
//                     {t:'ice', d:{}}         voice servers for this player
//                     {t:'map', d:{map}}      change a private room's map (public rooms keep theirs: quick play finds them by map)
//
// Guns on the ground. A player who goes down drops their guns, and anyone can pick one up in exchange for what they hold.
// The room keeps the list (in storage: it outlives hibernation) and is the referee: the first take of an item wins, so
// two players can never both walk off with the same gun. Items last DROP_TTL_MS, pruned whenever the list is read.
//   item  {id, g, m, r, x, y, z, yw, rd, md, at, by, tk?, of?}   g rifle|shotgun|sniper|knife, m rounds in it, r spare
//                                  rounds that go with it, rd the round and md the mode it was dropped in, at the server's
//                                  time, by who dropped it; tk/of on an item put down in a swap: who took what (a page
//                                  whose answer was lost settles its swap from the next list)
//   client -> server  {t:'drop', d:{items:[{g,m,r,x,y,z,yw,rd,md}]}}   at most 3 at a time
//                     {t:'take', d:{id, put?:{g,m,r}}}   take an item; put goes down where it lay
//                     {t:'drops', d:{}}                  ask for the list again
//   server -> client  {t:'drops', now, add?:[item], took?:{id, by, item}, fail?:id, list?:[item]}   add and took go to
//                     everyone (the sender too); fail and list only to the one who asked. hello carries drops:[item]
// One player's share of it is limited (see MAX_DROPS_EACH, the budgets and GUN_ROUNDS below): a drop over the budget
// is not made, a take over it is answered with fail, and rounds over what a gun holds are left out.
//
// Team talk (Team deathmatch; web/agent.js uses it, a person's page takes no notice). It is passed on to the sender's own
// side and to nobody else: not to the other side, not to a watcher. The presence would not do for it, as everyone gets that.
//   client -> server  {t:'team', d:{k, …}}   k one of TEAM_CALLS below, checked field by field in teamCall
//   server -> client  {t:'team', from, now, d}   to every player of that side, the sender too (so they know it went out).
//                                  A plan's start is stamped here, so that every page starts on the same moment
// Free text ('text') goes only in private rooms: in an open match the team mates are strangers, and what they write would be
// read by somebody else's AI. Nothing of it is kept.
//
// Presence is whatever the game sends, within limits: MAX_KEYS keys with short plain names (a key over them is left
// out, the rest of its message goes on), and a whole state no bigger than one message (a message that would make it
// bigger is neither kept nor passed on).

import { DurableObject } from "cloudflare:workers";

const MAX_PLAYERS = 10;
// Watchers (web/watch.js) sit in a private room beside its players and only ever listen: they are sent what the players
// are sent, and nothing they send is read. They take no player's place, are in nobody's list and are not counted as
// players anywhere; the players are told how many there are. Open matches have none: a watcher sees everybody, and could
// tell a friend who is playing. Every watcher is one more copy of every message the room sends, hence the limit
const MAX_WATCHERS = 10;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I — easy to read aloud
const CODE_LEN = 6;
const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
const PEER_RE = /^[a-z0-9]{6,16}$/;
const UID_RE = /^[A-Za-z0-9_-]{6,40}$/;
const TAB_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/; // the secret a tab proves its peer id with (optional: older pages send none)
const KEY_HELD_MS = 60 * 1000; // a peer id stays its tab's for this long after the tab's socket has gone
const EMPTY_TTL_MS = 30 * 60 * 1000; // an empty room is deleted after 30 minutes
const MAX_MSG_BYTES = 12288;
const MAX_MSGS_PER_SEC = 60; // presence is ~15/s; voice setup sends a short burst of ICE candidates
// Messages over that rate are dropped. A socket that keeps it up is closed (4008): this many seconds over the rate
// in a row, or this many messages inside one second. No game sends that; a page closed this way reconnects by itself.
const FLOOD_SECONDS = 5;
const FLOOD_BURST = 240;
const MAP_GAP_MS = 2000; // a private room's map changes at most this often (every change reloads every page in it)
const MAPS = ["terminal", "colosseum", "alpine", "maram", "area51", "alpinebeta"]; // the first is the game's own harbour; the others are the files in web/maps/
const BUILDS = ["old", "beta"]; // the Normal | Beta switch in Settings (16 Dec): a Beta player only ever meets Beta players, an Old one Old ones; the first is the default
const MODES = ["dm", "tdm"]; // Deathmatch and Team deathmatch; the first is the default
const DROP_GUNS = ["rifle", "shotgun", "sniper", "knife"];
const DROP_TTL_MS = 60 * 1000; // a gun on the ground lasts a minute
const MAX_DROPS = 48; // the oldest go first beyond this (ten players dying twice each in a minute is about 40)
// What one player may do to the ground, so that one page cannot bury everyone else's guns, hand out guns with
// thousands of rounds or sweep the map clean:
//   - at most MAX_DROPS_EACH things put down by one player lie there; beyond it their own oldest go first
//   - a budget of items to put down and of takes, per socket, refilled over time. A death puts down two guns (three
//     at most, with one caught in a swap) and a player is down four seconds each time; a take needs the key held
//   - a gun holds no more than its magazine, and carries no more spare than twice its own reserve: two guns of a kind
//     share one pool of spare, so that is the most an honest player ever has to give (web/bag.js; the numbers are
//     the guns' own, from web/guns.js and the game's rifle)
const MAX_DROPS_EACH = 10;
const DROP_BUDGET = { size: 8, everyMs: 1000 }; // items: eight at once, then one a second
const TAKE_BUDGET = { size: 10, everyMs: 500 }; // takes: ten at once, then two a second
// What may be said to one's own side, and how often. see: an opponent near a place; lost: went down, shot from there; help;
// go: on the way to a place; spot: holding a place; frag: a grenade about to go off there; plan; text: free words.
// do: orders to team mates, one line for each; re: the answer to one; me: what an agent is about, so that a side can split
// its jobs and agree on a commander. Their places are lists (at), not x and z: a page from before them takes x and z for an opponent
const TEAM_CALLS = ["see", "lost", "help", "go", "spot", "frag", "plan", "text", "do", "re", "me"];
const TEAM_ORDERS = ["push", "hold", "cover", "flank", "fall", "group", "free"], TEAM_GUNS = ["rifle", "shotgun", "sniper", "pistol", "knife"], MAX_ORDERS = 9;
const TEAM_PLANS = ["attack", "hold", "group", "free"];
const TEAM_BUDGET = { size: 8, everyMs: 500 }, PLAN_BUDGET = { size: 2, everyMs: 8000 }, TEXT_BUDGET = { size: 4, everyMs: 2500 }, ORDER_BUDGET = { size: 4, everyMs: 2000 };
const MAX_TEXT = 200; // characters
const PLAN_WAIT_S = 20; // a plan starts this many seconds after it is called at the latest
const GUN_ROUNDS = { rifle: [30, 300], shotgun: [6, 128], sniper: [5, 50], knife: [0, 0] }; // [in the magazine, spare]
// What one player's presence may hold. The game sends about thirty short keys; a page that kept adding new ones made
// every other page in the room carry them all. Counted, not listed, so a new key in the game needs no change here
const MAX_KEYS = 64;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/;
const STUN_ONLY = [{ urls: ["stun:stun.cloudflare.com:3478"] }];
// TURN credentials: how long they stay good, and how long a room hands out the same set before it asks for new ones
// (a page asks again before what it holds runs out). One ask per socket in ICE_ASK_MS; more are not answered
const ICE_TTL_S = 2 * 3600;
const ICE_REUSE_MS = 30 * 60 * 1000;
const ICE_ASK_MS = 5000;
const CENSUS_AUDIT_MS = 60 * 1000; // how often the census re-checks rooms that have been quiet
const CENSUS_STALE_MS = 2 * 60 * 1000; // a room quiet this long is asked for its real count
const STATS_CACHE_S = 5; // the numbers on the home screen may be this many seconds old

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

// a message's size is counted in bytes, as it travels: a JavaScript string's length counts an accented letter or an
// emoji as one or two, where it takes two to four. Only a message long enough to matter is measured
const utf8 = new TextEncoder();
const tooBig = (s) => s.length > MAX_MSG_BYTES || (s.length * 3 > MAX_MSG_BYTES && utf8.encode(s).length > MAX_MSG_BYTES);

// an item a page wants on the ground, checked; null if anything about it is off
const fin = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const whole = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
function dropItem(o, at, by) {
  if (!o || typeof o !== "object" || !DROP_GUNS.includes(o.g)) return null;
  const knife = o.g === "knife";
  let m = knife ? 0 : o.m, r = knife ? 0 : o.r;
  if (!whole(m, 0, 200) || !whole(r, 0, 9999)) return null;
  m = Math.min(m, GUN_ROUNDS[o.g][0]); r = Math.min(r, GUN_ROUNDS[o.g][1]); // more than the gun can hold is left behind
  if (!fin(o.x, -2000, 2000) || !fin(o.y, -200, 400) || !fin(o.z, -2000, 2000) || !fin(o.yw, -100, 100)) return null;
  if (!whole(o.rd, 0, 1e9) || !MODES.includes(o.md)) return null;
  const id = Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 7);
  return { id, g: o.g, m, r, x: Math.round(o.x * 100) / 100, y: Math.round(o.y * 100) / 100, z: Math.round(o.z * 100) / 100, yw: Math.round(o.yw * 1000) / 1000, rd: o.rd, md: o.md, at, by };
}

// what a player says to their side, made anew from the fields that belong to it; null if anything about it is off.
// Characters that end a line, hide or turn the text round are taken out: a reader shows a message as one line of its own
const tenth = (v) => Math.round(v * 10) / 10;
function teamCall(o, now, open) {
  if (!TEAM_CALLS.includes(o.k)) return null;
  if (o.k === "text") {
    if (open || typeof o.s !== "string") return null;
    const s = [...o.s.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim()].slice(0, MAX_TEXT).join("");
    return s ? { k: "text", s } : null;
  }
  if (o.k === "plan") {
    if (!TEAM_PLANS.includes(o.p)) return null;
    if (o.p === "free") return { k: "plan", p: "free" };
    const wait = fin(o.w, 0, PLAN_WAIT_S) ? o.w : 0, d = { k: "plan", p: o.p, at: now + Math.round(wait * 1000) };
    if (o.p === "group") return d;
    if (!fin(o.x, -2000, 2000) || !fin(o.z, -2000, 2000)) return null;
    return { ...d, x: tenth(o.x), z: tenth(o.z), a: fin(o.a, -7, 7) ? Math.round(o.a * 100) / 100 : 0 };
  }
  if (o.k === "do") {
    const l = (Array.isArray(o.l) ? o.l.slice(0, MAX_ORDERS) : []).map(teamOrder).filter(Boolean);
    return l.length ? { k: "do", l, ...(o.c === 1 ? { c: 1 } : {}) } : null;
  }
  if (o.k === "re") return typeof o.to === "string" && PEER_RE.test(o.to) && TEAM_ORDERS.includes(o.a) ? { k: "re", to: o.to, a: o.a, ok: o.ok === 1 ? 1 : 0 } : null;
  if (o.k === "me") return TEAM_GUNS.includes(o.g) && whole(o.p, 0, 3) ? { k: "me", g: o.g, p: o.p, f: o.f === 1 ? 1 : 0, b: o.b === 1 ? 1 : 0, l: o.l === 1 ? 1 : 0 } : null;
  if (!fin(o.x, -2000, 2000) || !fin(o.z, -2000, 2000)) return null;
  return { k: o.k, x: tenth(o.x), z: tenth(o.z), ...(typeof o.who === "string" && PEER_RE.test(o.who) ? { who: o.who } : {}) };
}

// one line of a "do": what (a), for whom (to; none: for all of the side), where (at), whom to cover (who), which side to go round (s)
function teamOrder(o) {
  if (!o || typeof o !== "object" || !TEAM_ORDERS.includes(o.a)) return null;
  const id = (v) => typeof v === "string" && PEER_RE.test(v), at = Array.isArray(o.at) && fin(o.at[0], -2000, 2000) && fin(o.at[1], -2000, 2000) ? [tenth(o.at[0]), tenth(o.at[1])] : null;
  if (o.to !== undefined && !id(o.to)) return null;
  if (o.a === "cover" ? !id(o.who) : ["push", "hold", "flank"].includes(o.a) && !at) return null;
  return { a: o.a, ...(o.to ? { to: o.to } : {}), ...(at ? { at } : {}), ...(o.a === "cover" ? { who: o.who } : {}), ...(o.a === "flank" && (o.s === 1 || o.s === -1) ? { s: o.s } : {}) };
}

// a budget that refills: true if `cost` could be paid from it now
function spend(b, now, { size, everyMs }, cost = 1) {
  b.n = Math.min(size, b.n + (now - b.t) / everyMs); b.t = now;
  if (b.n < cost) return false;
  b.n -= cost;
  return true;
}
// the list of things on the ground with `add` put down by `peer`: that player's own oldest go first beyond their
// share, then the oldest of all beyond what the ground holds
function laid(list, add, peer) {
  list = list.concat(add);
  for (let extra = list.filter((d) => d.by === peer).length - MAX_DROPS_EACH; extra > 0; extra--) list.splice(list.findIndex((d) => d.by === peer), 1);
  return list.slice(-MAX_DROPS);
}

// a player's presence after a message: the keys it sent laid over what it had (or instead of it, for a full state).
// A key with an odd name is left out, and so is a new key once the presence holds MAX_KEYS; the rest of the message
// goes through, so one bad key never freezes a player. Gives {next, d}: the new state and what is passed on. null
// when the state would be bigger than one message: that message is then neither kept nor passed on (a page must be
// able to send its whole state in one message after a reconnect)
function presenceOf(had, d, full) {
  const base = full ? {} : had || {}, keep = {};
  let n = Object.keys(base).length;
  for (const k of Object.keys(d)) {
    if (!KEY_RE.test(k)) continue;
    if (!Object.hasOwn(base, k)) { if (n >= MAX_KEYS) continue; n++; }
    keep[k] = d[k];
  }
  const next = full ? keep : Object.assign({}, base, keep);
  if (tooBig(JSON.stringify(next))) return null;
  return { next, d: keep };
}

// the map and mode a request asks for, from its JSON body. A page sends a few dozen bytes; a body over MAX_BODY is
// not read past that, and the request gets the defaults. (Read piece by piece rather than trusting content-length,
// which a request over HTTP/2 or 3 need not carry)
const MAX_BODY = 1024;
async function smallBody(request) {
  if (+request.headers.get("content-length") > MAX_BODY || !request.body) return "";
  const reader = request.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > MAX_BODY) { reader.cancel().catch(() => {}); return ""; }
    parts.push(value);
  }
  const all = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}
async function choiceOf(request) {
  let body = null;
  try { body = JSON.parse(await smallBody(request)); } catch { /* no body (an older page, a plain POST) or not JSON: the defaults */ }
  return { map: MAPS.includes(body && body.map) ? body.map : MAPS[0], mode: MODES.includes(body && body.mode) ? body.mode : MODES[0], build: BUILDS.includes(body && body.build) ? body.build : BUILDS[0] };
}

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LEN));
  let s = "";
  for (const b of bytes) s += CODE_ALPHABET[b % CODE_ALPHABET.length]; // 256 % 32 === 0, so unbiased
  return s;
}

async function createRoom(env, opts) {
  for (let i = 0; i < 5; i++) {
    const code = newCode();
    if (await env.ROOMS.getByName(code).create(code, opts)) return code;
  }
  return null;
}

async function iceServers(env) {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return STUN_ONLY;
  try {
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ttl: ICE_TTL_S }),
    });
    if (!r.ok) return STUN_ONLY;
    const { iceServers } = await r.json();
    // port 53 is blocked by browsers and only makes ICE wait for a timeout
    return iceServers.map((s) => ({ ...s, urls: [].concat(s.urls).filter((u) => !/:53(\?|$)/.test(u)) }));
  } catch {
    return STUN_ONLY;
  }
}

// Requests per address, so that one machine cannot make rooms without end, hold every place in quick play, look up
// codes by the thousand or fill rooms with made-up players (the limits are Cloudflare's rate limiting, see
// wrangler.jsonc). Friends behind one router share an address, so the limits are far above what a house full of
// players asks for: NEW_LIMIT covers making rooms and quick play, ASK_LIMIT room lookups, voice servers and
// connections (each reload or reconnect is one). Over a limit the answer is 429, which a page treats as a failed
// request: it says so, or tries again later. A Worker without the bindings (or a request without an address) is
// not limited.
async function within(limiter, request) {
  const ip = request.headers.get("cf-connecting-ip");
  if (!limiter || !ip) return true;
  try { return (await limiter.limit({ key: ip })).success; } catch { return true; }
}
const tooMany = () => json({ error: "too_many_requests" }, 429);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    if ((path === "/api/quick" || path === "/api/rooms") && request.method === "POST" && !(await within(env.NEW_LIMIT, request))) return tooMany();
    if ((path === "/api/ice" || path.startsWith("/api/rooms/")) && !(await within(env.ASK_LIMIT, request))) return tooMany();

    if (path === "/api/quick") {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
      const region = String(request.cf?.continent || "XX").replace(/[^A-Z]/g, "") || "XX";
      const { map, mode, build } = await choiceOf(request);
      // players only meet others on the same map, in the same mode and on the same build
      const mm = "mm-" + region + (map === MAPS[0] ? "" : "-" + map) + (mode === MODES[0] ? "" : "-" + mode) + (build === BUILDS[0] ? "" : "-" + build);
      const code = await env.MATCH.getByName(mm).assign(mm, map, mode, build);
      return code ? json({ code, map, mode, build }) : json({ error: "busy" }, 503);
    }

    if (path === "/api/rooms") {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
      const { map, mode, build } = await choiceOf(request);
      const code = await createRoom(env, { map, mode, build });
      return code ? json({ code, max: MAX_PLAYERS, map, mode, build }, 201) : json({ error: "busy" }, 503);
    }

    if (path === "/api/online") {
      // every home screen asks every ten seconds, and the census is one object for the whole world: each Cloudflare
      // location keeps the answer for a few seconds and asks the census only then
      const cache = caches.default, key = new Request(url.origin + "/api/online");
      const hit = await cache.match(key);
      if (hit) return hit;
      const res = new Response(JSON.stringify(await env.CENSUS.getByName("global").stats()), {
        headers: { "content-type": "application/json", "cache-control": `public, max-age=${STATS_CACHE_S}` },
      });
      ctx.waitUntil(cache.put(key, res.clone()));
      return res;
    }

    if (path === "/api/ice") {
      // STUN only. Anyone who knows a room code can ask here, so this is no place to hand out TURN credentials (four
      // hours of a relay, to anyone): a player in the room gets those from the room itself, over its socket ({t:'ice'}).
      // Pages from before that still ask here; their voice works as before except behind the strictest networks
      const code = String(url.searchParams.get("room") || "").toUpperCase();
      if (!CODE_RE.test(code) || !(await env.ROOMS.getByName(code).info()).exists) return json({ error: "not_found" }, 404);
      return json({ iceServers: STUN_ONLY });
    }

    const m = path.match(/^\/api\/rooms\/([A-Za-z0-9]{6})(\/ws)?$/);
    if (m) {
      const code = m[1].toUpperCase();
      if (!CODE_RE.test(code)) return json({ exists: false, players: 0, max: MAX_PLAYERS, map: MAPS[0], mode: MODES[0], build: BUILDS[0] }, 404);
      const room = env.ROOMS.getByName(code);
      if (m[2]) {
        if (request.headers.get("Upgrade") !== "websocket") return json({ error: "expected_websocket" }, 426);
        return room.fetch(request);
      }
      return json(await room.info());
    }

    if (path.startsWith("/api/")) return json({ error: "not_found" }, 404);
    return env.ASSETS.fetch(request);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // keep-alive pings are answered by the runtime, so an idle lobby can hibernate
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.rate = new WeakMap(); // ws -> {t, n, over, shut}; in memory only, which is fine
    this.mapAt = 0; // when the map last changed; in memory only (a room quiet enough to sleep is past the gap)
    this.keys = new Map(); // peer -> {k, j, t}: the key and join number of a player who just left; in memory only (see fetch)
  }

  // live sockets, excluding ones we replaced or are closing: the players' and, apart from them, the watchers'
  everyone(except) {
    const players = [], watchers = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      const a = ws.deserializeAttachment();
      if (a && !a.dead) (a.w ? watchers : players).push(ws);
    }
    return { players, watchers };
  }
  sockets(except) { return this.everyone(except).players; }

  // the guns on the ground now, the expired ones gone (saved only when something went)
  async drops() {
    const all = (await this.ctx.storage.get("drops")) || [], now = Date.now();
    const live = all.filter((d) => now - d.at < DROP_TTL_MS);
    if (live.length !== all.length) await this.ctx.storage.put("drops", live);
    return live;
  }

  broadcast(msg, except) {
    const s = typeof msg === "string" ? msg : JSON.stringify(msg);
    const { players, watchers } = this.everyone(except);
    for (const ws of [...players, ...watchers]) { // (the players first)
      try { ws.send(s); } catch { /* closing; its close handler cleans up */ }
    }
  }

  // every room tells the census how many players it has; public rooms also tell their matchmaker
  async report(n) {
    const code = await this.ctx.storage.get("code");
    if (!code) return;
    await this.tell(code, await this.ctx.storage.get("mm"), n);
  }
  async tell(code, mm, n) {
    try { await this.env.CENSUS.getByName("global").report(code, n, !!mm); } catch { /* the census audits quiet rooms */ }
    if (!mm) return;
    try { await this.env.MATCH.getByName(mm).report(code, n); } catch { /* next change reports again */ }
  }

  async create(code, opts = {}) {
    if (await this.ctx.storage.get("code")) return false; // code already taken
    const now = Date.now();
    const map = MAPS.includes(opts.map) && opts.map !== MAPS[0] ? opts.map : null; // the harbour is the default and is not stored
    const mode = MODES.includes(opts.mode) && opts.mode !== MODES[0] ? opts.mode : null; // so is Deathmatch
    const build = BUILDS.includes(opts.build) && opts.build !== BUILDS[0] ? opts.build : null; // and the Old build
    await this.ctx.storage.put({ code, createdAt: now, emptySince: now, ...(opts.mm ? { mm: opts.mm } : {}), ...(map ? { map } : {}), ...(mode ? { mode } : {}), ...(build ? { build } : {}) });
    await this.ctx.storage.setAlarm(now + EMPTY_TTL_MS);
    return true;
  }

  async info() {
    const exists = !!(await this.ctx.storage.get("code"));
    const map = (exists && (await this.ctx.storage.get("map"))) || MAPS[0];
    const mode = (exists && (await this.ctx.storage.get("mode"))) || MODES[0];
    const build = (exists && (await this.ctx.storage.get("build"))) || BUILDS[0];
    const here = this.everyone();
    return { exists, players: exists ? here.players.length : 0, watching: exists ? here.watchers.length : 0, max: MAX_PLAYERS, map, mode, build };
  }

  async fetch(request) {
    const url = new URL(request.url);
    const peer = url.searchParams.get("peer") || "";
    const by = url.searchParams.get("uid") || "";
    const code = await this.ctx.storage.get("code");

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const done = () => new Response(null, { status: 101, webSocket: client });
    const refuse = (closeCode, reason) => {
      server.serializeAttachment({ dead: true });
      server.send(JSON.stringify({ t: "error", code: reason }));
      server.close(closeCode, reason);
      return done();
    };

    if (!code) return refuse(4004, "not_found");
    const k = url.searchParams.get("k") || "";
    if (!PEER_RE.test(peer) || !UID_RE.test(by) || (k && !TAB_KEY_RE.test(k))) return refuse(4000, "bad_request");
    if (url.searchParams.get("watch") === "1") return this.watch(server, peer, by, code, refuse, done);

    // a reconnect from the same tab reuses its peer id: retire the stale socket quietly. To everyone else it is the same
    // player carrying on, so they are not told about a join (that made their games forget what they had already seen
    // from this player, and a kill reported in the first message after it was never counted), and the stored state
    // stays until the player's own full state arrives.
    // Peer ids are known to everyone in the room, so the id alone must not be enough to do this: anyone could throw a
    // player out and carry on as them. A tab also sends a key that only it knows (k), kept here and never passed on,
    // and a socket that came with a key gives way only to the same key. A page from before keys sends none and is
    // replaced as it always was, until its next reload.
    const mine = [];
    for (const ws of this.sockets()) {
      const a = ws.deserializeAttachment();
      if (a.peer !== peer) continue;
      if (a.k && a.k !== k) return refuse(4003, "taken");
      mine.push([ws, a]);
    }
    // ... and for a minute after it left (a dropped connection, a reload): the others' games carry on counting for a
    // player id that comes back within a minute, so that id is not free for someone else to walk in as
    const was = mine.length ? null : this.keys.get(peer);
    if (was && Date.now() - was.t < KEY_HELD_MS && was.k !== k) return refuse(4003, "taken");
    let kept = null, j = 0;
    for (const [ws, a] of mine) {
      kept = a.p || {}; j = a.j || j;
      ws.serializeAttachment({ ...a, dead: true });
      try { ws.close(4009, "replaced"); } catch { /* already gone */ }
    }
    const others = this.sockets();
    if (others.length >= MAX_PLAYERS) return refuse(4001, "full");

    // the order players came in, for anything that goes to whoever was here first (a Deathmatch colour two players
    // both want). The room hands out the numbers, so every page agrees. A reconnect keeps its number, and so does a
    // tab that comes back with its key within the minute (a reload); nobody else is given a number still held
    const joinNo = (ws) => ws.deserializeAttachment().j || 0; // (0: a socket from before numbers, here before any with one)
    if (!j && was && was.k === k && Date.now() - was.t < KEY_HELD_MS) j = was.j || 0;
    if (!j) j = 1 + Math.max(0, ...others.map(joinNo), ...[...this.keys.values()].map((w) => w.j || 0));
    this.keys.delete(peer);
    const map = (await this.ctx.storage.get("map")) || MAPS[0];
    const e = (await this.ctx.storage.get("ep")) || 0; // how many times the map had changed when this socket joined
    server.serializeAttachment({ peer, by, j, ...(k ? { k } : {}), ...(e ? { e } : {}), p: kept || {} });
    const drops = await this.drops();
    server.send(JSON.stringify({
      t: "hello", you: peer, j, code, max: MAX_PLAYERS, now: Date.now(), map, drops, peers: this.roster(others), watching: this.everyone().watchers.length,
    }));
    if (!kept) this.broadcast({ t: "join", peer, by, j }, server);
    this.report(others.length + 1);
    return done();
  }

  // who is here, for a hello: every player with their join number and their state
  roster(players) {
    return players.map((ws) => { const a = ws.deserializeAttachment(); return { peer: a.peer, by: a.by, j: a.j || 0, p: a.p }; });
  }

  // a watcher comes in: the same hello as a player's, and from then on everything the players are sent. Which of the two
  // a socket is, is settled here and never changes; a player who wants to watch leaves and comes back as a watcher
  async watch(server, peer, by, code, refuse, done) {
    if (await this.ctx.storage.get("mm")) return refuse(4005, "no_watching");
    for (const ws of this.everyone().watchers) { // the same page again after a dropped connection
      const a = ws.deserializeAttachment();
      if (a.peer !== peer) continue;
      ws.serializeAttachment({ ...a, dead: true, left: true });
      try { ws.close(4009, "replaced"); } catch { /* already gone */ }
    }
    if (this.everyone().watchers.length >= MAX_WATCHERS) return refuse(4001, "full");
    const map = (await this.ctx.storage.get("map")) || MAPS[0], drops = await this.drops();
    server.serializeAttachment({ w: 1, peer, by });
    const { players, watchers } = this.everyone();
    server.send(JSON.stringify({ t: "hello", you: peer, code, max: MAX_PLAYERS, now: Date.now(), map, drops, peers: this.roster(players), watching: watchers.length }));
    this.broadcast({ t: "watching", n: watchers.length }, server);
    return done();
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== "string" || tooBig(message)) return;
    const now = Date.now();
    let r = this.rate.get(ws);
    if (!r) { r = { t: now, n: 0, over: 0, shut: false }; this.rate.set(ws, r); }
    if (r.shut) return; // closed for flooding; what it still sends is not read
    if (now - r.t >= 1000) { r.over = r.n > MAX_MSGS_PER_SEC ? r.over + 1 : 0; r.t = now; r.n = 0; }
    if (++r.n > MAX_MSGS_PER_SEC) {
      if (r.n > FLOOD_BURST || r.over >= FLOOD_SECONDS) {
        r.shut = true;
        try { ws.close(4008, "flood"); } catch { /* already gone */ }
        await this.gone(ws); // the others hear the leave now, not when the flooder's side gets round to closing
      }
      return;
    }

    const a = ws.deserializeAttachment();
    if (!a || a.dead || a.w) return; // (a watcher has nothing to say)
    let m;
    try { m = JSON.parse(message); } catch { return; }
    if (!m || !m.d || typeof m.d !== "object" || Array.isArray(m.d)) return;

    if (m.t === "p") {
      const got = presenceOf(a.p, m.d, m.full);
      if (!got || (!m.full && !Object.keys(got.d).length)) return;
      a.p = got.next;
      // the attachment survives hibernation, so late joiners get the full picture in their hello. What does not fit
      // in one (16 KB) is not passed on either: every page keeps what it is sent, so nothing unbounded goes out
      try { ws.serializeAttachment(a); } catch { return; }
      this.broadcast(m.full ? { t: "p", peer: a.peer, d: got.d, full: true } : { t: "p", peer: a.peer, d: got.d }, ws);
    } else if (m.t === "map" && MAPS.includes(m.d.map)) {
      // a private room's map, changed from its lobby. Everyone moves to it, so nobody plays a different map in the same room
      if (await this.ctx.storage.get("mm")) return;
      // the map it already plays changes nothing (it used to clear the guns on the ground and reload every page), and
      // a room is not moved twice within two seconds: whoever asked second is taken along by the first change
      if (m.d.map === ((await this.ctx.storage.get("map")) || MAPS[0]) || now - this.mapAt < MAP_GAP_MS) return;
      this.mapAt = now;
      if (m.d.map === MAPS[0]) await this.ctx.storage.delete("map"); else await this.ctx.storage.put("map", m.d.map);
      await this.ctx.storage.delete("drops"); // they lay on the old map
      // every page now reloads into the new map and comes back on a new socket. Until it does (a page in a match plays
      // on for a few seconds), what its old socket says about guns on the ground is about the old map: the room counts
      // its map changes, each socket remembers the count it joined at, and only sockets of this map drop and take
      await this.ctx.storage.put("ep", ((await this.ctx.storage.get("ep")) || 0) + 1);
      this.broadcast({ t: "map", map: m.d.map, peer: a.peer });
    } else if ((m.t === "drop" || m.t === "take" || m.t === "drops") && (a.e || 0) !== ((await this.ctx.storage.get("ep")) || 0)) {
      // a page still on the map the room has left: nothing of its goes down, and it is shown and given nothing of the new map's
      if (m.t === "take" && typeof m.d.id === "string") { try { ws.send(JSON.stringify({ t: "drops", now, fail: m.d.id })); } catch { /* gone */ } }
      else if (m.t === "drops") { try { ws.send(JSON.stringify({ t: "drops", now, list: [] })); } catch { /* gone */ } }
    } else if (m.t === "drop" && Array.isArray(m.d.items) && m.d.items.length && m.d.items.length <= 3) {
      // a player went down: their guns on the ground, for everyone (the sender too: everyone shows the room's copy)
      const now = Date.now(), add = [];
      for (const o of m.d.items) { const it = dropItem(o, now, a.peer); if (it) add.push(it); }
      if (!add.length || !spend(r.drop || (r.drop = { n: DROP_BUDGET.size, t: now }), now, DROP_BUDGET, add.length)) return;
      await this.ctx.storage.put("drops", laid(await this.drops(), add, a.peer));
      this.broadcast({ t: "drops", now, add });
    } else if (m.t === "take" && typeof m.d.id === "string") {
      // the first to ask gets it. Read, check and write with nothing awaited in between: the object takes no other
      // message until this one's storage calls are done, so two takes of one item can't both win
      const now = Date.now(), paid = spend(r.take || (r.take = { n: TAKE_BUDGET.size, t: now }), now, TAKE_BUDGET);
      const list = paid ? await this.drops() : [], i = list.findIndex((d) => d.id === m.d.id);
      if (i < 0) { try { ws.send(JSON.stringify({ t: "drops", now, fail: m.d.id })); } catch { /* gone */ } return; }
      const item = list[i];
      list.splice(i, 1);
      let put = null;
      if (m.d.put) {
        put = dropItem({ ...m.d.put, x: item.x, y: item.y, z: item.z, yw: item.yw, rd: item.rd, md: item.md }, now, a.peer);
        if (put) { put.tk = a.peer; put.of = item.id; }
      }
      await this.ctx.storage.put("drops", laid(list, put ? [put] : [], a.peer));
      this.broadcast({ t: "drops", now, took: { id: item.id, by: a.peer, item }, add: put ? [put] : [] });
    } else if (m.t === "drops") {
      try { ws.send(JSON.stringify({ t: "drops", now: Date.now(), list: await this.drops() })); } catch { /* gone */ }
    } else if (m.t === "team") {
      // to the sender's own side only: who that is, the room reads from everybody's presence, not from the message
      const side = (p) => (p && p.m === "tdm" && (p.tm === 0 || p.tm === 1) ? p.tm : -1), mine = side(a.p);
      if (mine < 0) return;
      const d = teamCall(m.d, now, !!(await this.ctx.storage.get("mm")));
      if (!d) return;
      const [name, budget] = d.k === "text" ? ["text", TEXT_BUDGET] : d.k === "plan" ? ["plan", PLAN_BUDGET] : d.k === "do" ? ["order", ORDER_BUDGET] : ["team", TEAM_BUDGET];
      if (!spend(r[name] || (r[name] = { n: budget.size, t: now }), now, budget)) return;
      const out = JSON.stringify({ t: "team", from: a.peer, now, d });
      for (const s of this.sockets()) {
        if (side(s.deserializeAttachment().p) === mine) { try { s.send(out); } catch { /* gone */ } }
      }
    } else if (m.t === "ice") {
      // voice servers for a player connected here (the only way to TURN credentials, see /api/ice)
      if (r.ice && now - r.ice < ICE_ASK_MS) return;
      r.ice = now;
      const got = await this.iceSet();
      try { ws.send(JSON.stringify({ t: "ice", iceServers: got.v, ...(got.t ? { ttl: Math.floor(ICE_TTL_S - (Date.now() - got.t) / 1000) } : {}) })); } catch { /* gone */ }
    } else if (m.t === "sig" && typeof m.to === "string") {
      // voice chat: offers, answers and ICE candidates go to one peer only
      const out = JSON.stringify({ t: "sig", from: a.peer, d: m.d });
      for (const s of this.sockets(ws)) {
        if (s.deserializeAttachment().peer === m.to) { try { s.send(out); } catch { /* gone */ } }
      }
    }
  }

  // the room's voice servers: one set of TURN credentials shared by its players and renewed every ICE_REUSE_MS, so a
  // full room asks Cloudflare once instead of ten times. {v, t}: t is when the credentials were made (0: STUN only,
  // which is not kept, so the next ask tries again)
  iceSet() {
    const now = Date.now();
    if (this.ice && this.ice.t && now - this.ice.t < ICE_REUSE_MS) return Promise.resolve(this.ice);
    if (!this.iceAsk) {
      this.iceAsk = iceServers(this.env).then((v) => {
        const got = { v, t: v === STUN_ONLY ? 0 : Date.now() };
        if (got.t) this.ice = got;
        return got;
      }).finally(() => { this.iceAsk = null; });
    }
    return this.iceAsk;
  }

  async webSocketClose(ws) { await this.gone(ws); }
  async webSocketError(ws) { await this.gone(ws); }

  async gone(ws) {
    const a = ws.deserializeAttachment();
    if (a && a.dead && !a.peer) { try { ws.close(1000, "refused"); } catch { /* done */ } return; } // refused before it joined
    if (a && a.left) return; // already seen off (a socket closed for flooding comes here twice)
    ws.serializeAttachment({ ...(a || {}), dead: true, left: true });
    const { players: rest, watchers } = this.everyone(ws);
    if (a && a.w) this.broadcast({ t: "watching", n: watchers.length }, ws); // (a watcher was in nobody's list)
    // a replaced socket shares its peer id with the new one: don't announce a leave for it
    else if (a && a.peer && !rest.some((s) => s.deserializeAttachment().peer === a.peer)) {
      this.broadcast({ t: "leave", peer: a.peer }, ws);
      if (a.k) {
        const now = Date.now();
        for (const [peer, was] of this.keys) if (now - was.t >= KEY_HELD_MS) this.keys.delete(peer);
        this.keys.set(a.peer, { k: a.k, j: a.j || 0, t: now });
      }
    }
    if (!a || !a.w) await this.report(rest.length);
    if (!rest.length && !watchers.length) {
      const now = Date.now();
      await this.ctx.storage.put("emptySince", now);
      await this.ctx.storage.setAlarm(now + EMPTY_TTL_MS);
    }
  }

  async alarm() {
    const here = this.everyone();
    if (here.players.length || here.watchers.length) {
      await this.ctx.storage.setAlarm(Date.now() + EMPTY_TTL_MS);
      return;
    }
    const emptySince = (await this.ctx.storage.get("emptySince")) || 0;
    const due = emptySince + EMPTY_TTL_MS;
    if (Date.now() < due) { await this.ctx.storage.setAlarm(due); return; }
    // The room is given up first and the census and the matchmaker are told after. Telling them is a call to another
    // object, and while it is awaited this one takes other requests: a player who joined in that moment used to be let
    // in and then have the room wiped under them. Now they find no room (4004), which is the truth
    const code = await this.ctx.storage.get("code"), mm = await this.ctx.storage.get("mm");
    await this.ctx.storage.deleteAll(); // the code is free again
    if (code) await this.tell(code, mm, 0);
  }
}

// Quick play. Keeps {code: {n, p}} for the public rooms on one continent, map and mode: n players connected, and p,
// the places held for players who were sent there and have not arrived yet (when each was sent; held 20 seconds).
// Rooms are filled fullest-first so players end up together instead of alone in ten half-empty rooms.
const HOLD_MS = 20000;
const held = (r, now) => (Array.isArray(r.p) ? r.p.filter((t) => now - t < HOLD_MS) : []); // (an entry from before places had times holds none)
export class Matchmaker extends DurableObject {
  async rooms() {
    if (!this.map) this.map = (await this.ctx.storage.get("rooms")) || {};
    return this.map;
  }
  async save() { await this.ctx.storage.put("rooms", this.map); }

  async assign(name, map, mode, build) {
    const rooms = await this.rooms();
    for (let turn = 0; turn < 20; turn++) { // one room is made per turn: more turns than a crowd asking at once needs
      const now = Date.now();
      let best = null, bestLoad = -1;
      for (const [code, r] of Object.entries(rooms)) {
        r.p = held(r, now); // players who were sent and never showed up let go of their places
        const load = r.n + r.p.length;
        if (load < MAX_PLAYERS && load > bestLoad) { best = code; bestLoad = load; }
      }
      if (best) {
        rooms[best].p.push(now);
        await this.save();
        return best;
      }
      // No room has a place: open one. Making it is a call to another object, and while it is awaited this one takes
      // the next request, so players who ask in the same moment wait for the one room being made (each used to open
      // a room of their own and sit alone in it), then take their places in it on the next turn of this loop
      if (!this.making) {
        this.making = createRoom(this.env, { mm: name, map, mode, build })
          .then((code) => { if (code) rooms[code] = { n: 0, p: [] }; return code; }, () => null)
          .finally(() => { this.making = null; });
      }
      if (!(await this.making)) return null;
    }
    return null;
  }

  async report(code, n) {
    const rooms = await this.rooms();
    if (n <= 0) delete rooms[code];
    else {
      // A player who arrives uses up the oldest place held. A player who leaves uses none: every report used to take
      // one, so a leave gave away the place of someone still on their way, and one player too many was sent to the
      // room (refused as full, their page went looking for another match)
      const r = rooms[code], p = r ? held(r, Date.now()) : [];
      for (let k = r ? r.n : 0; k < n && p.length; k++) p.shift();
      rooms[code] = { n, p };
    }
    await this.save();
  }
}

// Players online. Keeps {code: {n, t, pub}} for every room with players in it; pub marks quick-play Deathmatch rooms.
// Rooms report on every join and leave. A room that went away without saying so (a crash, an eviction) would
// leave a stale count, so rooms that have been quiet for a while are asked for their real count now and then.
export class Census extends DurableObject {
  async rooms() {
    if (!this.map) this.map = (await this.ctx.storage.get("rooms")) || {};
    return this.map;
  }
  async save() { await this.ctx.storage.put("rooms", this.map); }

  async report(code, n, pub) {
    const rooms = await this.rooms();
    if (n > 0) rooms[code] = { n, t: Date.now(), pub: !!pub };
    else if (rooms[code]) delete rooms[code];
    else return;
    await this.save();
  }

  async stats() {
    const now = Date.now();
    if (this.last && now - this.last.t < STATS_CACHE_S * 1000) return this.last.v;
    const rooms = await this.rooms();
    // the audit asks other objects and can take a while: it runs beside the answer, never in its way (one at a time),
    // and what it finds shows from the next answer on
    if (now - (this.audited || 0) > CENSUS_AUDIT_MS && !this.auditing) {
      this.audited = now;
      this.auditing = this.audit(rooms, now).finally(() => { this.auditing = null; });
      this.ctx.waitUntil(this.auditing);
    }
    const dm = { players: 0, matches: 0 }, priv = { players: 0, rooms: 0 };
    for (const r of Object.values(rooms)) {
      const b = r.pub ? dm : priv;
      b.players += r.n;
      if (r.pub) dm.matches++; else priv.rooms++;
    }
    const v = { online: dm.players + priv.players, dm, rooms: priv };
    this.last = { t: now, v };
    return v;
  }

  async audit(rooms, now) {
    const quiet = Object.keys(rooms).filter((code) => now - rooms[code].t > CENSUS_STALE_MS);
    if (!quiet.length) return;
    await Promise.all(quiet.map(async (code) => {
      try {
        const { players } = await this.env.ROOMS.getByName(code).info();
        if (players > 0) rooms[code] = { ...rooms[code], n: players, t: Date.now() };
        else delete rooms[code];
      } catch { /* leave it for the next audit */ }
    }));
    await this.save();
    this.last = null;
  }
}
