// The arena of the agents' checks (team-check.mjs, team-bench.mjs): the real web/agent.js, one copy for each agent, with the
// room's own check of what may be said (teamCall in src/worker.js) between them. They play in a small yard made here, or on
// Maram's real collision (map: 'maram', web/maps/maram/world.json: 40,000 boxes, stairs, roofs). They walk, sprint, jump and
// see by the game's own rules: its movement (web/index.html, player update) written out below, over the copies of its
// moveCapsule and raycast that web/maps/maram.js holds, taken from that file as it stands. Grenades are the game's too:
// its numbers, and the flight of web/fragpath.js. What is made up: the guns (damage and how near a shot has to be), reloading,
// and that nobody vaults. The clock is made too, so minutes of play take
// seconds. No browser and no page: scripts/agent-check.mjs has those
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export const AGENT = readFileSync(new URL('../web/agent.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../src/worker.js', import.meta.url), 'utf8');
const cut = (a, b) => { const i = server.indexOf(a), j = server.indexOf(b, i); if (i < 0 || j < 0) throw new Error('not where it was in src/worker.js: ' + a); return server.slice(i, j); };
const teamCall = vm.runInNewContext(`${cut('const PEER_RE', '\n')}\n${cut('const TEAM_CALLS', '// a plan starts')}\n${cut('const fin', '\n')}\n${cut('const whole', '\n')}\n${cut('const tenth', '// a budget that refills')}\nteamCall`);
const budget = n => { const m = new RegExp(n + '_BUDGET = \\{ size: (\\d+), everyMs: (\\d+)').exec(server); if (!m) throw new Error('no such budget in src/worker.js: ' + n); return [+m[1], +m[2]]; }, BUDGET = { team: budget('TEAM'), plan: budget('PLAN'), text: budget('TEXT'), do: budget('ORDER') };
let seed = +process.env.SEED || 1; export const reseed = n => { seed = n; }; export const random = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

export class V3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } clone() { return new V3(this.x, this.y, this.z); } sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  setComponent(i, v) { this['xyz'[i]] = v; return this; } copy(v) { return this.set(v.x, v.y, v.z); } normalize() { return this.multiplyScalar(1 / (this.length() || 1)); }
  multiplyScalar(k) { this.x *= k; this.y *= k; this.z *= k; return this; } length() { return Math.hypot(this.x, this.y, this.z); } distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
}
const HALF = 40; export const box = (x, z, w, d, h = 3) => ({ min: new V3(x - w / 2, 0, z - d / 2), max: new V3(x + w / 2, h, z + d / 2) });
// a yard of 80 by 80 m: walls round it, houses and walls in it, an open middle
export const boxes = [box(0, -HALF, 80, 1, 6), box(0, HALF, 80, 1, 6), box(-HALF, 0, 1, 80, 6), box(HALF, 0, 1, 80, 6), box(-15, -12, 8, 6), box(15, -12, 8, 6), box(-15, 13, 6, 8), box(16, 14, 8, 6), box(0, -22, 12, 1), box(0, 24, 12, 1), box(-28, 0, 1, 12), box(28, 0, 1, 12), box(-26, -26, 6, 6), box(26, 26, 6, 6), box(25, -27, 5, 5), box(-26, 27, 5, 5)];
const town = readFileSync(new URL('../web/maps/maram.js', import.meta.url), 'utf8'), from = town.indexOf('const GC = 1,'), to = town.indexOf('// check the copies against'); if (from < 0 || to < from) throw new Error('the grid physics is not where it was in web/maps/maram.js');
const grid = new Function('G', 'T', 'ph', 'W', 'BOUNDS', town.slice(from, to) + '\nreturn { raycast, moveCapsule, groundHeight };');
const GROUND = { quayX: 1e6, groundY: 0, seaY: 0 };
const page = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'), fragAt = page.indexOf('const FRAG = {'); if (fragAt < 0) throw new Error('the grenade is not where it was in web/index.html');
const FRAG = new Function('return ' + page.slice(fragAt + 13, page.indexOf('}', fragAt) + 1))(), UP = new V3(0, 1, 0), DOWN = new V3(0, -1, 0);
// a map: its boxes, where players come in, and the game's questions about it
function place(boxes, min, max, spawns) {
  const G = { level: {} }, ph = grid(G, { Vector3: V3 }, { boxes }, GROUND, { x0: min.x, z0: min.z, x1: max.x, z1: max.z });
  const lineOfSight = (a, b) => { const d = b.clone().sub(a), l = d.length(); return l < 1e-4 || !ph.raycast(a, d.multiplyScalar(1 / l), l - .05); };
  // the two bases: the third of the places furthest to the west, and to the east
  const row = spawns.slice().sort((a, b) => a.x - b.x), n = Math.ceil(row.length / 3); return { boxes, bounds: { min, max }, ...ph, lineOfSight, nav: { randomPoint: () => null }, spawns, bases: [row.slice(0, n), row.slice(-n)] };
}
const yard = () => place(boxes, new V3(-HALF, 0, -HALF), new V3(HALF, 9, HALF), [[-34, -34], [34, -34], [-34, 34], [34, 34], [0, -32], [0, 32], [-34, 0], [34, 0], [0, 0], [-18, 0], [18, 0]].map(([x, z]) => new V3(x, 0, z)));
let maramKept = null; const maram = () => (maramKept ||= (() => {
  const w = JSON.parse(readFileSync(new URL('../web/maps/maram/world.json', import.meta.url), 'utf8')), B = w.boxes, l = [], [x0, z0, x1, z1] = w.bounds, solid = (a, b) => ({ min: new V3(...a), max: new V3(...b), playerOnly: true });
  for (let i = 0; i < B.length; i += 7) l.push({ min: new V3(B[i] / 100, B[i + 1] / 100, B[i + 2] / 100), max: new V3(B[i + 3] / 100, B[i + 4] / 100, B[i + 5] / 100), playerOnly: B[i + 6] >= 8, bulletOnly: false });
  l.push(solid([x0 - 6, -1, z0 - 6], [x0, w.top, z1 + 6]), solid([x1, -1, z0 - 6], [x1 + 6, w.top, z1 + 6]), solid([x0, -1, z0 - 6], [x1, w.top, z0]), solid([x0, -1, z1], [x1, w.top, z1 + 6]));
  return place(l, new V3(-70, 0, -60), new V3(70, 40, 60), w.spawns.map(([x, y, z]) => new V3(x, y, z)));
})());

// any other map: its boxes, bounds and places to come in, as the game itself holds them (scripts/arena-maps.mjs takes them from its page), from the folder MAPS
const taken = {}; const other = name => (taken[name] ||= (() => { const w = JSON.parse(readFileSync(`${process.env.MAPS}/${name}.json`, 'utf8')), v = a => new V3(...a); return place(w.boxes.map(b => ({ min: v(b.slice(0, 3)), max: v(b.slice(3, 6)), playerOnly: !!(b[6] & 1), bulletOnly: !!(b[6] & 2) })), v(w.bounds[0]), v(w.bounds[1]), w.spawns.map(v)); })());

export const CYCLE = 310000, START = Math.ceil(1.76e12 / CYCLE) * CYCLE + 1000, DT = 1 / 30;
const NAMES = ['window', 'console', 'performance', 'location', 'sessionStorage', 'Storage', 'document', 'fetch', 'KeyboardEvent', 'addEventListener', 'dispatchEvent', 'setTimeout', 'clearTimeout', 'setInterval', 'Math', 'Date'];
const program = code => new Function(...NAMES, code);
export class World {
  constructor({ mode = 'tdm', kind = 'private', heal = [5.5, 16], map = 'yard', sides = false } = {}) { Object.assign(this, { mode, kind, heal, map, sides, nades: [], ph: map === 'maram' ? maram() : map === 'yard' ? yard() : other(map), onKill: null, now: 0, all: [], timers: [], said: [], n: 0, frame: [] }); }
  body(name, tm, x, z, yaw = 0, y = this.map === 'yard' ? 0 : this.ph.groundHeight(x, z, 12)) { const R = { peer: 'peer' + String.fromCharCode(97 + this.all.length) + '000', name, pr: {}, away: false, tm, pos: new V3(x, y, z), yaw, lean: 0, crouchT: 0, crouch: false, alive: true, prot: false, hp: 100, shotAt: -1e9, speed: 0, air: false, k: 0, d: 0 }; this.all.push(R); return R; }
  // an agent: its own page
  agent(name, tm, x, z, { gun = 'rifle', yaw = 0, how = 'hardcore', code = AGENT, y, kept = {} } = {}) {
    const W = this, R = this.body(name + ' [AI]', tm, x, z, yaw, y), hear = [], ears = {}, P = { pos: R.pos, eye: new V3(x, 1.62, z), vel: new V3(), yaw, pitch: 0, alive: true, enabled: true, health: 100, onGround: true, tuning: { regenDelay: W.heal[0], regenRate: W.heal[1] } };
    const rig = { auto: gun === 'rifle', range: 300 }, slot = { ammo: 30, magSize: 30, reserve: 300 };
    const input = { move: { x: 0, y: 0 }, look: { dx: 0, dy: 0 }, fire: false, ads: false, sprint: false, crouch: false, update() {}, pressed: () => false, down: () => false, endFrame() {} };
    const g = { params: {}, time: { t: 0 }, player: P, THREE: { Vector3: V3 }, events: { on: (k, f) => (ears[k] ||= []).push(f) }, camera: { updateMatrixWorld() {} }, enemies: { list: [] }, game: { state: 'playing' }, consts: { world: GROUND },
      weapon: { current: gun, rigs: { [gun]: { def: rig, slot } }, ads: 0 }, level: { enemySpawns: W.ph.spawns.map(p => ({ type: 'ground', pos: p })) },
      physics: W.ph };
    const round = () => Math.floor((START + W.now) / CYCLE), room = { onTeam: f => { hear.push(f); return () => {}; }, team: d => { W.say(R, d); return true; }, serverNow: () => START + W.now, mine: () => ({ k: R.k, d: R.d, rd: round(), ts: W.score(round()), vm: 0, uid: 1 }), peers: () => [], presence: async () => {} };
    const store = { ...kept }, win = {
      console: { log() {}, warn() {}, error: (...a) => console.log('     ', ...a) }, URLSearchParams, Promise, performance: { now: () => W.now, getEntriesByType: () => [] }, location: { search: '?agent=1&name=' + name, pathname: '/r/ABCDEF', assign() {} }, sessionStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: k => { delete store[k]; } }, Storage: class { getItem() {} setItem() {} },
      document: { body: null, documentElement: { classList: { contains: () => false } }, querySelector: () => null, querySelectorAll: q => (q.startsWith('.mp-frag') ? { length: win.frags } : []) }, frags: 0, fetch: () => Promise.reject(new Error('none')), KeyboardEvent: class { constructor(t, o) { Object.assign(this, { type: t }, o); } }, addEventListener() {}, dispatchEvent: e => { if (e.code !== 'KeyF') return; if (e.type === 'keydown') a.cook = g.time.t; else if (a.cook) { win.frags--; W.toss(a, FRAG.fuse - (g.time.t - a.cook)); a.cook = 0; } }, fragsBack: 0,
      setTimeout: (f, ms = 0) => W.later(f, ms), clearTimeout: i => W.timers = W.timers.filter(t => t.i !== i), setInterval: (f, ms) => W.later(f, ms, ms),
      __saltlineMaps: { id: W.map, list: [], shown: () => true }, __SALTLINE_GUNS: { ammo: [], list: ['rifle', 'shotgun', 'sniper'], pick() {} }, __net: { session: { kind: W.kind, code: 'ABCDEF' }, room: () => room }, __G: g,
      __SALTLINE_MATCH: { live: true, mode: W.mode, get team() { return R.tm; }, players: () => W.all.filter(o => o !== R), get round() { return round(); }, get alive() { return R.alive; }, peer: R.peer },
    };
    // the page's globals are given to the script as names of its own: in a sandbox of node's every look at one of them is slow
    win.window = win; win.Math = Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(Math), random: { value: random } }); win.Date = class extends Date { static now() { return START + W.now; } };
    program(code)(...NAMES.map(k => win[k])); win.__SALTLINE_AGENT_BOOT(g); g.input = input;
    const a = { R, P, g, win, hear, seen: [], slot, do: s => win.agent.do(s), status: () => win.agent.status(), emit: (k, e) => (ears[k] || []).forEach(f => f(e)), firing: 0, hits: d => (gun === 'sniper' ? 100 : gun === 'shotgun' ? (d < 6 ? 90 : d < 12 ? 45 : 8) : 18) };
    a.step = () => {
      g.time.t += DT; if (R.alive && R.hp < 100 && W.now - (a.hitAt ?? -1e9) > W.heal[0] * 1000) R.hp = Math.min(100, R.hp + W.heal[1] * DT); P.alive = R.alive; P.health = R.hp; P.eye.set(R.pos.x, R.pos.y + (R.crouch ? 1 : 1.62), R.pos.z); input.update(DT);
      if (win.fragsBack > win.frags && (a.fragT = (a.fragT || 0) + DT) > FRAG.regen / 1000) { a.fragT = 0; win.frags++; }
      if (R.alive) {
        // the game's player update, but for the vault, puddles and landing
        const { x: le, y: xe } = input.move, moves = le * le + xe * xe > .01, low = input.crouch, run = input.sprint && xe > .5 && Math.abs(le) < .86 && !low && g.weapon.ads < .35 && !input.fire, sin = Math.sin(P.yaw), cos = Math.cos(P.yaw), top = low ? 1.9 : run ? 6.4 : 3.8;
        g.weapon.ads = Math.max(0, Math.min(1, g.weapon.ads + (input.ads && !(a.loading > g.time.t) ? DT : -DT) / .2)); const q = (top + (Math.min(top, 2.4) - top) * g.weapon.ads) * (xe < 0 ? 1 + .18 * xe : 1), tx = (le * cos - xe * sin) * q - P.vel.x, tz = (-le * sin - xe * cos) * q - P.vel.z, need = Math.hypot(tx, tz), can = (P.onGround ? (moves ? 34 : 26) : moves ? 14 : .6) * DT;
        if (need) { const k = Math.min(1, can / need); P.vel.x += tx * k; P.vel.z += tz * k; } if (input.pressed('jump') && P.onGround && !low) { P.vel.y = Math.sqrt(2 * 21 * 1.27); P.onGround = false; }
        P.vel.y = Math.max(-40, P.vel.y - 21 * (P.vel.y < 0 ? 1.22 : 1) * DT); const on = W.ph.moveCapsule(P.pos, P.vel, DT, .32, low ? 1.15 : 1.8, P.onGround); P.onGround = on.onGround;
        R.speed = Math.hypot(P.vel.x, P.vel.z); R.air = !P.onGround; R.yaw = P.yaw; R.crouch = low; R.crouchT = low ? 1 : 0;
        if (a.loading && g.time.t > a.loading) { a.loading = 0; slot.ammo = slot.magSize; } if (!a.loading && (slot.ammo <= 0 || input.pressed('reload') && slot.ammo < slot.magSize)) a.loading = g.time.t + 2.1;
        if (input.fire && !a.loading && g.time.t > a.firing) { a.firing = g.time.t + (rig.auto ? .1 : .6); R.shotAt = W.now; W.shot(a); }
      }
      input.endFrame();
    };
    this.frame.push(a); if (how) a.do('play ' + how); return a;
  }
  toss(a, fuse) { const { P, R } = a, c = R.alive ? Math.cos(P.pitch) * FRAG.speed : 0; this.nades.push({ a, left: Math.max(.05, fuse), pos: P.eye.clone(), vel: new V3(-Math.sin(P.yaw) * c, R.alive ? Math.sin(P.pitch) * FRAG.speed + FRAG.lift : 0, -Math.cos(P.yaw) * c) }); }
  // a grenade's flight in steps of 1/120 s, as web/fragpath.js has it, and who is near when it goes off
  fly() {
    const h = 1 / 120, ph = this.ph; for (const n of this.nades) for (let i = 0; i < Math.round(DT / h) && n.left > 0; i++) {
      const { pos, vel } = n; vel.y -= FRAG.gravity * h; const len = vel.length() * h, dir = vel.clone().normalize(), hit = len > 1e-5 ? ph.raycast(pos, dir, len + .07) : null;
      if (hit && hit.normal) { const m = hit.normal, v = vel.x * m.x + vel.y * m.y + vel.z * m.z; if (v < 0) { const k = -(1 + FRAG.bounce) * v; vel.x += m.x * k; vel.y += m.y * k; vel.z += m.z * k; } } else pos.set(pos.x + vel.x * h, pos.y + vel.y * h, pos.z + vel.z * h);
      const up = ph.raycast(pos, UP, .6), lift = up ? Math.max(0, up.dist - .02) : .6, down = ph.raycast(new V3(pos.x, pos.y + lift, pos.z), DOWN, lift + 1.5), floor = down ? down.point.y : -1e9;
      if (pos.y < floor + .06 && pos.y > floor - 1.5) { pos.y = floor + .06; if (vel.y < 0) { vel.y = -vel.y * FRAG.bounce; vel.x *= .72; vel.z *= .72; if (vel.y < 1.2) vel.y = 0; } }
      if ((n.left -= h) <= 0) { const src = new V3(pos.x, pos.y + .2, pos.z); for (const o of this.frame) { if (!o.R.alive || o !== n.a && this.mode === 'tdm' && o.R.tm === n.a.R.tm) continue; const to = new V3(o.R.pos.x, o.R.pos.y + (o.R.crouch ? .6 : 1), o.R.pos.z), d = src.distanceTo(to); if (d < FRAG.radius && ph.lineOfSight(src, to)) { this.hurt(o, FRAG.damage * (1 - d / FRAG.radius), src); if (!o.R.alive) { this.fragged = (this.fragged || 0) + 1; if (o !== n.a) { n.a.R.k++; if (this.onKill) this.onKill(n.a, o); } } } } }
    }
    this.nades = this.nades.filter(n => n.left > 0);
  }
  shot(a) {                                        // (nobody who only stands there is ever hurt)
    const { P, R } = a; a.slot.ammo--; for (const o of this.frame) { if (o.R === R || !o.R.alive || this.mode === 'tdm' && o.R.tm === R.tm) continue; const c = new V3(o.R.pos.x, o.R.pos.y + (o.R.crouch ? .65 : 1.05), o.R.pos.z), d = P.eye.distanceTo(c), y = Math.atan2(-(c.x - P.eye.x), -(c.z - P.eye.z)) - P.yaw, p = Math.atan2(c.y - P.eye.y, Math.hypot(c.x - P.eye.x, c.z - P.eye.z)) - P.pitch; if (Math.abs(Math.atan2(Math.sin(y), Math.cos(y))) < .3 / d && Math.abs(p) < (o.R.crouch ? .5 : .8) / d && this.ph.lineOfSight(P.eye, c)) { this.hurt(o, a.hits(d), R.pos); if (!o.R.alive) { R.k++; if (this.onKill) this.onKill(a, o); } break; } }
  }
  hurt(o, by, from) { o.R.hp -= by; o.hitAt = this.now; o.emit('player:hit', { fromPos: from.clone() }); if (o.R.hp <= 0) { o.R.alive = false; o.R.d++; if (this.onDown) this.onDown(o); this.later(() => { o.R.alive = true; o.R.hp = 100; const l = this.sides ? this.ph.bases[o.R.tm] : this.ph.spawns.slice(0, this.map === 'yard' ? 8 : 99), s = l[Math.floor(random() * l.length)]; o.R.pos.copy(s); o.P.vel.set(0, 0, 0); }, 4000); } }
  // the score of both sides in this round, as the scoreboard has it
  score(round) { if (!this.tally || this.tally.round !== round) this.tally = { round, was: new Map(this.all.map(R => [R, R.k])) }; const n = [0, 0]; for (const R of this.all) if (R.tm === 0 || R.tm === 1) n[R.tm] += R.k - (this.tally.was.get(R) || 0); return n; }
  // the room: checks it and passes it on to that side, 60 ms later. No more than it lets through (the budgets of src/worker.js)
  say(R, d) {
    let m = teamCall(JSON.parse(JSON.stringify(d)), START + this.now, this.kind === 'public'); const [size, every] = BUDGET[d.k] || BUDGET.team, b = (R.spent ||= {})[BUDGET[d.k] ? d.k : 'team'] ||= { n: size, t: this.now }; if (m) { b.n = Math.min(size, b.n + (this.now - b.t) / every); b.t = this.now; if (b.n < 1) { this.lostWords = (this.lostWords || 0) + 1; m = null; } else b.n--; } this.said.push({ t: this.now / 1000, by: R.name, raw: d, d: m }); if (!m || this.mode !== 'tdm') return;
    for (const a of this.frame) if (a.R.tm === R.tm) this.later(() => a.hear.forEach(f => f({ from: R.peer, now: START + this.now, d: JSON.parse(JSON.stringify(m)) })), 60);
  }
  later(f, ms, every) { const i = ++this.n; this.timers.push({ i, at: this.now + ms, f, every }); return i; }
  async run(s, each) { for (const end = this.now + s * 1000; this.now < end;) { this.now += DT * 1000; for (const t of this.timers.filter(t => t.at <= this.now)) { if (t.every) t.at = this.now + t.every; else this.timers = this.timers.filter(x => x !== t); t.f(); } for (const a of this.frame) a.step(); if (this.nades.length) this.fly(); await null; if (each && each()) return true; } return false; }
  faults() { return this.frame.map(a => a.status().problem).filter(Boolean); }
}
