/* Saltline network adapter: connects the game to Cloudflare.
   The game's multiplayer layer reads window.__SALTLINE_HOST (scripts/host-hooks.mjs makes it do so), set up here:
     uid  -> an anonymous id kept in localStorage
     room -> a WebSocket to a Cloudflare Durable Object (one per room code, max 10 players), once a room is chosen
     mic  -> VOICE CHAT. The game's mic key (V), its touch MIC button and its "Mic on/off" HUD switch the mic, which
             goes out as live audio (WebRTC, peer to peer, signalled through the room's Durable Object, STUN/TURN from
             Cloudflare). Its permission is the browser's own
   It also owns the front end around the matches: home, quick play, private match and the room lobby.
   Loaded as a plain <script> right before the multiplayer layer, so window.__SALTLINE_HOST exists when that layer starts.
   It brings in touch.js too: the layout editor for the touch buttons (Settings → Touch controls), fullmap.js: the
   whole map in the top right corner of the pause screen, fragpath.js: the path of a cooked grenade, and bag.js: the two
   things a player carries in a match and the guns left on the ground (B opens the bag, G picks a gun up), and news.js: the
   "what's new" card (it opens from What's new in the menus' top bar). On a page opened to watch a private room
   (/r/CODE?watch=1) it takes a watcher's seat instead of a player's, and brings in watch.js. */
(() => {
  'use strict';
  const WATCHING = !!(window.__saltlineMaps && window.__saltlineMaps.watch);

  /* Installable as an app (Chrome / Edge: the install button in the address bar; Safari on a Mac: File > Add to Dock).
     web/index.html is generated, so the tags go in from here. No service worker: the game deploys on every push and a
     cached copy would play an old client against a new server. */
  for (const [tag, attrs] of [
    ['link', { rel: 'alternate', type: 'application/json', title: 'How an AI agent plays', href: '/agent.json' }],
    ['link', { rel: 'manifest', href: '/manifest.webmanifest' }],
    ['link', { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/icons/favicon-32.png' }],
    ['link', { rel: 'apple-touch-icon', href: '/icons/apple-touch-icon.png' }],
    ['meta', { name: 'theme-color', content: '#0b0d0f' }],
    ['meta', { name: 'apple-mobile-web-app-title', content: 'Saltline' }],
    ['meta', { name: 'mobile-web-app-capable', content: 'yes' }],
  ]) { const e = document.createElement(tag); for (const k in attrs) e.setAttribute(k, attrs[k]); document.head.appendChild(e); }

  for (const src of ['/touch.js', '/fullmap.js', '/fragpath.js', '/bag.js', '/news.js', '/hudstats.js', '/streak.js', ...(WATCHING ? ['/watch.js'] : [])]) { const s = document.createElement('script'); s.src = src; s.async = true; document.head.appendChild(s); }
  // the Normal | Beta switch at the foot of Settings; only in Beta does it load the new soldier (web/beta/, his call, 16 Dec)
  { const s = document.createElement('script'); s.src = '/beta/boot.js'; s.async = true; document.head.appendChild(s); }
  // a test tool, not a feature: the flying camera (web/fly.js) only on a page opened with ?fly=1, until ?fly=0
  try { const f = new URLSearchParams(location.search).get('fly'); if (f === '1') localStorage.setItem('saltline.fly', '1'); else if (f === '0') localStorage.removeItem('saltline.fly');
    if (localStorage.getItem('saltline.fly') === '1') { const s = document.createElement('script'); s.src = '/fly.js'; s.async = true; document.head.appendChild(s); } } catch {}

  const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
  const MAX = 10;
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode: lasts this visit */ } },
  };
  /* The match this tab is in, kept for this tab only (sessionStorage), so a reload goes straight back into it:
     { kind: 'public' | 'private', code, mode, team, map, t }. Set on joining a match, cleared on going back to the
     menus; older than ten minutes it is ignored. */
  const resume = {
    get() { try { const r = JSON.parse(sessionStorage.getItem('saltline.resume') || 'null'); return r && Date.now() - r.t < 600000 ? r : null; } catch { return null; } },
    set(r) { try { sessionStorage.setItem('saltline.resume', JSON.stringify({ ...r, t: Date.now() })); } catch { /* fine */ } },
    touch() { const r = resume.get(); if (r) resume.set(r); },
    clear() { try { sessionStorage.removeItem('saltline.resume'); } catch { /* fine */ } },
  };
  const rnd = n => { const a = 'abcdefghijkmnpqrstuvwxyz23456789', b = crypto.getRandomValues(new Uint8Array(n)); let s = ''; for (const x of b) s += a[x % 32]; return s; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const G = () => window.__G;
  const gameState = () => { const g = G(); return g && g.game ? g.game.state : ''; };
  const hudMsg = (t, s) => { try { G().hud.message(t, s); } catch { /* not ready */ } };

  // Rounds are 5-minute slices of Date.now() in the multiplayer layer (nothing else in the game reads it), so players
  // whose clocks disagree would disagree on when a round ends. Every room hello carries the server's time: follow it.
  const realNow = Date.now.bind(Date);
  let skew = 0;
  Date.now = () => realNow() + skew;

  let uid = store.get('saltline.uid');
  if (!uid || !/^[A-Za-z0-9_-]{6,40}$/.test(uid)) { uid = 'u-' + rnd(16); store.set('saltline.uid', uid); }
  /* The player id of this tab. It is kept for the tab (sessionStorage), so a reload, a map change or a browser that
     reloads a page in the background brings back the same player: the others carry on counting what they had seen
     from them, and the game gives back this round's kills (scripts/score-hooks.mjs). A duplicated tab copies
     sessionStorage, so before using a kept id the page asks the other tabs (BroadcastChannel) whether one already
     has it, and takes a new id if so. Every tab answers for its own id.
     Beside the id the tab keeps a key that only it and the room know (saltline.key). Player ids are seen by everyone
     in a room; the key is what makes the room give this id's place to this tab only (src/worker.js), so nobody else
     can throw the player out by connecting under their id. A new id always comes with a new key.
     A page that watches takes an id for itself alone and leaves the tab's where it is: going back in to play is the same
     player again. */
  let peerId = null, peerKey = null;
  if (!WATCHING) try {
    const kept = sessionStorage.getItem('saltline.peer'), key = sessionStorage.getItem('saltline.key');
    if (kept && /^[a-z0-9]{10}$/.test(kept)) { peerId = kept; if (key && /^[a-z0-9]{24}$/.test(key)) peerKey = key; }
  } catch { /* private mode */ }
  const keptPeer = !!peerId;
  if (!peerId) peerId = rnd(10);
  if (!peerKey) peerKey = rnd(24);
  const keepPeer = () => { if (!WATCHING) try { sessionStorage.setItem('saltline.peer', peerId); sessionStorage.setItem('saltline.key', peerKey); } catch { /* this load only */ } };
  const newPeer = () => { peerId = rnd(10); peerKey = rnd(24); keepPeer(); };
  keepPeer();
  const peerReady = new Promise(done => {
    let bc = null;
    try { bc = new BroadcastChannel('saltline.peer'); } catch { done(); return; }
    let t = 0;
    bc.onmessage = e => {
      const m = e.data || {};
      if (m.q && m.q === peerId) bc.postMessage({ taken: m.q });
      else if (t && m.taken && m.taken === peerId) { newPeer(); clearTimeout(t); t = 0; done(); }
    };
    if (!keptPeer) { done(); return; }
    bc.postMessage({ q: peerId });
    t = setTimeout(() => { t = 0; done(); }, 250);
  });
  const quickTry = +(new URLSearchParams(location.search).get('try') || 1); // read before the URL is tidied

  /* ------------------------------------------------------------------ room: the presence channel */
  function makeRoom(code, hooks) {
    const peers = new Map();
    let me = { peer: peerId, by: uid, kind: 'viewer', presence: {}, sameTab: true };
    let ws = null, open = false, joined = false, dead = false, tries = 0, notifyT = 0, pingT = 0;
    const before = new Set(); let helloSeen = false; // the players already in the room when this page first joined it: they came first
    // ... as this page saw it. The room says it better: it numbers the players in the order they came in (j in its hello
    // and in every join), the same for every page, where this page's own list changed whenever it reloaded
    const joinNo = new Map(); let myNo = 0, numbered = false;
    let helloAt = 0; // when the room last said hello on the socket that is open now
    let taken = false; // the room said this player id is another tab's (its close code may not reach every browser)
    const iceWait = new Set(); // asks for voice servers waiting for the room's answer
    const sent = {}; // key -> JSON of the value last sent, so only changed keys go on the wire
    const listeners = new Set();
    // the guns on the ground (web/bag.js): the room's list and its changes, as they come. The list is also kept here, so
    // a listener that starts late (the bag waits for the game to be built; the room's hello comes first) still gets it
    const dropFns = new Set(); let dropList = [];
    const toDrops = d => {
      if (Array.isArray(d.list)) dropList = d.list.slice();
      if (d.took) dropList = dropList.filter(i => i.id !== d.took.id);
      if (Array.isArray(d.add)) dropList = dropList.concat(d.add);
      for (const f of dropFns) try { f(d); } catch (e) { console.error('[net] drops', e); }
    };

    const teamFns = new Set(); // what this player's side says (src/worker.js, team talk): only an agent's page listens

    const list = () => joined ? [me, ...peers.values()] : [];
    const peerOf = (peer, by, p) => ({ peer, by, kind: 'viewer', presence: p || {}, sameTab: false });

    function notify(now) {
      if (notifyT) return;
      notifyT = setTimeout(() => {
        notifyT = 0;
        const ps = list();
        for (const l of listeners) try { l.cb({ peers: ps }); } catch (e) { console.error('[net]', e); }
        hooks.onCount(ps.length);
      }, now ? 0 : 80);
    }
    function fatal(why) {
      if (dead) return;
      dead = true; open = false; joined = false; clearInterval(pingT);
      for (const l of listeners) try { l.dead && l.dead({ code: why }); } catch { /* fine */ }
      hooks.onFatal(why);
    }
    const sendRaw = m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };

    function connect() {
      if (dead) return;
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const sock = new WebSocket(`${proto}//${location.host}/api/rooms/${code}/ws?peer=${peerId}&uid=${encodeURIComponent(uid)}&k=${peerKey}${WATCHING ? '&watch=1' : ''}`);
      ws = sock; helloAt = 0; taken = false;
      sock.onopen = () => { open = true; };
      sock.onmessage = ev => {
        if (ev.data === 'pong') return;
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        handle(m);
      };
      sock.onclose = ev => {
        if (ws !== sock) return; // an older socket we already replaced
        open = false;
        if (ev.code === 4004) return fatal('not_found');
        if (ev.code === 4001) return fatal('full');
        if (ev.code === 4000) return fatal('bad_request');
        if (ev.code === 4005) return fatal('no_watching');
        if (dead) return;
        // This player id is another page's now: one that connected after this one with the same id and key (a copy of
        // this tab that the other tabs' answer did not reach in time: 4009), or one whose key this page does not have
        // (4003). Coming back under the same id would only throw the other out in turn, for ever. This page carries on
        // as a new player; the voice connections, made under the old id, are made again.
        if (ev.code === 4009 || ev.code === 4003 || taken) {
          newPeer(); me = { ...me, peer: peerId };
          for (const p of peers.keys()) hooks.onLeave(p);
        }
        // a connection that held (ten seconds past its hello) starts the waits over; one that keeps falling waits longer each time
        if (helloAt && realNow() - helloAt > 10000) tries = 0;
        // transient drop: keep the roster, reconnect with backoff; the game shows "Reconnecting"
        setTimeout(connect, Math.min(8000, 400 * 2 ** tries++) + Math.random() * 300);
      };
    }

    function handle(m) {
      if (m.t === 'error') { // sent right before a refusal close; act on it here rather than wait for the close
        if (m.code === 'not_found' || m.code === 'full' || m.code === 'bad_request' || m.code === 'no_watching') { fatal(m.code); try { ws.close(); } catch { /* fine */ } }
        else if (m.code === 'taken') { taken = true; try { ws.close(); } catch { /* fine */ } } // this page carries on under a new id (onclose), without waiting for the room's close
        return;
      }
      if (m.t === 'hello') {
        helloAt = realNow();
        if (typeof m.now === 'number') skew = m.now - realNow(); // one-way delay (tens of ms) is close enough for round ends
        peers.clear(); joinNo.clear();
        numbered = typeof m.j === 'number'; myNo = numbered ? m.j : 0;
        for (const p of m.peers || []) { peers.set(p.peer, peerOf(p.peer, p.by, p.p)); joinNo.set(p.peer, +p.j || 0); if (!helloSeen) before.add(p.peer); }
        helloSeen = true; joined = true;
        if (!WATCHING && Object.keys(me.presence).length) sendRaw({ t: 'p', full: true, d: me.presence }); // after a reconnect
        clearInterval(pingT); pingT = setInterval(() => { if (ws && ws.readyState === 1) ws.send('ping'); }, 20000);
        hooks.onHello([...peers.keys()]);
        toDrops({ list: Array.isArray(m.drops) ? m.drops : [], now: m.now, hello: true }); // every hello replaces the list (a reconnect may have missed changes)
        if (typeof m.map === 'string') hooks.onMap(m.map, '', true);
        hooks.onWatching(m.watching | 0);
        notify(true);
      } else if (m.t === 'join') {
        // a player already on the list keeps what we know of them (an older server announced every reconnect as a join)
        peers.set(m.peer, peerOf(m.peer, m.by, peers.has(m.peer) ? peers.get(m.peer).presence : {}));
        joinNo.set(m.peer, +m.j || 0);
        hooks.onJoin(m.peer);
        notify();
      } else if (m.t === 'leave') {
        peers.delete(m.peer);
        hooks.onLeave(m.peer);
        notify();
      } else if (m.t === 'p') {
        const p = peers.get(m.peer);
        if (!p || !m.d || typeof m.d !== 'object') return;
        // a new presence object each time: the game spots changes by identity
        peers.set(m.peer, { ...p, presence: m.full ? m.d : Object.assign({}, p.presence, m.d) });
        notify();
      } else if (m.t === 'sig' && m.from && m.d) {
        hooks.onSig(m.from, m.d);
      } else if (m.t === 'map' && typeof m.map === 'string') {
        hooks.onMap(m.map, m.peer || '', false);
      } else if (m.t === 'watching') {
        hooks.onWatching(m.n | 0);
      } else if (m.t === 'drops') {
        toDrops(m);
      } else if (m.t === 'team' && m.from && m.d && typeof m.d === 'object') {
        for (const f of teamFns) try { f(m); } catch (e) { console.error('[net] team', e); }
      } else if (m.t === 'ice' && Array.isArray(m.iceServers)) {
        for (const f of [...iceWait]) f(m);
      }
    }

    peerReady.then(() => { me = { ...me, peer: peerId }; connect(); }); // the id is settled first (a duplicated tab takes a new one)

    return {
      code,
      presence(obj) {
        if (dead) return Promise.reject({ code: 'lost' });
        const d = {};
        let changed = false;
        for (const k of Object.keys(obj || {})) {
          const v = obj[k] === undefined ? null : obj[k];
          const j = JSON.stringify(v);
          if (sent[k] !== j) { sent[k] = j; d[k] = v; changed = true; }
        }
        me = { ...me, presence: { ...me.presence, ...obj } };
        if (changed && joined && !WATCHING) sendRaw({ t: 'p', d }); // (the room would not read it)
        return Promise.resolve();
      },
      onPeers(cb, onDead) {
        const l = { cb, dead: onDead };
        listeners.add(l);
        if (joined) notify(true);
        return () => listeners.delete(l);
      },
      peers: list,
      connected: () => open && joined,
      leave() {
        dead = true; clearInterval(pingT); try { ws && ws.close(1000, 'leave'); } catch { /* fine */ }
        for (const p of peers.keys()) hooks.onLeave(p); // the voice connections go with it
        return Promise.resolve();
      },
      // for voice
      sig(to, d) { sendRaw({ t: 'sig', to, d }); },
      // a private room's map: everyone in the room moves to it (the server answers everyone with {t:'map'})
      setMap(map) { if (!joined) return false; sendRaw({ t: 'map', d: { map } }); return true; },
      mine: () => me.presence,
      // guns on the ground (see src/worker.js): put some down, take one (in exchange for put), ask for the list again
      drop(items) { if (!joined) return false; sendRaw({ t: 'drop', d: { items } }); return true; },
      take(id, put) { if (!joined) return false; sendRaw({ t: 'take', d: put ? { id, put } : { id } }); return true; },
      askDrops() { if (!joined) return false; sendRaw({ t: 'drops', d: {} }); return true; },
      // voice servers from the room ({iceServers, ttl?}); null if it does not answer (an older server: ask /api/ice)
      askIce() {
        if (!joined || dead) return Promise.resolve(null);
        return new Promise(done => {
          const f = m => { iceWait.delete(f); clearTimeout(t); done(m); };
          const t = setTimeout(() => f(null), 4000);
          iceWait.add(f);
          if (iceWait.size === 1) sendRaw({ t: 'ice', d: {} });
        });
      },
      onDrops(fn) { dropFns.add(fn); if (joined) { const list = dropList.slice(); setTimeout(() => { if (dropFns.has(fn)) try { fn({ list, now: realNow() + skew }); } catch (e) { console.error('[net] drops', e); } }, 0); } return () => dropFns.delete(fn); },
      // said to this player's own side, in Team deathmatch: the room passes it on to them and to nobody else
      team(d) { if (!open || !joined || WATCHING) return false; sendRaw({ t: 'team', d }); return true; },
      onTeam(fn) { teamFns.add(fn); return () => teamFns.delete(fn); },
      serverNow: () => realNow() + skew, // the room's clock, untouched by anything that moves Date.now
      get: peer => peers.get(peer),
      // in the room before this player, by the room's own numbering (everyone agrees on who came first); an older
      // server sent no numbers, and then it is whoever was there when this page first joined
      earlier: peer => { if (!numbered) return before.has(peer); const no = joinNo.get(peer) || 0; return no < myNo || (no === myNo && peer < peerId); },
    };
  }

  /* ------------------------------------------------------------------ voice chat: WebRTC mesh, audio only
     Every pair of players gets one RTCPeerConnection; the player with the smaller peer id makes the offer, so the two
     sides never collide. Each connection is created with an audio transceiver from the start and the mic is attached or
     detached with replaceTrack, so switching the mic on or off never needs a new offer. 10 players = 9 connections
     each, ~30 kbps per voice: fine for audio.
     A connection shows each side the other's network address. In a private room (friends, by invite) every pair
     connects at once, as before. In an open match (strangers) a pair connects only while one of the two has the mic on
     (vm in the presence) and they may hear each other, and only through Cloudflare's relay when the room hands out TURN
     credentials, so nobody's address goes to the other players. A page from before this (no vm in its presence) is
     connected to as it always was, so voice with it keeps working. Either way the mic goes only to the players who may
     hear it.
     Two channels in a match: team (V) and all (T), one at a time. Team reaches your own team in Team play; all reaches
     everyone in the match, the other team too. In Deathmatch and in the room lobby both reach everyone. The channel goes
     out with the presence (vc: 1 all, 0 team); a page from before channels sends none and counts as team. Who gets the
     mic follows the speaker's own channel, so the other team is sent nothing on team (the hearing gate is only a second
     check). */
  const voice = (() => {
    const conns = new Map(); // peer -> {pc, sender, audio, cands, src, gain, track, idle, t0}
    const chains = new Map(); // peer -> promise, so each peer's signalling runs in order
    const offers = new Map(); // peer -> {sdp, cands}: an offer not answered yet, because this page does not want that connection (yet)
    const latest = new Map(); // peer -> the last offer they sent: only that one is answered
    const calling = new Set(); // peers an offer is being made to
    const noVm = new Map(); // peer -> when this page first saw their presence without vm (see want)
    const log = []; const note = (...a) => { log.push([Math.round(performance.now()), ...a]); if (log.length > 40) log.shift(); }; // the last steps, for __net.voice()
    let room = null, pub = false, ice = null, iceUntil = 0, iceAsk = null, mic = null, micOn = false, upkeepT = 0, chan = 'team';
    const LINGER_MS = 20000; // a connection no longer wanted is closed after this long (a mic switched off and on again keeps it)
    const blocked = new Set(); // audio elements waiting for a user gesture before they may play
    const STUN = [{ urls: ['stun:stun.cloudflare.com:3478'] }];
    const offerer = peer => peerId < peer;
    // Playback. An <audio> element cannot go above 100%, and voices came through much quieter than the gunfire, so every
    // voice runs through Web Audio instead: peer gain (0 or 1, who you may hear) -> volume (0 to 400%, the Settings
    // slider) -> limiter (so a boosted voice never clips) -> speakers. The <audio> element stays, muted: Chrome only
    // feeds a remote stream into Web Audio while an element is also holding it.
    const VOL_KEY = 'saltline.voiceVol', VOL_MAX = 4;
    let vol = parseFloat(store.get(VOL_KEY)); if (!(vol >= 0 && vol <= VOL_MAX)) vol = 2;
    let actx = null, master = null;
    function out() {
      if (actx) return actx;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        const ctx = new AC(), lim = ctx.createDynamicsCompressor();
        lim.threshold.value = -10; lim.knee.value = 8; lim.ratio.value = 12; lim.attack.value = .003; lim.release.value = .2;
        master = ctx.createGain(); master.gain.value = vol;
        master.connect(lim); lim.connect(ctx.destination);
        actx = ctx;
      } catch { actx = null; }
      return actx;
    }
    function unwire(c) {
      for (const n of [c.src, c.gain]) if (n) try { n.disconnect(); } catch { /* fine */ }
      c.src = c.gain = null;
    }
    function wire(c, stream) {
      unwire(c);
      if (!out()) { c.audio.volume = Math.min(1, vol); return; } // no Web Audio: plain element, 100% at most
      try {
        c.src = actx.createMediaStreamSource(stream);
        c.gain = actx.createGain(); c.gain.gain.value = 0; // the next tick opens it if you may hear this player
        c.src.connect(c.gain); c.gain.connect(master);
        c.audio.muted = true;
      } catch { unwire(c); c.audio.muted = false; c.audio.volume = Math.min(1, vol); }
    }
    const supported = !WATCHING && typeof RTCPeerConnection === 'function' && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

    function play(a) { const p = a.play(); if (p && p.catch) p.catch(() => blocked.add(a)); }
    const unblock = () => { for (const a of blocked) { blocked.delete(a); play(a); } if (actx && actx.state === 'suspended') actx.resume().catch(() => {}); };
    addEventListener('pointerdown', unblock, true); addEventListener('keydown', unblock, true);

    // the voice servers: from the room over its socket (TURN credentials come only that way), or from /api/ice (an
    // older server). TURN credentials run out (ttl, seconds), so they are asked for again well before that
    function iceServers() {
      if (ice && performance.now() < iceUntil) return Promise.resolve(ice);
      if (!iceAsk) {
        const r = room;
        iceAsk = (async () => {
          let got = await r.askIce();
          if (!got) try { const res = await fetch('/api/ice?room=' + r.code); if (res.ok) got = await res.json(); } catch { /* STUN below */ }
          note('ice', got ? (got.ttl ? 'turn' : 'stun') : 'none');
          if (got && Array.isArray(got.iceServers)) {
            ice = got.iceServers;
            iceUntil = performance.now() + (got.ttl > 0 ? got.ttl * 750 : 3600e3); // (STUN alone is asked for again hourly, in case TURN came on)
          }
          return ice || STUN;
        })().finally(() => { iceAsk = null; });
      }
      return iceAsk;
    }
    const hasTurn = servers => servers.some(s => [].concat(s.urls || []).some(u => /^turns?:/i.test(u)));
    // (a step that never ends, as one on a connection closed under it can, would hold up every later one: 30 s at most)
    function queue(peer, fn) {
      const step = () => Promise.race([fn(), sleep(30000).then(() => { throw new Error('a step timed out'); })]);
      const next = (chains.get(peer) || Promise.resolve()).then(step).catch(e => console.warn('[voice]', peer, e && e.message || e));
      chains.set(peer, next);
      return next;
    }
    function close(peer) {
      const c = conns.get(peer); if (!c) return;
      conns.delete(peer);
      try { c.pc.close(); } catch { /* fine */ }
      unwire(c);
      c.audio.srcObject = null; c.audio.remove(); blocked.delete(c.audio);
    }
    function make(peer, servers) {
      close(peer);
      // open match: through the relay only, when there is one, so this page's address is never sent to the other player
      const pc = new RTCPeerConnection({ iceServers: servers, ...(pub && hasTurn(servers) ? { iceTransportPolicy: 'relay' } : {}) });
      const audio = document.createElement('audio');
      audio.autoplay = true; audio.setAttribute('playsinline', ''); audio.hidden = true;
      document.body.appendChild(audio);
      const c = { pc, sender: null, audio, cands: [], src: null, gain: null, track: null, idle: 0, t0: performance.now() };
      pc.onicecandidate = e => { if (e.candidate && conns.get(peer) === c) room.sig(peer, { k: 'cand', c: e.candidate.toJSON() }); };
      pc.ontrack = e => { const s = (e.streams && e.streams[0]) || new MediaStream([e.track]); audio.srcObject = s; wire(c, s); play(audio); };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' && conns.get(peer) === c && offerer(peer)) {
          setTimeout(() => { if (conns.get(peer) === c && room.get(peer)) call(peer); }, 1500 + Math.random() * 1500);
        }
      };
      conns.set(peer, c);
      return c;
    }
    // the mic goes to this connection only while the other player may hear it
    async function attach(c, peer) {
      if (!c.sender) return;
      const track = micOn && mic && reaches(peer) ? mic.getAudioTracks()[0] || null : null;
      if (track === c.track) return;
      c.track = track;
      await c.sender.replaceTrack(track).catch(() => { c.track = undefined; }); // (tried again on the next upkeep)
    }
    async function flush(c) {
      for (const cand of c.cands.splice(0)) await c.pc.addIceCandidate(cand).catch(() => {});
    }
    function call(peer) {
      calling.add(peer);
      return queue(peer, async () => {
        const c = make(peer, await iceServers());
        c.sender = c.pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
        await attach(c, peer);
        await c.pc.setLocalDescription(await c.pc.createOffer());
        c.n = rnd(8); // the answer to this offer names it, so a late answer to an earlier offer is not taken for it
        room.sig(peer, { k: 'offer', sdp: c.pc.localDescription.sdp, n: c.n }); note('offer out', peer);
      }).finally(() => calling.delete(peer));
    }
    // answer an offer kept for later (see onSig)
    function answer(from) {
      const o = offers.get(from); if (!o) return;
      offers.delete(from);
      calling.add(from);
      return queue(from, async () => {
        const servers = await iceServers();
        if (latest.get(from) !== o) return; // a newer offer came meanwhile: that one is answered instead
        const c = make(from, servers); // every offer comes from a fresh connection on the other side
        c.cands.push(...o.cands);
        await c.pc.setRemoteDescription({ type: 'offer', sdp: o.sdp });
        const tr = c.pc.getTransceivers()[0];
        if (tr) { tr.direction = 'sendrecv'; c.sender = tr.sender; }
        await attach(c, from);
        await c.pc.setLocalDescription(await c.pc.createAnswer());
        room.sig(from, { k: 'answer', sdp: c.pc.localDescription.sdp, ...(o.n ? { n: o.n } : {}) }); note('answer out', from);
        await flush(c);
      }).finally(() => calling.delete(from));
    }
    function onSig(from, d) {
      if (!supported || !room) return;
      if (d.k !== 'cand') note(d.k + ' in', from, want(from));
      if (d.k === 'offer' && typeof d.sdp === 'string') {
        // kept, and answered at once if this page wants the connection; otherwise once it does (the other side may
        // have seen a mic go on a moment before this page did). An offer nobody wants is never answered. (The connection
        // it replaces is closed in turn, in answer: closed under a step still running, it would hold that step for ever)
        const o = { sdp: d.sdp, cands: [], n: typeof d.n === 'string' ? d.n.slice(0, 16) : '' };
        offers.set(from, o); latest.set(from, o);
        if (want(from)) answer(from);
        return;
      }
      if (d.k === 'cand' && d.c && offers.has(from)) { const o = offers.get(from); if (o.cands.length < 64) o.cands.push(d.c); return; }
      queue(from, async () => {
        if (d.k === 'answer' && typeof d.sdp === 'string') {
          const c = conns.get(from);
          // (a page from before offers were named sends none: its answer is taken as before)
          if (c && c.pc.signalingState === 'have-local-offer' && (d.n === undefined || d.n === c.n)) { await c.pc.setRemoteDescription({ type: 'answer', sdp: d.sdp }); await flush(c); }
        } else if (d.k === 'cand' && d.c) {
          const c = conns.get(from); if (!c) return;
          if (c.pc.remoteDescription) await c.pc.addIceCandidate(d.c).catch(() => {}); else c.cands.push(d.c);
        }
      });
    }

    // whether a voice on a channel gets from one player to another: everyone while both are in the room lobby; in a
    // match, the players in the same match, and in Team play on the team channel only the speaker's own team
    function carries(from, to, all) {
      const live = x => (x.m === 'dm' || x.m === 'tdm') && Array.isArray(x.p);
      if (!live(from)) return !live(to);
      return live(to) && to.m === from.m && (from.m !== 'tdm' || all || to.tm === from.tm);
    }
    const presenceOf = peer => (room.get(peer) || {}).presence || {};
    // my mic reaches them (on my channel); their mic reaches me (on theirs)
    const reaches = peer => carries(room.mine() || {}, presenceOf(peer), chan === 'all');
    const hears = peer => { const p = presenceOf(peer); return carries(p, room.mine() || {}, p.vc === 1); };
    // whether this page holds a voice connection with that player (see the note at the top)
    function want(peer) {
      const p = room && room.get(peer); if (!p) return false;
      if (!pub) return true;
      const pr = p.presence || {};
      if (!('vm' in pr)) {
        // a page from before vm: as it always was. A page of today sends vm a moment after its first presence, so a
        // player is taken for an older page only after a few seconds without it (and with no presence yet: wait)
        if (!('uid' in pr)) return false;
        if (!noVm.has(peer)) noVm.set(peer, performance.now());
        return performance.now() - noVm.get(peer) > 3000;
      }
      noVm.delete(peer); // (the wait starts over if a full state without vm comes later: a reload of a page of today)
      return (micOn && reaches(peer)) || (pr.vm === 1 && hears(peer));
    }
    // a few times a second: make the connections that are wanted, close the ones that have not been for a while, and
    // send the mic where it may be heard
    function upkeep() {
      if (!room || !supported || !room.connected()) return; // (nothing to do without the socket; after a leave the old list stays)
      const now = performance.now(), mine = room.mine() || {};
      // the mic's state goes out with this page's presence once the game has sent its own (not before: a page that sends
      // presence before the game does replaces, in the room, what it had sent before a reload)
      const vc = chan === 'all' ? 1 : 0;
      if (room.connected() && 'uid' in mine && (mine.vm !== (micOn ? 1 : 0) || mine.vc !== vc)) room.presence({ vm: micOn ? 1 : 0, vc }).catch(() => {});
      for (const x of room.peers()) {
        if (x.sameTab) continue;
        const peer = x.peer, c = conns.get(peer);
        if (want(peer)) {
          if (c) c.idle = 0;
          if (calling.has(peer)) continue;
          if (offers.has(peer)) { answer(peer); continue; }
          if (offerer(peer) && (!c || c.pc.connectionState === 'closed' || (c.pc.signalingState === 'have-local-offer' && now - c.t0 > 30000))) { call(peer); continue; }
        } else if (c) {
          if (!c.idle) c.idle = now;
          else if (now - c.idle > LINGER_MS && !calling.has(peer)) { close(peer); continue; }
        }
        if (c) attach(c, peer);
      }
    }
    const nameOf = peer => { const p = (room.get(peer) || {}).presence || {}; return (typeof p.n === 'string' && p.n.trim()) || 'Breacher ' + peer.slice(-3).toUpperCase(); };

    return {
      supported,
      bind(r, kind) {
        room = r; pub = kind === 'public';
        clearInterval(upkeepT); upkeepT = setInterval(upkeep, 300);
      },
      onHello(list) {
        if (!supported) return;
        for (const peer of [...conns.keys()]) if (!list.includes(peer)) close(peer);
        for (const peer of list) {
          const c = conns.get(peer);
          if (offerer(peer) && want(peer) && !calling.has(peer) && (!c || c.pc.connectionState === 'failed' || c.pc.connectionState === 'closed')) call(peer);
        }
      },
      onJoin(peer) { if (supported && offerer(peer) && want(peer)) call(peer); },
      onLeave(peer) { close(peer); chains.delete(peer); offers.delete(peer); latest.delete(peer); noVm.delete(peer); },
      onSig,
      async micOn(c) {
        if (c) chan = c === 'all' ? 'all' : 'team';
        if (!mic) mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        micOn = true;
        for (const [peer, c] of conns) attach(c, peer);
        upkeep();
      },
      // team or all; switched while the mic is on, the other side's connections are cut off from it at once
      get channel() { return chan; },
      setChannel(c) {
        chan = c === 'all' ? 'all' : 'team';
        for (const [peer, c2] of conns) attach(c2, peer);
        upkeep();
      },
      micOff() {
        micOn = false;
        upkeep();
        for (const [peer, c] of conns) attach(c, peer);
        if (mic) { mic.getTracks().forEach(t => t.stop()); mic = null; } // releases the mic, so the browser's mic light goes off
      },
      // how loud other players' voices are: 0 to 4 (400%), kept for the next visit
      get volume() { return vol; },
      maxVolume: VOL_MAX,
      setVolume(v) {
        vol = Math.max(0, Math.min(VOL_MAX, +v || 0));
        store.set(VOL_KEY, String(vol));
        if (master) master.gain.value = vol;
        for (const c of conns.values()) if (!c.gain) c.audio.volume = Math.min(1, vol);
      },
      debug: () => ({ log: log.slice(), mic: micOn, channel: chan, volume: vol, boosted: !!actx, open: pub, turn: !!ice && hasTurn(ice), waiting: [...offers.keys()],
        wanted: room ? room.peers().filter(x => !x.sameTab && want(x.peer)).map(x => x.peer) : [],
        peers: [...conns].map(([peer, c]) => ({ peer, state: c.pc.connectionState, reaches: reaches(peer), hears: hears(peer), signal: c.pc.signalingState, relay: c.pc.getConfiguration().iceTransportPolicy === 'relay', sending: !!c.track, muted: c.gain ? c.gain.gain.value === 0 : c.audio.muted, hearing: !!c.audio.srcObject })) }),
      // runs a few times a second: mute who you shouldn't hear, report who is talking ({n: name, all: on the all
      // channel in Team play, so the other team hears it too})
      tick() {
        const talking = [];
        if (!room) return talking;
        const mine = room.mine() || {}, tdm = mine.m === 'tdm' && Array.isArray(mine.p);
        for (const [peer, c] of conns) {
          const on = hears(peer);
          if (c.gain) { const g = on ? 1 : 0; if (c.gain.gain.value !== g) c.gain.gain.value = g; }
          else if (c.audio.muted === on) c.audio.muted = !on;
          if (!on) continue;
          try {
            const r = c.pc.getReceivers()[0], s = r && r.getSynchronizationSources && r.getSynchronizationSources()[0];
            if (s && s.audioLevel > 0.04 && performance.timeOrigin + performance.now() - s.timestamp < 500) talking.push({ n: nameOf(peer), all: tdm && presenceOf(peer).vc === 1, foe: tdm && presenceOf(peer).tm !== mine.tm });
          } catch { /* not connected yet */ }
        }
        return talking;
      },
    };
  })();

  /* ------------------------------------------------------------------ the mic, as the game sees it */
  let micGranted = false;
  async function micState() {
    if (!voice.supported) return 'unavailable';
    try { const r = await navigator.permissions.query({ name: 'microphone' }); return r.state; } catch { return micGranted ? 'granted' : 'prompt'; }
  }
  async function micRequest() {
    const st = await micState();
    if (st !== 'prompt') return st;
    // a mic prompt nobody asked for is rude, so ask only on a key or tap
    if (navigator.userActivation && !navigator.userActivation.isActive) return 'prompt';
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach(t => t.stop());
      micGranted = true;
      return 'granted';
    } catch { return 'denied'; }
  }
  // the game's mic: state() and request() follow the browser's permission, start() opens the mic to the room, stop() closes it
  function makeVoiceMic() {
    const fns = [];
    const emit = e => { for (const f of fns) try { f(e); } catch { /* fine */ } };
    return {
      state: micState, request: micRequest, onState(f) { fns.push(f); },
      async start(channel) {
        emit({ state: 'starting' });
        try { await voice.micOn(channel); } catch (e) {
          const code = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'not_granted' : 'error';
          emit({ state: 'idle', reason: code });
          throw { code };
        }
        emit({ state: 'listening' });
      },
      async stop() { voice.micOff(); emit({ state: 'idle' }); },
      // the channel: 'team' (V) or 'all' (T); switching keeps the mic on
      get channel() { return voice.channel; },
      setChannel(c) { voice.setChannel(c); },
    };
  }

  let resolveRoom;
  const roomReady = new Promise(r => { resolveRoom = r; });
  const session = { kind: '', code: '' }; // kind: '' (choosing) | 'public' | 'private' | 'solo' | 'dead'
  let room = null;
  function startRoom(code, kind) {
    if (room) return;
    session.kind = kind; session.code = code;
    document.documentElement.classList.toggle('net-public', kind === 'public');
    room = makeRoom(code, {
      onHello: l => voice.onHello(l), onJoin: p => voice.onJoin(p), onLeave: p => voice.onLeave(p), onSig: (f, d) => voice.onSig(f, d),
      onCount: n => ui.count(n), onWatching: n => ui.watching(n), onFatal: why => ui.fatal(why), onMap: (map, by, hello) => ui.roomMap(map, by, hello),
    });
    voice.bind(room, kind);
    resolveRoom(room);
  }
  const voiceMic = makeVoiceMic();
  window.__net = { session, voice: () => voice.debug(), room: () => room }; // for the console: __net.voice(); the room for the colour rows

  window.__SALTLINE_ROOM = () => roomReady; // the room for the rest of the page (web/bag.js), once it is set up
  window.__SALTLINE_HOST = { uid, room: roomReady, mic: roomReady.then(r => (r && voice.supported ? voiceMic : null)) };

  /* ------------------------------------------------------------------ front end (home, quick play, private match, room lobby), voice panel */
  const ui = (() => {
    const css = document.createElement('style');
    css.textContent = `
      /* ---- the front end: home, quick play, private match and the room lobby, before and between matches.
         The game's own look: bone on near-black, the amber signal, condensed display type, square corners. ---- */
      .net-gate { position: fixed; inset: 0; z-index: 1000; display: grid; grid-template-rows: auto minmax(min-content, 1fr) auto; overflow-y: auto; overscroll-behavior: contain;
        padding: max(18px, env(safe-area-inset-top)) max(var(--gr, 16px), 4vw) max(18px, env(safe-area-inset-bottom)) max(var(--gl, 16px), 5vw);
        background: linear-gradient(90deg, rgba(11,13,15,.95) 0%, rgba(11,13,15,.86) 40%, rgba(11,13,15,.5) 74%, rgba(11,13,15,.28) 100%);
        color: var(--bone, #e8e4da); font-family: var(--f-label, 'Barlow Condensed', sans-serif); -webkit-user-select: none; user-select: none; }
      .net-gate[hidden] { display: none; }
      .net-gate button { font-family: inherit; }
      @keyframes net-pulse { 50% { opacity: .25; } }

      /* top bar: the mark and where you are on the left, who you are on the right */
      .fe-top { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 44px; }
      .fe-brand { display: flex; align-items: baseline; gap: 14px; min-width: 0; }
      .fe-mark { font: 900 26px/1 var(--f-display, Impact, sans-serif); letter-spacing: .02em; }
      .fe-crumb { font: 500 12px/1 var(--f-mono, monospace); letter-spacing: .16em; text-transform: uppercase; color: var(--bone-dim, rgba(232,228,218,.64)); white-space: nowrap; }
      .fe-crumb:not(:empty)::before { content: '/'; margin-right: 14px; color: var(--bone-faint, rgba(232,228,218,.3)); }
      .fe-me { display: flex; align-items: center; gap: 18px; }
      .fe-online { font: 500 11px/1 var(--f-mono, monospace); letter-spacing: .14em; text-transform: uppercase; color: var(--bone-dim, rgba(232,228,218,.64)); white-space: nowrap; }
      .fe-online:empty { display: none; }
      .net-live { display: inline-flex; align-items: center; gap: 8px; color: var(--bone, #e8e4da); }
      .net-live i { width: 7px; height: 7px; border-radius: 50%; background: var(--signal, #ffb347); animation: net-pulse 2.4s ease-in-out infinite; }
      .fe-name { display: flex; align-items: center; border: 1px solid var(--line, rgba(232,228,218,.2)); background: rgba(11,13,15,.6); border-radius: 2px; transition: border-color .18s ease; }
      .fe-name:hover { border-color: var(--bone-dim, rgba(232,228,218,.64)); }
      .fe-name:focus-within { border-color: var(--signal, #ffb347); }
      .fe-name span { padding: 0 0 0 12px; font: 500 10px/1 var(--f-mono, monospace); letter-spacing: .16em; text-transform: uppercase; color: var(--bone-dim, rgba(232,228,218,.64)); }
      .fe-name input { width: 150px; min-width: 0; background: transparent; border: 0; outline: none; color: var(--bone, #e8e4da); font: 600 17px/1 var(--f-label, sans-serif); letter-spacing: .04em;
        padding: 11px 12px; -webkit-user-select: text; user-select: text; }
      .fe-name input::placeholder { color: var(--bone-faint, rgba(232,228,218,.3)); }

      .fe-body { align-self: center; padding: 28px 0 24px; min-width: 0; }
      /* home: the maps fill the screen, one click plays; the bar under them holds the rest */
      .net-gate[data-screen="home"] { background: var(--ink, #0b0d0f); gap: 14px; }
      .net-gate[data-screen="home"] .fe-body { align-self: stretch; display: grid; padding: 0; }
      .fe-home { display: grid; grid-template-rows: minmax(300px, 1fr) auto auto auto; gap: 12px; min-width: 0; }
      .fe-panels { display: flex; gap: 4px; min-width: 0; }
      .fe-panel { position: relative; flex: 1 1 0; min-width: 0; padding: 0; border: 0; border-radius: 2px; overflow: hidden; cursor: pointer; text-align: left; color: var(--bone, #e8e4da); background: #15181b; transition: flex-grow .28s cubic-bezier(.2,.7,.2,1); }
      .fe-panel img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; filter: brightness(.72); transition: filter .2s ease; }
      .fe-panel::after { content: ''; position: absolute; inset: 0; background: linear-gradient(to top, rgba(5,6,7,.92) 0%, rgba(5,6,7,.5) 26%, rgba(5,6,7,0) 52%); }
      .fe-panel-t { position: absolute; left: 20px; right: 12px; bottom: 20px; z-index: 1; display: grid; justify-items: start; gap: 7px; }
      .fe-panel-t i { padding: 11px 26px 10px; margin-bottom: 6px; background: var(--signal, #ffb347); color: var(--ink, #0b0d0f); border-radius: 2px; font: 900 30px/.9 var(--f-display, Impact, sans-serif); letter-spacing: .03em; text-transform: uppercase; opacity: 0; transition: opacity .15s ease; }
      .fe-panel-t b { font: 900 clamp(22px, 2.5vw, 42px)/.95 var(--f-display, Impact, sans-serif); letter-spacing: .01em; }
      .fe-panel-t small { min-height: 2.5em; font-size: 16px; line-height: 1.25; color: var(--bone-dim, rgba(232,228,218,.7)); }
      .fe-panel.last { flex-grow: 1.7; }
      .fe-panels:hover .fe-panel.last:not(:hover) { flex-grow: 1; }
      .fe-panel:hover:not(:disabled), .fe-panel:focus-visible { flex-grow: 1.7 !important; }
      .fe-panel.last img, .fe-panel:hover:not(:disabled) img, .fe-panel:focus-visible img { filter: none; }
      .fe-panels:hover .fe-panel.last:not(:hover) img { filter: brightness(.72); }
      .fe-panel.last i, .fe-panel:hover i, .fe-panel:focus-visible i { opacity: 1; }
      .fe-panels:hover .fe-panel.last:not(:hover) i { opacity: 0; }
      .fe-panel:active:not(:disabled) i { background: var(--signal-hot, #ffc977); }
      .fe-panel:focus-visible { outline: 2px solid var(--bone, #e8e4da); outline-offset: -4px; }
      .fe-panel:disabled { cursor: default; }
      .fe-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
      .fe-gap { flex: 1; }
      .fe-bar .fe-code-in { width: 136px; flex: none; min-height: 44px; padding: 0 12px; font: 600 17px/1 var(--f-label, sans-serif); letter-spacing: .08em; }
      .fe-bar .fe-code-in::placeholder { text-transform: none; letter-spacing: 0; color: var(--bone-dim, rgba(232,228,218,.64)); }
      .fe-home .fe-status:empty { display: none; }
      .fe-hint { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 18px; margin: 0; min-height: 20px; font-size: 16px; line-height: 1.3; color: var(--bone-dim, rgba(232,228,218,.7)); }
      .fe-hint b { margin-right: 6px; font-weight: 600; color: var(--signal, #ffb347); }
      .fe-status:not(:empty) + .fe-hint { display: none; }
      .fe-panel-t em { font: 600 17px/1 var(--f-label, sans-serif); font-style: normal; color: var(--signal, #ffb347); white-space: nowrap; display: none; }
      .fe-panel.last em, .fe-panel:hover em, .fe-panel:focus-visible em { display: block; }
      .fe-panels:hover .fe-panel.last:not(:hover) em { display: none; }

      /* on the way into a match or the mission: the map, what is starting, what is happening, Cancel */
      .net-gate[data-screen="wait"] { background: var(--ink, #0b0d0f); }
      .net-gate[data-screen="wait"] .fe-me { visibility: hidden; }
      .net-gate[data-screen="wait"] .fe-body { align-self: end; padding-bottom: 7vh; }
      .fe-wait img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; filter: brightness(.5); }
      .fe-wait::after { content: ''; position: absolute; inset: 0; background: linear-gradient(90deg, rgba(11,13,15,.86), rgba(11,13,15,.1) 70%); }
      .fe-wait > div { position: relative; z-index: 1; display: grid; justify-items: start; gap: 12px; }
      .fe-wait .fe-h { font-size: clamp(48px, 7vw, 104px); white-space: normal; } .fe-wait .fe-lead { margin: 0; font-size: 21px; color: var(--bone, #e8e4da); } .fe-wait .fe-status { font-size: 19px; margin-bottom: 6px; }
      .net-gate[data-screen="wait"] .fe-top { position: relative; z-index: 1; }

      /* one of a short row: mode, gun */
      .fe-seg { display: inline-flex; border: 1px solid var(--line, rgba(232,228,218,.2)); border-radius: 2px; background: rgba(11,13,15,.6); }
      .fe-seg button { appearance: none; display: inline-flex; align-items: center; gap: 8px; min-height: 42px; padding: 0 16px; border: 0; background: none; color: var(--bone-dim, rgba(232,228,218,.7)); cursor: pointer; font-size: 17px; white-space: nowrap; transition: color .15s ease, background .15s ease; }
      .fe-seg button + button { border-left: 1px solid var(--line, rgba(232,228,218,.2)); }
      .fe-seg b { font-weight: 600; } .fe-seg em { font-style: normal; font-size: 14px; } .fe-seg em:empty { display: none; }
      .fe-seg button:hover:not(:disabled) { color: var(--bone, #e8e4da); background: rgba(232,228,218,.07); }
      .fe-seg button[aria-pressed="true"] { color: var(--signal, #ffb347); background: rgba(34,27,16,.86); }
      .fe-seg button:focus-visible { outline: 2px solid var(--signal, #ffb347); outline-offset: 2px; }
      .fe-seg button:disabled { cursor: default; opacity: .55; }
      .fe-opts { display: flex; flex-wrap: wrap; gap: 0 28px; }
      .fe-news { display: inline-flex; align-items: center; gap: 9px; }
      .fe-news i { display: none; width: 7px; height: 7px; border-radius: 50%; background: var(--signal, #ffb347); }
      html.news-new .fe-news i { display: block; }
      .fe-screen[hidden] { display: none !important; }
      .fe-split { display: grid; grid-template-columns: minmax(300px, 420px) minmax(0, 1fr); gap: clamp(28px, 4.5vw, 72px); align-items: start; }
      .fe-col { display: flex; flex-direction: column; min-width: 0; }
      .fe-h { margin: 0 0 6px; font: 900 clamp(42px, 4.4vw, 64px)/.9 var(--f-display, Impact, sans-serif); letter-spacing: .01em; text-transform: uppercase; white-space: nowrap; }
      .fe-k { margin: 22px 0 10px; font: 500 11px/1 var(--f-mono, monospace); letter-spacing: .16em; text-transform: uppercase; color: var(--bone-dim, rgba(232,228,218,.64)); }
      .fe-col > .fe-k:first-child { margin-top: 0; }

      /* home: the mark, then the three ways in */
      /* a shimmer every 3 s: an even band of light with soft edges crosses the button over its label and leaves it
         completely (his sweep: "evened out", "completely out", "not stuck on the right"); fast launch, long settle */
      @keyframes fe-shimmer { 0% { transform: translateX(-110%); animation-timing-function: cubic-bezier(.25, 0, 0, 1); } 37%, 100% { transform: translateX(110%); } }

      /* a mode: one row of a single choice */

      /* a map: its picture from above, the name on a dark fade at the bottom */
      /* every map on one line, however many there are */
      .fe-maps { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 12px; }
      /* the gun cards under the maps: three map columns wide, so each gun card lines up with a map card */
      .fe-col [data-fe="gun-slot"] .gun-cards { gap: 12px; width: calc((100% - 36px) * .75 + 24px); }
      .fe-map { position: relative; appearance: none; display: block; width: 100%; aspect-ratio: 16 / 9; padding: 0; overflow: hidden; cursor: pointer; text-align: left; color: var(--bone, #e8e4da);
        background: #15181b; border: 1px solid var(--line, rgba(232,228,218,.2)); border-radius: 2px; transition: border-color .18s ease; }
      .fe-map img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transition: transform .45s cubic-bezier(.2, .7, .2, 1), filter .18s ease; filter: saturate(.9) brightness(.92); }
      .fe-map::after { content: ''; position: absolute; inset: 0; background: linear-gradient(to top, rgba(5,6,7,.94) 0%, rgba(5,6,7,.62) 34%, rgba(5,6,7,0) 66%); pointer-events: none; }
      .fe-map::before { content: ''; position: absolute; inset: 0; z-index: 2; box-shadow: inset 0 0 0 2px var(--signal, #ffb347); opacity: 0; transition: opacity .18s ease; pointer-events: none; }
      .fe-map-t { position: absolute; left: 14px; right: 14px; bottom: 12px; z-index: 1; display: grid; gap: 5px; }
      .fe-map-t b { font: 700 clamp(17px, 1.6vw, 24px)/1 var(--f-display, Impact, sans-serif); letter-spacing: .03em; text-transform: uppercase; }
      .fe-map-t small { font-size: 13px; line-height: 1.25; color: var(--bone-dim, rgba(232,228,218,.64)); }
      .fe-map-beta { position: absolute; right: 10px; top: 10px; z-index: 1; padding: 3px 6px; border: 1px solid var(--signal, #ffb347); background: rgba(11,13,15,.72); color: var(--signal, #ffb347); font: 500 10px/1 var(--f-mono, monospace); letter-spacing: .14em; text-transform: uppercase; pointer-events: none; }   /* a beta map: always shown, opposite Selected */
      /* five maps on a line leave a card too low for the badge above a name and its two or three lines: there the lines go, and
         the name is smaller, as it may take two lines itself (Saltline Terminal) */
      .fe-map { container-type: inline-size; }
      .fe-map-tag { position: absolute; left: 10px; top: 10px; z-index: 1; padding: 4px 6px; background: var(--signal, #ffb347); color: var(--ink, #0b0d0f); font: 500 10px/1 var(--f-mono, monospace); letter-spacing: .14em; text-transform: uppercase; opacity: 0; transform: translateY(-3px); transition: opacity .18s ease, transform .18s ease; }
      .fe-map:hover:not(:disabled) { border-color: var(--bone-dim, rgba(232,228,218,.64)); }
      .fe-map:hover:not(:disabled) img { transform: scale(1.045); filter: saturate(1) brightness(1); }
      .fe-map:active:not(:disabled) img { transform: scale(1.02); }
      .fe-map:focus-visible { outline: 2px solid var(--signal, #ffb347); outline-offset: 2px; }
      .fe-map[aria-pressed="true"] { border-color: var(--signal, #ffb347); }
      .fe-map[aria-pressed="true"]::before, .fe-map[aria-pressed="true"] .fe-map-tag { opacity: 1; transform: none; }
      .fe-map[aria-pressed="true"] img { filter: saturate(1) brightness(1); }
      .fe-map[aria-pressed="true"] .fe-map-t b { color: var(--signal, #ffb347); }
      .fe-map:disabled { cursor: default; }
      @container (max-width: 250px) { .fe-map-t small { display: none; } .fe-map-t { bottom: 8px; } .fe-map-t b { font-size: 15px; } .fe-map-tag { top: 5px; padding: 3px 5px; } }

      /* the one big action of a screen, and the smaller ones */
      .fe-go { margin-top: 22px; display: grid; gap: 12px; }
      .fe-cta { appearance: none; display: grid; gap: 7px; width: 100%; text-align: left; padding: 18px 22px 17px; cursor: pointer; border: 0; border-radius: 2px;
        background: var(--signal, #ffb347); color: var(--ink, #0b0d0f); transition: background .15s ease, transform .1s ease; }
      .fe-cta > span { font: 900 32px/.9 var(--f-display, Impact, sans-serif); letter-spacing: .03em; text-transform: uppercase; }
      .fe-cta small { font: 500 11px/1.2 var(--f-mono, monospace); letter-spacing: .12em; text-transform: uppercase; opacity: .72; }
      .fe-cta small:empty { display: none; }
      .fe-cta:hover:not(:disabled) { background: var(--signal-hot, #ffc977); }
      .fe-cta:active:not(:disabled) { transform: translateY(1px); }
      .fe-cta:focus-visible { outline: 2px solid var(--bone, #e8e4da); outline-offset: 3px; }
      .fe-cta:disabled { cursor: default; opacity: .55; }
      .fe-also { display: flex; flex-wrap: wrap; gap: 10px; }
      .fe-btn { appearance: none; border: 1px solid var(--line, rgba(232,228,218,.2)); background: rgba(11,13,15,.6); color: var(--bone, #e8e4da); border-radius: 2px;
        font: 600 14px/1 var(--f-label, sans-serif); letter-spacing: .1em; text-transform: uppercase; padding: 12px 15px; cursor: pointer; white-space: nowrap;
        transition: border-color .15s ease, background .15s ease, color .15s ease; }
      .fe-btn:hover:not(:disabled) { border-color: var(--bone-dim, rgba(232,228,218,.64)); background: rgba(11,13,15,.82); }
      .fe-btn:active:not(:disabled) { color: var(--signal, #ffb347); border-color: var(--signal, #ffb347); }
      .fe-btn:focus-visible { outline: 2px solid var(--signal, #ffb347); outline-offset: 2px; }
      .fe-btn:disabled { cursor: default; opacity: .5; }
      .fe-status { min-height: 20px; margin: 0; font-size: 16px; line-height: 1.3; color: var(--bone-dim, rgba(232,228,218,.64)); }
      .fe-status a { color: var(--bone, #e8e4da); text-underline-offset: 3px; }
      .fe-status a:hover { color: var(--signal, #ffb347); }
      .fe-status a:focus-visible, .fe-agents:focus-visible { outline: 2px solid var(--signal, #ffb347); outline-offset: 2px; }
      .fe-status.err { color: var(--alarm, #ff5a40); }
      .fe-status.busy::before { content: ''; display: inline-block; width: 8px; height: 8px; margin-right: 10px; border-radius: 50%; background: var(--signal, #ffb347); animation: net-pulse 1s ease-in-out infinite; }

      /* private match: join with a code */
      .fe-join { display: flex; gap: 8px; }
      .fe-code-in { flex: 1; min-width: 0; background: rgba(11,13,15,.6); border: 1px solid var(--line, rgba(232,228,218,.2)); border-radius: 2px; color: var(--bone, #e8e4da);
        font: 500 20px/1 var(--f-mono, monospace); letter-spacing: .3em; text-transform: uppercase; padding: 11px 14px; -webkit-user-select: text; user-select: text; }
      .fe-code-in::placeholder { color: var(--bone-faint, rgba(232,228,218,.3)); }
      .fe-code-in:hover { border-color: var(--bone-dim, rgba(232,228,218,.64)); }
      .fe-code-in:focus { outline: none; border-color: var(--signal, #ffb347); }

      /* the room lobby */
      .fe-room-h { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
      .fe-code { display: flex; align-items: center; gap: 12px; padding: 0 14px; min-height: 44px; border: 1px solid var(--line, rgba(232,228,218,.2)); background: rgba(11,13,15,.6); border-radius: 2px; }
      .fe-code span { font: 500 10px/1 var(--f-mono, monospace); letter-spacing: .16em; text-transform: uppercase; color: var(--bone-dim, rgba(232,228,218,.64)); }
      .fe-code b { font: 500 22px/1 var(--f-mono, monospace); letter-spacing: .28em; color: var(--signal, #ffb347); }
      .fe-code em { font: 500 11px/1 var(--f-mono, monospace); font-style: normal; letter-spacing: .1em; color: var(--bone-dim, rgba(232,228,218,.64)); }
      .fe-teams { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
      .fe-teams.ffa { grid-template-columns: minmax(0, 1fr); }
      .fe-team { display: flex; flex-direction: column; border: 1px solid var(--line, rgba(232,228,218,.2)); background: rgba(11,13,15,.6); border-radius: 2px; min-width: 0; }
      .fe-team-h { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 12px 14px 10px; border-bottom: 1px solid var(--line, rgba(232,228,218,.2)); }
      .fe-team-h b { font: 700 22px/1 var(--f-display, Impact, sans-serif); letter-spacing: .04em; text-transform: uppercase; }
      .fe-team-h span { font: 500 11px/1 var(--f-mono, monospace); letter-spacing: .1em; text-transform: uppercase; color: var(--bone-dim, rgba(232,228,218,.64)); white-space: nowrap; }
      .fe-team ul { list-style: none; margin: 0; padding: 6px 0; flex: 1; min-height: 48px; }
      .fe-team li { display: flex; align-items: center; gap: 9px; padding: 6px 14px; font-size: 16px; line-height: 1.2; }
      .fe-team li i { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--bone-dim, rgba(232,228,218,.64)); }
      .fe-team li .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .fe-team li .you { font: 500 10px/1 var(--f-mono, monospace); letter-spacing: .14em; text-transform: uppercase; color: var(--signal, #ffb347); }
      .fe-team li .sc { font: 500 12px/1 var(--f-mono, monospace); color: var(--bone-dim, rgba(232,228,218,.64)); font-variant-numeric: tabular-nums; }
      .fe-team li.empty { color: var(--bone-faint, rgba(232,228,218,.3)); font-size: 15px; }
      .fe-team .fe-btn { margin: 0 10px 10px; }
      .fe-team .fe-join-team { margin: 0 10px 10px; appearance: none; border: 0; border-radius: 2px; padding: 14px 16px 13px; cursor: pointer; text-align: center;
        background: var(--team, #e8e4da); color: #0b0d0f; font: 900 22px/1 var(--f-display, Impact, sans-serif); letter-spacing: .04em; text-transform: uppercase;
        transition: filter .15s ease, transform .1s ease; }
      .net-gate .fe-team .fe-join-team { background: none; color: var(--team, #e8e4da); box-shadow: inset 0 0 0 1px var(--team, #e8e4da); padding: 11px 12px 10px; }   /* quieter than Start match */
      .net-gate .fe-team .fe-join-team:hover:not(:disabled) { background: var(--team, #e8e4da); color: var(--ink, #0b0d0f); }
      .fe-team .fe-join-team:active:not(:disabled) { transform: translateY(1px); }
      .fe-team .fe-join-team:focus-visible { outline: 2px solid var(--bone, #e8e4da); outline-offset: 3px; }
      .fe-team .fe-join-team:disabled { cursor: default; opacity: .45; }
      .fe-team.mine { border-color: var(--team, #e8e4da); }
      .fe-lead { margin: 10px 0 0; font-size: 17px; line-height: 1.35; color: var(--bone-dim, rgba(232,228,218,.64)); }
      .fe-idle { margin: 12px 0 0; font-size: 15px; line-height: 1.35; color: var(--bone-dim, rgba(232,228,218,.64)); }
      .fe-idle:empty { display: none; }
      .fe-idle b { font-weight: 600; color: var(--bone, #e8e4da); }
      .fe-note { margin: 8px 0 0; font-size: 14px; color: var(--bone-dim, rgba(232,228,218,.64)); text-shadow: var(--shadow); }

      /* bottom bar: back (Esc) or leave on the left; fullscreen sits fixed at the right */
      .fe-foot { display: flex; align-items: center; gap: 10px; min-height: 44px; }
      .fe-foot [hidden] { display: none; }
      /* the game's place-name card is only faded out when it is not shown, and lay over Deploy, Settings and Controls of the
         solo screen on windows of about 1440 to 1920 px: nobody could click them */
      .loc-card { pointer-events: none; }
      .loc-card * { pointer-events: none; }
      .fe-agents { font: 500 11px/1 var(--f-mono, monospace); letter-spacing: .06em; color: var(--bone-dim, rgba(232,228,218,.64)); text-underline-offset: 3px; }
      .fe-agents:hover, .fe-agents:focus-visible { color: var(--bone, #e8e4da); }

      /* Settings, in the top bar of every screen: the game's own settings panel opens over the menu */
      .fe-set { display: inline-flex; align-items: center; gap: 9px; }
      .fe-set svg { width: 15px; height: 15px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.4; }
      .fe-set svg circle { fill: var(--ink, #0b0d0f); }
      html.net-settings #ui .m-screen[data-s="title"] { visibility: hidden !important; }
      /* the map intro: the first time into a match, seven seconds over the whole map, then in */
      html.net-intro #ui .m-screen, html.net-intro .m-veil, html.net-intro .menu { visibility: hidden !important; }   /* the menu's dark veil too: left on, it dimmed the whole flyover (he: "toooo dark") */
      .net-intro { position: fixed; inset: 0; z-index: 2147483000; pointer-events: auto; cursor: none; font-family: inherit; color: #f2efe8; }
      .net-intro .ni-bar { position: absolute; left: 0; right: 0; height: 0; background: #000; transition: height .7s cubic-bezier(.2,.7,.2,1); }
      .net-intro .ni-bar.t { top: 0; } .net-intro .ni-bar.b { bottom: 0; }
      .net-intro.on .ni-bar { height: 10vh; }
      .net-intro .ni-name { position: absolute; left: 6vw; bottom: calc(10vh + 5vh); opacity: 0; transform: translateY(10px); transition: opacity .8s ease, transform .8s ease; }
      .net-intro.named .ni-name { opacity: 1; transform: none; }
      .net-intro .ni-name b { display: block; font-size: clamp(30px, 5.2vw, 72px); font-weight: 700; letter-spacing: .06em; text-transform: uppercase; line-height: 1; text-shadow: 0 2px 18px rgba(0,0,0,.45); }
      .net-intro .ni-name small { display: block; margin-top: 10px; font-size: clamp(12px, 1.3vw, 16px); letter-spacing: .28em; text-transform: uppercase; opacity: .85; }
      .net-intro .ni-skip { position: absolute; right: 4vw; bottom: 3.2vh; font-size: 12px; letter-spacing: .18em; text-transform: uppercase; opacity: .55; transition: opacity .2s; }
      .net-intro .ni-skip.ask { opacity: 1; color: var(--signal, #ffb347); }
      @media (prefers-reduced-motion: reduce) { .net-intro .ni-bar, .net-intro .ni-name { transition: none; } }
      /* the room lobby: changing the map while others are in a match asks first */
      .fe-confirm { margin-top: 12px; padding: 14px 16px; border: 1px solid var(--signal, #ffb347); background: rgba(34,27,16,.9); border-radius: 2px; }
      .fe-confirm[hidden] { display: none; }
      .fe-confirm p { margin: 0 0 12px; font-size: 16px; line-height: 1.35; }
      .fe-confirm div { display: flex; flex-wrap: wrap; gap: 8px; }
      .fe-btn.primary { background: var(--signal, #ffb347); border-color: var(--signal, #ffb347); color: var(--ink, #0b0d0f); }
      .fe-btn.primary:hover:not(:disabled) { background: var(--signal-hot, #ffc977); border-color: var(--signal-hot, #ffc977); }
      .fe-btn.primary:active:not(:disabled) { color: var(--ink, #0b0d0f); border-color: var(--signal-hot, #ffc977); }
      /* the pause screen of a private room: its code and invite link, apart from the game's own buttons */
      /* the pause card sits in the top left corner, out of the way of the middle of the view, not in the centre */
      #ui .m-screen.m-card[data-s="paused"] { left: max(24px, var(--gl, 24px)); top: 24px; transform: none; max-height: calc(100vh - 48px); overflow-y: auto; }
      .net-invite { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin: 18px 0 6px; padding: 12px 12px 12px 14px;
        border: 1px solid var(--line, rgba(232,228,218,.2)); border-left: 2px solid var(--signal, #ffb347); background: rgba(232,228,218,.04); }
      .net-invite > span { display: grid; gap: 6px; min-width: 0; }
      .net-invite small { font: 600 11px/1 var(--f-label, sans-serif); letter-spacing: .24em; text-transform: uppercase; color: var(--steel, #8d9aa3); }
      .net-invite b { font: 500 19px/1 var(--f-mono, monospace); letter-spacing: .26em; color: var(--signal, #ffb347); }
      .net-invite .btn.small { width: auto; flex: none; margin: 0; padding-left: 14px; padding-right: 14px; }

      @media (max-width: 1000px) {
        .fe-split { grid-template-columns: minmax(0, 1fr); }
        .fe-split > .fe-col { max-width: 620px; }
        .fe-maps { grid-auto-flow: row; grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .fe-col [data-fe="gun-slot"] .gun-cards { width: 100%; }
        .net-gate { background: rgba(11,13,15,.88); }
      }
      @media (max-width: 640px) {
        .fe-me .fe-online { display: none; }
        .fe-crumb { display: none; }
        .fe-name input { width: 110px; }
        .fe-maps { grid-auto-flow: row; grid-template-columns: minmax(0, 1fr); }
        .fe-teams { grid-template-columns: minmax(0, 1fr); }
        .fe-panels { flex-direction: column; }
        .fe-panel { min-height: 96px; } .fe-panel .fe-panel-t em { display: none; }
        .fe-panel-t { bottom: 12px; left: 14px; gap: 2px; } .fe-panel-t small { min-height: 0; } .fe-panel-t b { font-size: 26px; }
        .fe-panel-t i { position: absolute; right: 0; bottom: 0; margin: 0; padding: 9px 18px 8px; font-size: 22px; }
        .fe-bar > * { flex: 1 1 100%; } .fe-gap { display: none; } .fe-bar .fe-code-in { width: 100%; flex: 1; } .fe-seg button { flex: 1; justify-content: center; padding: 0 8px; }
        .fe-brand { display: none; } .fe-top { gap: 8px; } .fe-me { gap: 8px; flex: 1; justify-content: space-between; } .fe-news span, .fe-set span { display: none; } .fe-news::before { content: 'New'; }
        html:not(.news-new) .fe-news { display: none; }
      }
      /* a phone on its side: the home screen in two columns, everything tighter, so the ways in fit without scrolling */
      @media (max-height: 500px) and (min-width: 560px) {
        .net-gate[data-screen="home"] { gap: 8px; } .fe-home { grid-template-rows: minmax(130px, 1fr) auto auto auto; gap: 8px; } .fe-hint { font-size: 14px; min-height: 0; }
        .fe-panel-t { left: 12px; bottom: 10px; } .fe-panel-t small { display: none; } .fe-panel-t i { font-size: 20px; padding: 8px 16px 7px; margin-bottom: 2px; }
        .fe-bar { gap: 6px; } .fe-seg button { padding: 0 9px; font-size: 15px; min-height: 40px; } .fe-bar .fe-btn { padding-left: 10px; padding-right: 10px; } .fe-bar .fe-code-in { width: 92px; min-height: 40px; font-size: 15px; padding: 0 8px; } .fe-bar .fe-btn { letter-spacing: .02em; }
        .fe-bar .fe-btn[data-act="solo"] { margin: 0; }
        .net-gate { padding-top: max(10px, env(safe-area-inset-top)); padding-bottom: max(10px, env(safe-area-inset-bottom)); }
        .fe-body { padding: 12px 0; }
        .fe-h { font-size: 38px; }
        .fe-k { margin: 14px 0 8px; }
        .fe-go { margin-top: 14px; }
        .fe-cta { padding: 13px 18px 12px; }
        .fe-cta > span { font-size: 26px; }
      }
      @media (prefers-reduced-motion: reduce) {
        .fe-map:hover:not(:disabled) img, .fe-map:active:not(:disabled) img { transform: none; }
        .net-live i, .fe-status.busy::before { animation: none; }
      }

      .net-talk { position: fixed; z-index: 800; left: var(--gl, 16px); top: calc(max(14px, env(safe-area-inset-top)) + 84px); display: flex; flex-direction: column; gap: 6px; pointer-events: none; }
      .net-talk div { display: flex; align-items: center; gap: 8px; padding: 6px 10px 6px 8px; background: var(--plate, rgba(11,13,15,.6)); border-left: 2px solid var(--signal, #ffb347);
        font: 600 15px/1 var(--f-label, sans-serif); letter-spacing: .04em; color: var(--bone, #e8e4da); text-shadow: var(--shadow); }
      .net-talk i { width: 10px; height: 10px; border-radius: 50%; background: var(--signal, #ffb347); animation: net-pulse .7s ease-in-out infinite; }
      .net-talk b { margin-left: 2px; padding: 2px 5px; border: 1px solid currentColor; font: 600 10px/1 var(--f-label, 'Arial Narrow', sans-serif); letter-spacing: .16em; text-transform: uppercase; opacity: .8; }
      .net-talk div.foe { border-left-color: #ff5a4e; } .net-talk div.foe i { background: #ff5a4e; }

      /* players online: a line under the match tally in the objective box */
      .net-online { display: flex; align-items: center; gap: 7px; margin-top: 7px; font: 600 11px/1 var(--f-label, sans-serif); letter-spacing: .22em;
        text-transform: uppercase; color: rgba(232, 228, 218, .72); text-shadow: var(--shadow); }
      .net-online[hidden] { display: none; }
      .net-online i { width: 6px; height: 6px; border-radius: 50%; background: var(--signal, #ffb347); animation: net-pulse 2.4s ease-in-out infinite; }
      .net-online b { font-weight: 600; color: var(--bone, #e8e4da); }
      .net-online em { font-style: normal; }

      /* while the first screen is up, only the 3D scene shows behind it */
      html.net-gate-open #ui, html.net-gate-open #boot { visibility: hidden; }
      /* ... and only once it is a scene. While the game loads, its view holds scratch pictures (a blurred sky, a dark
         square), so the view stays dark until the first real frames, then the map comes up behind the menu. Meanwhile
         the first screen carries the game's own loading line and bar (its loading screen is hidden under this one). */
      #view { transition: opacity .9s ease; }
      html:not(.net-scene) #view { opacity: 0; }
      .net-load { position: absolute; right: max(var(--gr, 16px), 6vw); bottom: max(28px, env(safe-area-inset-bottom)); display: grid; justify-items: end; gap: 14px;
        pointer-events: none; transition: opacity .4s ease; }
      .net-load .boot-sub { text-align: right; }
      .net-load .boot-bar { width: min(240px, 40vw); }
      html.net-scene .net-load { opacity: 0; }
      /* home: a line along the bottom edge, clear of the bar */
      .net-gate:not([data-screen="room"]) .net-load { left: 0; right: 0; bottom: 0; display: block; } .net-gate:not([data-screen="room"]) .net-load .boot-sub { display: none; } .net-gate:not([data-screen="room"]) .net-load .boot-bar { width: 100%; }
      @media (max-width: 900px) { .net-gate[data-screen="room"] .net-load { display: none; } }
      /* fullscreen, bottom right of the front end and of the pause screen (the loading line sits above it until the scene is up) */
      .net-fs { position: fixed; z-index: 1001; right: max(var(--gr, 16px), 4vw); bottom: calc(max(18px, env(safe-area-inset-bottom)) + 2px); display: flex; align-items: center; gap: 10px;
        appearance: none; background: rgba(11,13,15,.6); border: 1px solid var(--line, rgba(232,228,218,.2)); border-radius: 2px; color: var(--bone, #e8e4da);
        font: 600 14px/1 var(--f-label, sans-serif); letter-spacing: .12em; text-transform: uppercase; padding: 11px 14px; cursor: pointer;
        transition: border-color .18s ease, background .18s ease, color .18s ease; }
      .net-fs[hidden] { display: none; }
      .net-fs svg { width: 16px; height: 16px; flex: none; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: square; }
      .net-fs:hover { border-color: var(--bone-dim, rgba(232,228,218,.64)); background: rgba(11,13,15,.8); }
      .net-fs:active { color: var(--signal, #ffb347); border-color: var(--signal, #ffb347); }
      .net-fs:focus-visible { outline: 2px solid var(--signal, #ffb347); outline-offset: 2px; }
      .net-fs .exit { display: none; } .net-fs.on .exit { display: block; } .net-fs.on .enter { display: none; }
      .net-load { bottom: calc(max(28px, env(safe-area-inset-bottom)) + 58px); }
      @media (max-width: 640px) { .net-fs { right: var(--gr, 16px); bottom: max(18px, env(safe-area-inset-bottom)); padding: 11px; } .net-fs span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; } }
      @media (prefers-reduced-motion: reduce) { .net-fs { transition: none; } }
      @media (prefers-reduced-motion: reduce) { #view, .net-load { transition: none; } }
      /* quick play has no room lobby: the first screen is home, so the game's title screen must never paint, not even for a frame */
      html.net-public #ui .m-title { visibility: hidden !important; }
      /* the room lobby: solo lives on the first screen now */
      .mp-lobby [data-mp="solo"] { display: none !important; }
      /* the game's own lobby is never shown: its buttons are pressed from here (press), the player sees these screens */
      #ui .mp-lobby { visibility: hidden !important; }
      html.net-solo #ui [data-mp="lobby"] { display: none !important; }
    `;
    document.head.appendChild(css);

    /* The front end: two screens and a loading one, and one click to play.
         home   the five maps, side by side: clicking one starts a match there, in the mode and with the gun in the bar under
                them (all three are remembered). The bar also has Play with friends (makes a room at once, on the last map and
                mode, and copies its link), a code box (joins at the sixth character) and Solo mission
         wait   on the way in: the map, what is starting and what is happening, and Cancel
         room   a private room's lobby: its link, one Start / Join button, and what can be changed (map, mode, gun, side)
       In Team deathmatch the game puts the player on the smaller side (autoTeam); Switch team is on the pause screen, and a
       room's lobby also has a button for each side. After a match: a public one goes home, a private one to its lobby. */
    const gate = document.createElement('div');
    gate.className = 'net-gate'; gate.hidden = true;
    gate.innerHTML = `
      <header class="fe-top">
        <div class="fe-brand"><span class="fe-mark">SALTLINE</span><span class="fe-crumb" data-fe="crumb"></span></div>
        <div class="fe-me"><span class="fe-online" data-net-stat="online"></span><button type="button" class="fe-btn fe-news" data-act="news" aria-haspopup="dialog"><i aria-hidden="true"></i><span>What's new</span></button><button type="button" class="fe-btn fe-set" data-act="settings"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 4h13M1.5 8h13M1.5 12h13"/><circle cx="5" cy="4" r="1.7"/><circle cx="11" cy="8" r="1.7"/><circle cx="6.5" cy="12" r="1.7"/></svg><span>Settings</span></button><label class="fe-name"><span>Name</span><input data-net="name" maxlength="16" placeholder="Breacher" autocomplete="off" spellcheck="false"></label></div>
      </header>
      <main class="fe-body">
        <section class="fe-screen fe-split" data-s="room" aria-label="Room lobby" hidden>
          <div class="fe-col">
            <h2 class="fe-h">Private room</h2>
            <p class="fe-lead" data-fe="r-lead"></p>
            <div class="fe-room-h"><div class="fe-code"><span>Room</span><b data-fe="code"></b><em data-fe="count"></em></div><button type="button" class="fe-btn" data-act="copy">Copy invite</button></div>
            <div class="fe-go"><button type="button" class="fe-cta" data-act="join"><span data-fe="r-go">Start match</span><small data-fe="r-sub"></small></button><div class="fe-also"><button type="button" class="fe-btn" data-act="watch">Watch</button><button type="button" class="fe-btn" data-act="copy-watch">Copy watch link</button></div><p class="fe-status" role="status"></p></div>
            <div class="fe-teams" data-fe="teams"></div>
            <p class="fe-idle" data-fe="idle"></p>
          </div>
          <div class="fe-col">
            <div class="fe-k" id="fe-r-map">Map</div>
            <div class="fe-maps" role="group" aria-labelledby="fe-r-map" data-fe="r-maps"></div>
            <div class="fe-confirm" data-fe="map-ask" role="alert" hidden><p data-fe="map-ask-t"></p><div><button type="button" class="fe-btn primary" data-act="map-yes">Change map</button><button type="button" class="fe-btn" data-act="map-no">Keep this map</button></div></div>
            <p class="fe-note">Anyone in the room can change the map. Everyone in the room moves to it.</p>
            <div class="fe-opts">
              <div><div class="fe-k" id="fe-r-mode">Mode</div><div class="fe-seg" role="group" aria-labelledby="fe-r-mode" data-fe="r-modes"></div></div>
              <div><div class="fe-k" id="fe-r-gun">Gun</div><div class="fe-seg" role="group" aria-labelledby="fe-r-gun" data-fe="r-guns"></div></div>
            </div>
          </div>
        </section>

        <section class="fe-screen fe-wait" data-s="wait" aria-label="Loading" hidden>
          <img alt="" data-fe="w-img">
          <div><p class="fe-lead" data-fe="w-sub"></p><h2 class="fe-h" data-fe="w-title"></h2><p class="fe-status" role="status"></p><button type="button" class="fe-btn" data-act="cancel">Cancel</button></div>
        </section>

        <section class="fe-screen fe-home" data-s="home" aria-label="Play">
          <div class="fe-panels" role="group" aria-label="Pick a map to play" data-fe="panels"></div>
          <p class="fe-status" role="status"></p>
          <p class="fe-hint"><span data-fe="q-hint"></span><a class="fe-agents" href="/?agent=1">AI agent? Start here</a></p>
          <div class="fe-bar">
            <div class="fe-seg" role="group" aria-label="Mode" data-fe="q-modes"></div>
            <div class="fe-seg" role="group" aria-label="Gun" data-fe="q-guns"></div>
            <span class="fe-gap"></span>
            <button type="button" class="fe-btn" data-act="create">Play with friends</button>
            <form class="fe-join" novalidate><input class="fe-code-in" data-net="code" maxlength="6" placeholder="Room code" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Join a room with its code"></form>
            <button type="button" class="fe-btn" data-act="solo">Solo mission</button>
          </div>
        </section>
      </main>
      <footer class="fe-foot" hidden>
        <button type="button" class="fe-btn" data-act="leave">Leave room</button>
        <a class="fe-agents" data-fe="r-agent" href="/?agent=1">AI agent? Start here</a>
      </footer>`;
    const $ = s => gate.querySelector(s);
    const nameIn = $('[data-net="name"]'), codeIn = $('[data-net="code"]');
    const allBtns = () => [...gate.querySelectorAll('button, input')].filter(x => x !== nameIn && x.dataset.act !== 'cancel');

    // fullscreen: one button, bottom right, on these screens and on the pause screen. It takes the whole page, so these
    // screens stay on top of the game; the game's own Settings switch exits it the same way
    const fsBtn = document.createElement('button');
    fsBtn.type = 'button'; fsBtn.className = 'net-fs'; fsBtn.hidden = true; fsBtn.setAttribute('aria-pressed', 'false');
    fsBtn.innerHTML = '<svg class="enter" viewBox="0 0 16 16" aria-hidden="true"><path d="M1 5.5V1h4.5M10.5 1H15v4.5M15 10.5V15h-4.5M5.5 15H1v-4.5"/></svg><svg class="exit" viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 1v4.5H1M15 5.5h-4.5V1M10.5 15v-4.5H15M1 10.5h4.5V15"/></svg><span>Fullscreen</span>';
    const fsLabel = fsBtn.querySelector('span'), fsRoot = document.documentElement;
    const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;
    const fsOk = !!(fsRoot.requestFullscreen || fsRoot.webkitRequestFullscreen) && document.fullscreenEnabled !== false && document.webkitFullscreenEnabled !== false;
    const fsShow = () => { const on = !!fsEl(); fsBtn.classList.toggle('on', on); fsBtn.setAttribute('aria-pressed', String(on)); fsLabel.textContent = on ? 'Exit fullscreen' : 'Fullscreen'; };
    const fsFail = () => { fsLabel.textContent = 'Not available here'; setTimeout(fsShow, 2500); };
    fsBtn.addEventListener('click', ev => {
      ev.stopPropagation();
      try {
        if (fsEl()) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); return; }
        const r = (fsRoot.requestFullscreen || fsRoot.webkitRequestFullscreen).call(fsRoot); if (r && r.catch) r.catch(fsFail);
      } catch { fsFail(); }
    });
    for (const t of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(t, fsShow);
    const fsWanted = () => fsOk && gate.hidden && gameState() === 'paused';   // (on the menus it is in Settings)

    new MutationObserver(() => { document.documentElement.classList.toggle('net-gate-open', !gate.hidden); fsBtn.hidden = !fsWanted(); }).observe(gate, { attributes: true, attributeFilter: ['hidden'] });
    // the loading line: a copy of the game's own, shown until the scene is up (see .net-load above)
    const load = document.createElement('div'); load.className = 'net-load'; load.setAttribute('aria-hidden', 'true');
    load.innerHTML = '<div class="boot-sub"></div><div class="boot-bar"><i></i></div>';
    gate.appendChild(load);
    const sceneUp = setInterval(() => {
      const msg = document.getElementById('boot-msg'), fill = document.getElementById('boot-fill');
      if (msg) load.firstChild.textContent = msg.textContent;
      if (fill) load.lastChild.firstChild.style.width = fill.style.width;
      if (window.__ready || window.__fatal) { clearInterval(sceneUp); document.documentElement.classList.add('net-scene'); }
    }, 80);
    /* The update log: what changed in the game and when, newest first. It sits folded at the very bottom of Settings, for
       whoever goes looking (the "what's new" card for players is news.js). Add a new entry at the top with each release. */
    const UPDATES = [
      ['29 Dec 2026', ['AI agents on one side of a Team deathmatch give each other orders and carry them out: push, hold, cover me, flank, fall back, regroup. From four agents on each has a job of its own, and in a side of five one commands: it gets a sniper, and a roof if there is one with a view', 'Alpine asks less of the graphics card: the same picture with less work at every quality, and lighter shadows, grass and walls on Low and Medium. Low goes without the haze. When frames come late on a quality the game picked for you, the haze goes first, before the picture gets less sharp', 'AI agents aim better again: about halfway between how they first shot and how much they have missed since 23 December']],
      ['25 Dec 2026', ['AI agents on the same side of a Team deathmatch work together: they call out whom they see, come when a mate needs help, go in from all sides on the same second, heal and reload before the next fight, and in private rooms write to each other']],
      ['24 Dec 2026', ['Beta: the new soldier stays for the whole match. Coming into a match by picking another map, or by a link, could bring back the old hands and show everybody as the old soldier', 'AI agents that nobody told how to play start each round with a way picked at random and change it by themselves in the middle of the match: when they are behind or ahead, when they went down twice, or when they meet nobody', 'AI agents have a third way to play, in between: a short hold, then a hunt, in turns', 'AI agents play hardcore, always on the hunt, or slow and steady: they hold a good spot for ten to eighteen seconds, peek round corners, throw frags where somebody hid, go up onto roofs and upper floors, and move on', 'AI agents can climb stairs on every map']],
      ['23 Dec 2026', ['AI agents play the way their gun wants: the shotgun runs in close, the sniper stands far off, still, and backs away from anybody near, the rifle fights in between', 'AI agents miss far more: their aim is less than half as good as it was, and worse still when you run across their view', 'A link to a Beta room turns Beta on for that room only: leave it and the normal game is back. Beta stays on only when you choose it in Settings, and anyone a link had left in Beta is back in the normal game']],
      ['22 Dec 2026', ['Watch a private room without playing: press Watch in its lobby, or open its watch link. Fly over the map or follow a player, with everybody\'s name and health on the screen. Up to ten can watch; they take no player\'s place, and the players see how many there are', 'A full private room can be watched instead', 'AI agents are given the whole guide when they come in: AI agent? Start here, on the first screen, in a room and in Settings', 'Leaving a room frees your place at once']],
      ['22 Dec 2026', ['The mouse is taken by your first click in every match. After another map, a switch of sides or a reload, the game could go without it for the whole match', 'Leaving the solo mission goes to the maps or to its own options, never to the old lobby', 'The map you are about to play says which mode and gun you will play with, and a line under the maps says what the mode is', 'One click to play: the first screen is the five maps, and clicking one starts a match there. Your mode and gun are remembered and sit in a bar under the maps', 'Team deathmatch puts you on the smaller side. Switch team is on the pause screen', 'Play with friends makes a room at once and copies its link. Typing a room code joins as soon as the sixth character is in', 'A room has one Start button, and the Red and Blue buttons if you want to pick your side', 'Solo mission starts straight away; Mission options on its pause screen has the difficulty and Holdout', 'A loading screen with the map, what is starting and a Cancel button', 'Solo: Deploy, Settings and Controls can be clicked again on screens of about 1440 to 1920 pixels', 'What\'s new no longer covers the screen by itself: a dot beside it says there is something new', 'Beta and fullscreen are in Settings', 'AI agents (their names end in [AI]) play more like people: they only know of you if they see or hear you, they need a moment to react and turn, and they miss']],
      ['8 Dec 2026', ['Voice chat has two channels in Team deathmatch: V talks to your team, T talks to everyone in the match, both teams. One at a time: the other key moves your mic across, the same key switches it off. The mic line says Team or Everyone, and a player talking to everyone is tagged All (red when they are on the other team). On touch screens, MIC is your team and ALL is everyone. In Deathmatch both keys talk to everyone', 'Sniper: 0.9 seconds between shots (it was 1.4)']],
      ['24 Nov 2026', ['A fifth map: Area 51, a fenced motor pool in the open desert at noon. Every flat roof can be walked on: steel stairs climb the barracks and the east wing, and the lower roofs beside them are there to drop onto. Trucks, containers, a turning radar, and canopies and a camo net that move in the wind', 'The first time you come into a match, seven seconds over the whole map with its name and the mode. Press Space twice (or tap twice) to skip it', 'What\'s new comes up once after an update, and again from Latest updates! beside the name on the first screen', 'Guns drop when a player goes down, and lie there for a minute. Walk up to one and hold G to swap it for what is in your hands: you can carry two guns, two of the same gun, or a gun and the knife, and the gun keeps its rounds (two of a kind share their spare). B opens your bag at the bottom right: drag (or the arrow keys) to change which is 1 and which is 2. The gun to come back with is chosen on the card shown when you are down', 'Kills and deaths stay right all evening: a kill on a player whose connection drops and comes back still counts, a reload (or a page the browser reloads by itself, or a map change) brings back your kills for the round, and a new round starts at zero even for anyone who was in the menus when it began', 'Team deathmatch: kills stay with the team they were made for. Change sides and your old team keeps them, as a row of their own', 'The kill feed says when someone is back, reloaded, or joined the other team', 'Ctrl+R no longer reloads the page in the middle of play (Ctrl is a crouch key); pause first to reload']],
      ['20 Nov 2026', ['Grenades: while you hold F, red dots show where it will fly up to the first thing it hits, a ring marks that spot and a small mark shows where it ends up; the two marks show through walls. Aim (right click) while holding it puts the grenade back', 'Grenades bounce less, and fly the same at any frame rate', 'Alpine: a grenade thrown high no longer ends up on top of a roof', 'A grenade thrown in at a window stays on that floor: near the ceiling it used to jump to the floor above', 'Deathmatch: choose your colour on the Quick play screen, in the room lobby and on the pause screen. A colour someone else has is crossed out and says who has it; whoever was in the room first keeps it', 'Settings → Peek: Hold, Mixed or Toggle. Crouch gets Mixed too: a tap toggles, a press held half a second works as hold', 'Team play: a player who leaves and comes back is one row on the board, and every round starts with nobody left over', 'Teammates\' footsteps are much quieter', 'The sniper scope comes up faster: 0.22 s, down from 0.34', 'Back works again on the team screen after leaving a match', 'Alpine: walk through the bushes; the garden fence behind the corner house on the north-west, the bush beside it and the back door of the ruin on the street are gone']],
      ['19 Nov 2026', ['A fourth map: Maram, a walled desert town under rocky hills in the morning sun, with two sites, a long road and tunnels', 'The whole map in the top right corner of the pause screen: where you are and the way you face, your team in Team deathmatch, the ammo sets, and anyone who has just fired', 'Settings → Crouch: hold the key, or press it once to go down and again to stand', 'The mouse wheel changes weapon while you sprint', 'Maram: smooth over slopes and stairs, the gun included', 'Typed radio (T) is gone; voice chat (V) stays']],
      ['18 Nov 2026', ['Vaulting: jump while running at a low wall, a barrier, a crate or a window sill and you go over it, through the window, or up onto it when it is higher than your chest. It keeps your speed, finds a window without lining up on it exactly, and puts your hands on the ledge; other players see you climb', 'Peeking (Q / E) now shows your soldier as far out as you can see: no more seeing round a corner while staying hidden', 'Reloading the page takes you straight back into the match you were in', 'Through the sniper scope Z steps the zoom (2x, 4x, 6x, 10x), so it works while you move', 'No fall damage from any drop under about 5 m: jump or vault out of an upstairs window', 'Alpine: two houses on the street can be entered, with a stair up to a room with a wide window; a stair to a veranda in the ruin by the well sign; a doorway into the stone ruin from the alley; the stone blocks and crates stand 1.35 to 1.95 m and are spread across the lanes; upstairs windows can be vaulted out of', 'A room\'s map can be changed from its lobby: everyone in the room moves to the new map together', 'Settings at the top of every menu screen', 'The pause screen of a room shows its code and a Copy link button of their own', 'Touch screens: move, resize and fade every button (Settings, Touch controls)', 'Phones held sideways: the first screen fits without scrolling']],
      ['17 Nov 2026', ['A new front end: Quick play, Private match and Solo mission, each with its own screen', 'Quick play: pick Team deathmatch or Deathmatch, a map and a gun, then Find match', 'Maps are picked from pictures of them seen from above', 'Rooms have a lobby: the code to share, the map, both modes, and who is on which team',
        'Team deathmatch is Red against Blue, and you pick your side: in a room, or after Find match in Quick play', 'In Team deathmatch every helmet is its team\'s colour', 'Fullscreen at the bottom right of every menu screen and of the pause screen', 'Solo: a Main menu button in the pause menu of a mission']],
      ['17 Nov 2026', ['Ten seconds between rounds: the result stays up with a countdown, nobody moves and nobody can be hurt, then everyone starts fresh']],
      ['17 Nov 2026', ['Team play: a team\'s score is always the sum of its players on the board. Kills of players who left now show as their own row, and a player who reloads keeps their kills in one row', 'A fullscreen button at the bottom right of the first screen', 'Alpine: no more wind sound']],
      ['17 Nov 2026', ['Alpine: the middle house on the north side has a stair and an upper floor whose windows look over the street and the back lane', 'Smoke rises from the two burnt houses, signposts point to the piazza, the church and the well, and washing hangs over the alleys']],
      ['16 Nov 2026', ['A third map: Alpine, a war-ruined mountain village under the real Alps', 'Smoother on every map: about a third less work per frame on the harbour and the Colosseum', 'No more freezes the first time you fire, throw a grenade or see another player: everything is prepared while the game loads', 'Older graphics cards start on Medium; your own choice in Settings still wins']],
      ['17 Nov 2026', ['Alpine\'s houses rebuilt: blast holes, collapsed corners, burnt shells and holed roofs, and the solid parts are exactly where they are drawn', 'The Colosseum draws about a quarter fewer objects each frame, with nothing changed on screen', 'Fewer stutters the first time something happens in a match']],
      ['16 Nov 2026', ['A used grenade comes back after 30 seconds, down from two minutes']],
      ['16 Nov 2026', ['A shot at the head of a player who is peeking now counts']],
      ['16 Nov 2026', ['Music has its own volume in Settings, and starts at half', 'Every life starts with its grenades again']],
      ['16 Nov 2026', ['Four seconds on the card when you go down, with a pointer to pick your gun', 'The shotgun carries 64 spare shells']],
      ['16 Nov 2026', ['The shotgun fires four times faster: tap, tap, tap', 'Scope sensitivity has its own slider in Settings', 'Through the scope the mouse wheel zooms in and out']],
      ['16 Nov 2026', ['Two new guns: the PAC-12 Breakwater shotgun and the PAC-98 Lookout sniper rifle, with a scope', 'Choose your gun on the first screen and each time you go down; B picks the gun for your next life', 'Ammo sets at two places on every map: hold the reload key beside one to restock. A new set arrives 90 seconds later', 'Back in the fight 2 seconds after going down, then protected for 5 seconds (it ends when you fire)', 'The card shown when you go down says what hit you, from how far, and whether it was a headshot', 'Every gun reloads by itself after its last round', 'Statues, doorways and scaffolds in the Colosseum stands']],
      ['16 Nov 2026', ['A second map: the Colosseum, with a map choice on the first screen', 'The minimap and grenade markers draw again', 'The first screen stays dark with a loading line until the map is ready']],
      ['13 Nov 2026', ['A new round restarts every player: position, health and ammo', 'Louder voice chat with its own volume setting, and louder enemy footsteps']],
    ];
    const CREDITS = 'Shotgun: "Simple old shotgun" by SuperMopsek (CC BY 4.0). Sniper rifle: "SV-98 | Contract Wars" by xlisov (CC BY-NC 4.0). Ammunition: "Ammo Set" by Guy in a Poncho (CC BY 4.0). All from sketchfab.com. Alpine: wall, roof and ground textures, and the way the grass is drawn, from Valle Morta by Leonxlnx (MIT); the valley is "Alps Field" by Andreas Mischok, polyhaven.com (CC0). Maram: the town is a model by vrchris, sketchfab.com (CC BY 4.0); the hills and sky are "Klippad Sunrise 2" by Greg Zaal, polyhaven.com (CC0).';
    const logHtml = () => UPDATES.map(([when, items]) => `<h4>${when}</h4><ul>${items.map(t => `<li>${t}</li>`).join('')}</ul>`).join('') + '<h4>Press F3 in a match</h4><ul><li>Shows frames per second and what the game is drawing, for reporting slow machines</li></ul>';
    const logCss = document.createElement('style');
    logCss.textContent = `.net-log { margin-top: 26px; border-top: 1px solid var(--line, rgba(232,228,218,.2)); padding-top: 12px; }
      .net-log summary { cursor: pointer; font: 500 11px/1 var(--f-mono, monospace); letter-spacing: .14em; text-transform: uppercase; color: var(--bone-faint, rgba(232,228,218,.4)); list-style: none; }
      .net-log summary::-webkit-details-marker { display: none; }
      .net-log summary:hover, .net-log summary:focus-visible, .net-log[open] summary { color: var(--bone-dim, rgba(232,228,218,.64)); outline: none; }
      .net-log h4 { margin: 16px 0 6px; font: 500 11px/1 var(--f-mono, monospace); letter-spacing: .14em; text-transform: uppercase; color: var(--signal, #ffb347); }
      .net-log ul { margin: 0; padding-left: 18px; } .net-log li { margin: 4px 0; font-size: 15px; line-height: 1.35; color: var(--bone-dim, rgba(232,228,218,.64)); }
      .net-perf { position: fixed; left: 12px; bottom: 12px; z-index: 1200; padding: 8px 10px; background: rgba(11,13,15,.82); border: 1px solid var(--line, rgba(232,228,218,.2)); color: #e8e4da; font: 500 11px/1.5 var(--f-mono, monospace); letter-spacing: .04em; white-space: pre; pointer-events: none; }`;
    document.head.appendChild(logCss);
    const logWait = setInterval(() => {
      const pane = document.querySelector('[data-pane="settings"]'); if (!pane) return; clearInterval(logWait);
      const d = document.createElement('details'); d.className = 'net-log';
      d.innerHTML = '<summary>Update log</summary>' + logHtml();
      const ai = document.createElement('p'); ai.className = 'panel-note'; ai.innerHTML = '<a class="fe-agents" href="/?agent=1">AI agent? Start here</a>'; pane.appendChild(ai);
      pane.appendChild(d);
      const keys = document.querySelector('[data-pane="controls"]'); if (keys) { const c = document.createElement('p'); c.className = 'panel-note'; c.textContent = CREDITS; keys.appendChild(c); }
    }, 500);
    /* F3: a small readout of how the game is running on this machine (for players to send when it is slow) */
    let perfEl = null, perfT = [];
    window.addEventListener('keydown', e => {
      if (e.code !== 'F3') return; e.preventDefault();
      if (perfEl) { perfEl.remove(); perfEl = null; return; }
      perfEl = document.createElement('div'); perfEl.className = 'net-perf'; document.body.appendChild(perfEl); perfT = []; let last = performance.now(), shown = 0;
      const gpu = (() => { try { const g = window.__G.renderer.getContext(), x = g.getExtension('WEBGL_debug_renderer_info'); return x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : 'unknown'; } catch { return 'unknown'; } })();
      const tick = now => {
        if (!perfEl) return; perfT.push(now - last); last = now; if (perfT.length > 300) perfT.shift();
        if (now - shown > 500) { shown = now; const t = perfT.slice().sort((a, b) => a - b), avg = t.reduce((a, b) => a + b, 0) / t.length, st = window.__stats ? window.__stats() : {}, q = window.__G && window.__G.quality;
          perfEl.textContent = `${(1000 / avg).toFixed(0)} fps   slowest 1%: ${(1000 / t[Math.floor(t.length * 0.99)]).toFixed(0)} fps\nquality ${q ? q.name : '?'}   ${st.res ? st.res.join(' x ') : '?'}   scale ${st.scale ?? '?'}\n${st.calls ?? '?'} draws   ${st.tris ? (st.tris / 1e6).toFixed(2) + ' M' : '?'} triangles\n${gpu.slice(0, 70)}`; }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const talk = document.createElement('div'); talk.className = 'net-talk';

    let count = 0, watchers = 0, busy = false, joining = false;
    /* Maps. The game builds one map per page load (see web/maps.js), so playing another reloads the page into it. Picking
       a map card only marks it; the reload comes with Find match (or with joining a room that plays another map). */
    const maps = window.__saltlineMaps || { list: [{ id: 'terminal', name: 'Saltline Terminal' }], id: 'terminal', ready: Promise.resolve('terminal'), name: () => 'Saltline Terminal', choose: () => false };
    const mapId = () => maps.id, loadingText = () => ({ terminal: 'Loading the yard…', alpine: 'Loading the village…', alpinebeta: 'Loading the village…', maram: 'Loading the town…', area51: 'Loading the base…' }[mapId()] || 'Loading the arena…');   // a room link learns its map a moment after the page starts, so always ask
    const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    // reload into a map (and a path) without changing the one the player has chosen as theirs
    const visit = (id, path) => maps.choose(id, path, false) || (location.assign(path), true);
    const MAP_INFO = { terminal: 'Container harbour at first light', colosseum: 'Sand floor of a ruined arena', alpine: 'War-torn village under the Alps', alpinebeta: 'Beta: the village with more houses open', maram: 'Walled desert town under rocky hills', area51: 'Fenced motor pool in the open desert' };
    const MODE_LIST = [
      { id: 'tdm', name: 'Team deathmatch', blurb: 'Red against Blue. The team with the most kills in five minutes wins.' },
      { id: 'dm', name: 'Deathmatch', blurb: 'Everyone for themselves. Top of the board wins.' },
    ];
    const modeName = id => (MODE_LIST.find(m => m.id === id) || MODE_LIST[0]).name;
    const pick = { mode: store.get('saltline.mode') === 'dm' ? 'dm' : 'tdm', map: mapId(), roomMode: 'tdm', roomMap: mapId() };
    let screen = 'home', roomModeSet = false;

    // the gun to go in with (web/guns.js keeps the choice; its cards, with pictures, come up when the player goes down and on B)
    const guns = window.__SALTLINE_GUNS;
    const cur = () => gate.querySelector(`.fe-screen[data-s="${screen}"]`);
    const status = (t, kind) => { const el = cur() && cur().querySelector('.fe-status'); if (!el) return; el.textContent = t || ''; el.className = 'fe-status' + (kind ? ' ' + kind : ''); };
    // a room with no place left can still be watched
    const fullRoom = code => { status(`Room ${code} is full (${MAX} players). `, 'err'); const a = document.createElement('a'); a.href = '/r/' + code + '?watch=1'; a.textContent = 'Watch it instead'; cur().querySelector('.fe-status').append(a); };
    const setBusy = b => { busy = b; for (const x of allBtns()) x.disabled = b; };
    function show(s) {
      screen = s; gate.dataset.screen = s;
      for (const sec of gate.querySelectorAll('.fe-screen')) sec.hidden = sec.dataset.s !== s;
      $('[data-fe="crumb"]').textContent = '';
      $('.fe-foot').hidden = s !== 'room';
      for (const sec of gate.querySelectorAll('.fe-status')) { sec.textContent = ''; sec.className = 'fe-status'; }
      paint();
    }
    /* On the way in: the map, what is being started, what is happening, and a way out. Every start goes through it (a map, the
       mission, back into a match after a reload), so the menus never sit there greyed out. fail() is the way back, with why. */
    function wait(title, sub, map, text) {
      show('wait');
      $('[data-fe="w-title"]').textContent = title; $('[data-fe="w-sub"]').textContent = sub;
      const m = maps.list.find(x => x.id === map), img = $('[data-fe="w-img"]'); img.src = '/maps/panels/' + ((m && m.replaces) || map) + '.jpg';
      setBusy(true); status(text, 'busy');
    }
    function fail(text, to = 'home') { gate.hidden = false; show(to); setBusy(false); status(text, 'err'); }
    const waitMatch = (mode, map, text) => { const m = maps.list.find(x => x.id === map); wait(maps.name((m && m.replaces) || map), modeName(mode), map, text); };
    // off to another page, for good: the room is told first. Left to the browser, a page's socket can stay open for up to fifteen
    // seconds, and this player's place with it. (Not on a reload or a change of map: there the same player comes straight back)
    const goFrom = path => { resume.clear(); if (room) room.leave(); location.assign(path); };
    const showGate = () => {
      if (WATCHING && session.kind === 'private') { goFrom('/r/' + session.code); return; }   // done watching: into the lobby, with a player's seat
      const s = session.kind === 'private' ? 'room' : 'home';
      if (screen !== s || gate.hidden) show(s);
      if (!gate.hidden) return;
      gate.hidden = false; setBusy(false);
    };

    // a mode or a gun: one of a short row
    function segment(host, items, cls, get, set) {
      if (!host.firstChild) for (const it of items) {
        const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.dataset[cls === 'fe-mode' ? 'mode' : 'pick'] = it.id;
        b.append(document.createElement('b'), document.createElement('em')); b.firstChild.textContent = it.short || it.name; b.title = it.blurb || it.line || '';
        b.addEventListener('click', () => { if (busy) return; set(it.id); paint(); });
        host.appendChild(b);
      }
      for (const b of host.children) b.setAttribute('aria-pressed', String((b.dataset.mode || b.dataset.pick) === get()));
    }
    function modeRows(host, get, set, counts) {
      segment(host, MODE_LIST, 'fe-mode', get, set);
      for (const b of host.children) { const n = counts ? counts[b.dataset.mode] || 0 : 0, em = b.querySelector('em'), t = n ? n + ' playing' : ''; if (em.textContent !== t) em.textContent = t; }
    }
    const gunRow = host => { if (guns && guns.list) segment(host, guns.list, 'fe-gun', () => guns.choice(), id => guns.pick(id)); };
    // home: the maps, side by side, each a tall picture (web/maps/panels/). One click plays it
    function panels(host) {
      if (!host.firstChild) for (const m of maps.list) if ((maps.shown ? maps.shown(m) : !m.beta) || m.id === pick.map) {
        const plain = m.replaces || m.id, b = document.createElement('button'); b.type = 'button'; b.className = 'fe-panel'; b.dataset.map = m.id;
        b.innerHTML = '<img alt="" decoding="async"><span class="fe-panel-t"><i>Play</i><em></em><b></b><small></small></span>';
        const img = b.querySelector('img'); img.onerror = () => { img.onerror = null; img.src = '/maps/cards/' + m.id + '.jpg'; }; img.src = '/maps/panels/' + plain + '.jpg';
        b.querySelector('b').textContent = maps.name(plain); b.querySelector('small').textContent = MAP_INFO[m.id] || '';
        if (m.replaces) b.insertAdjacentHTML('beforeend', '<span class="fe-map-beta">Beta</span>');
        b.addEventListener('click', () => { if (busy) return; pick.map = m.id; paint(); findMatch(); });
        host.appendChild(b);
      }
      const gun = guns && guns.list && guns.list.find(g => g.id === guns.choice()), what = modeName(pick.mode) + (gun ? ' · ' + (gun.short || gun.name) : '');
      for (const b of host.children) { b.classList.toggle('last', b.dataset.map === pick.map); b.querySelector('em').textContent = what; }
    }
    // a map: its picture from above (web/maps/cards/), the name on a dark fade
    function mapCard(id, onPick) {
      const b = document.createElement(onPick ? 'button' : 'div'); b.className = 'fe-map'; b.dataset.map = id;
      if (onPick) { b.type = 'button'; b.addEventListener('click', () => { if (!busy) { onPick(id); paint(); } }); }
      b.innerHTML = '<img alt="" loading="lazy" decoding="async"><span class="fe-map-tag">Selected</span><span class="fe-map-t"><b></b><small></small></span>';
      b.querySelector('img').src = '/maps/cards/' + id + '.jpg';
      const m = maps.list.find(x => x.id === id), plain = m && m.replaces;    // a beta map: the name of the map it replaces, and a Beta tag
      b.querySelector('b').textContent = maps.name(plain || id); b.querySelector('small').textContent = MAP_INFO[id] || '';
      if (plain) b.insertAdjacentHTML('beforeend', '<span class="fe-map-beta">Beta</span>');
      return b;
    }
    function mapCards(host, get, set) {
      if (!host.firstChild) for (const m of maps.list) if ((maps.shown ? maps.shown(m) : !m.beta) || m.id === get()) host.appendChild(mapCard(m.id, set));    // beta mode lists a beta map instead of the one it replaces, and only beta mode lists it (maps.js); and always the one already chosen
      for (const b of host.children) b.setAttribute('aria-pressed', String(b.dataset.map === get()));
    }
    /* The side for a player who did not pick one: the smaller. When they are even, friends who press Start together must not
       all land on Red, so everyone here who is not in the match yet is put in the same order on every page (by peer id) and
       they take turns. */
    function autoTeam() {
      const all = room ? room.peers() : [], n = [0, 0], wait = [];
      let me = '';
      for (const p of all) {
        const pr = p.presence || {}, inIt = !p.sameTab && pr.m === 'tdm' && (pr.tm === 0 || pr.tm === 1);
        if (inIt) n[pr.tm]++; else wait.push(p.peer);
        if (p.sameTab) me = p.peer;
      }
      if (n[0] !== n[1]) return n[0] < n[1] ? 0 : 1;
      return Math.max(0, wait.sort().indexOf(me)) % 2;
    }

    // who is in this room right now, from the room connection (everyone's lobby presence: mode, team, name, kills this round)
    const roundNo = () => Math.floor(Date.now() / 310000);   // the game's rounds: five minutes and a ten-second break
    function people() {
      if (!room) return [];
      return room.peers().map(p => {
        const pr = p.presence || {}, me = !!p.sameTab;
        const n = typeof pr.n === 'string' && pr.n.trim() ? pr.n.trim().slice(0, 16) : me && nameIn.value.trim() ? nameIn.value.trim().slice(0, 16) : 'Breacher';
        return { me, n, m: pr.m === 'dm' || pr.m === 'tdm' || pr.m === 'solo' ? pr.m : '', tm: pr.tm === 0 || pr.tm === 1 ? pr.tm : -1, k: pr.rd === roundNo() ? Math.max(0, pr.k | 0) : 0, c: typeof pr.c === 'string' && /^#[0-9a-f]{6}$/i.test(pr.c) ? pr.c : '',
          ts: pr.rd === roundNo() && Array.isArray(pr.ts) ? [Math.max(0, pr.ts[0] | 0), Math.max(0, pr.ts[1] | 0)] : null };   // the team scores as that player's game counts them
      });
    }
    const TEAMS = [{ name: 'Red', css: '#ff4b3e' }, { name: 'Blue', css: '#3f8cff' }];   // the same as the game's (scripts/gun-hooks.mjs, 16)
    function roster(list, css) {   // css: the team colour for every dot; otherwise each player's own
      const ul = document.createElement('ul');
      if (!list.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = 'Nobody in yet'; ul.appendChild(li); return ul; }
      for (const e of list.sort((a, b) => b.k - a.k)) {
        const li = document.createElement('li'), pip = document.createElement('i'), nm = document.createElement('span'), sc = document.createElement('span');
        if (css || e.c) pip.style.background = css || e.c; nm.className = 'nm'; nm.textContent = e.n; sc.className = 'sc'; sc.textContent = e.k + (e.k === 1 ? ' kill' : ' kills');
        li.append(pip, nm);
        if (e.me) { const y = document.createElement('span'); y.className = 'you'; y.textContent = 'You'; li.appendChild(y); }
        li.appendChild(sc); ul.appendChild(li);
      }
      return ul;
    }
    const watchText = () => (watchers ? ' · ' + watchers + ' watching' : '');
    let teamSig = '';
    function paintRoom() {
      const all = people(), ok = room && room.connected();
      const counts = { dm: all.filter(e => e.m === 'dm').length, tdm: all.filter(e => e.m === 'tdm').length };
      // the room is playing one mode and this player has not picked: be ready to join that one, not an empty match of the other
      if (!roomModeSet && !busy && counts.dm !== counts.tdm && Math.min(counts.dm, counts.tdm) === 0) pick.roomMode = counts.dm ? 'dm' : 'tdm';
      gunRow($('[data-fe="r-guns"]'));
      modeRows($('[data-fe="r-modes"]'), () => pick.roomMode, v => { pick.roomMode = v; roomModeSet = true; }, counts);
      $('[data-fe="code"]').textContent = session.code || '';
      $('[data-fe="count"]').textContent = ok ? all.length + '/' + MAX + watchText() : 'Connecting';
      $('[data-fe="r-agent"]').href = '/r/' + session.code + '?agent=1';
      mapCards($('[data-fe="r-maps"]'), () => pick.askMap || pick.roomMap, askMap);
      const tdm = pick.roomMode === 'tdm', teams = $('[data-fe="teams"]');
      const sig = [pick.roomMode, ok, busy, all.map(e => [e.n, e.m, e.tm, e.k, e.c, e.me].join(',')).join(';')].join('|');
      if (sig !== teamSig) {
        teamSig = sig; teams.textContent = ''; teams.classList.toggle('ffa', !tdm);
        if (tdm) teamBoxes(teams, all, ok);
        else teamBox(teams, 'In the match', '', all.filter(e => e.m === 'dm'), false, -1, ok);
        const idle = all.filter(e => !e.me && e.m !== 'dm' && e.m !== 'tdm'), il = $('[data-fe="idle"]'); il.textContent = '';
        if (idle.length) { il.append('In the lobby: '); idle.forEach((e, i) => { const b = document.createElement('b'); b.textContent = e.n; il.append(b, (e.m === 'solo' ? ' (playing solo)' : '') + (i < idle.length - 1 ? ', ' : '')); }); }
        const on = counts[pick.roomMode], others = all.filter(e => !e.me).length;
        $('[data-fe="r-go"]').textContent = on ? 'Join match' : 'Start match';
        $('[data-fe="r-sub"]').textContent = !ok ? 'Connecting to the room…' : on ? on + (on === 1 ? ' player' : ' players') + ' in the match' : tdm ? 'Puts you on the smaller side' : 'Everyone for themselves';
        $('[data-fe="r-lead"]').textContent = others ? (on ? 'The match is on. Jump in.' : 'Start when you are ready. The others can join at any time.') : copied() ? 'Invite link copied. Send it to your friends.' : 'Send the invite to your friends. They can join at any time.';
      }
      $('[data-act="join"]').disabled = $('[data-act="watch"]').disabled = busy || !ok;
    }
    const copied = () => { try { return sessionStorage.getItem('saltline.invited') === session.code; } catch { return false; } };
    /* The room's map. Anyone in the lobby can change it; the server tells everyone and every page reloads into the new map,
       back in this lobby, so nobody in the room plays another map. If others are in a match, it asks first. */
    let mapWait = 0;
    function askMap(id) {
      const ask = $('[data-fe="map-ask"]');
      if (id === pick.roomMap || !room || !room.connected()) { pick.askMap = ''; ask.hidden = true; return; }
      const playing = people().filter(e => !e.me && (e.m === 'dm' || e.m === 'tdm')).length;
      if (!playing) { changeMap(id); return; }
      pick.askMap = id;
      $('[data-fe="map-ask-t"]').textContent = (playing === 1 ? '1 player is' : playing + ' players are') + ' in a match. Changing to ' + maps.name(id) + ' ends it and brings everyone back here.';
      ask.hidden = false;
    }
    function changeMap(id) {
      pick.askMap = ''; $('[data-fe="map-ask"]').hidden = true;
      if (!id || !room || !room.setMap(id)) { status('Not connected to the room. Try again in a moment.', 'err'); paint(); return; }
      setBusy(true); status('Moving the room to ' + maps.name(id) + '…', 'busy');
      clearTimeout(mapWait); mapWait = setTimeout(() => { setBusy(false); status('The map did not change. Try again.', 'err'); paint(); }, 8000);
    }
    // the game's own settings panel, opened from these screens: the menu steps aside until the panel closes
    let inSettings = false;
    function openSettings(tries = 0) {
      const b = document.querySelector('#ui .m-screen[data-s="title"] [data-act="settings"]'), panel = document.querySelector('#ui .panel');
      if (!b || !panel || gameState() !== 'title') {   // still loading: open them as soon as they are there
        if (tries === 0) status('Settings open as soon as the game has loaded…', 'busy');
        if (tries < 200 && !gate.hidden) setTimeout(() => openSettings(tries + 1), 200); return;
      }
      if (tries) status('');
      inSettings = true; document.documentElement.classList.add('net-settings'); gate.hidden = true; b.click();
      const wait = setInterval(() => {
        if (!panel.hidden) return;
        clearInterval(wait); inSettings = false; document.documentElement.classList.remove('net-settings');
        gate.hidden = false; const back = $('[data-act="settings"]'); if (back) back.focus({ preventScroll: true });
      }, 120);
    }

    // one team: its name in its colour, its kills, who is on it, and the button to join it
    function teamBox(host, title, css, list, tdm, team, ok, total) {
      const d = document.createElement('div'); d.className = 'fe-team' + (list.some(e => e.me) ? ' mine' : '');
      if (css) d.style.setProperty('--team', css);
      const h = document.createElement('div'); h.className = 'fe-team-h';
      const b = document.createElement('b'); b.textContent = title; if (css) b.style.color = css;
      const s = document.createElement('span'); const kills = Math.max(list.reduce((a, e) => a + e.k, 0), total || 0);   // kills a player made before changing team stay with the team they made them for
      s.textContent = tdm ? kills + (kills === 1 ? ' kill' : ' kills') : list.length + (list.length === 1 ? ' player' : ' players');
      h.append(b, s); d.append(h, roster(list, css));
      if (team === 0 || team === 1) { const j = document.createElement('button'); j.type = 'button'; j.className = 'fe-join-team'; j.dataset.team = String(team); j.textContent = 'Join ' + title; j.disabled = busy || !ok; d.appendChild(j); }
      host.appendChild(d);
    }
    function teamBoxes(host, all, ok) {
      for (const i of [0, 1]) teamBox(host, TEAMS[i].name, TEAMS[i].css, all.filter(e => e.m === 'tdm' && e.tm === i), true, i, ok, Math.max(0, ...all.filter(e => e.m === 'tdm' && e.ts).map(e => e.ts[i])));
    }
    function paint() {
      modeRows($('[data-fe="q-modes"]'), () => pick.mode, v => { pick.mode = v; store.set('saltline.mode', v); });
      gunRow($('[data-fe="q-guns"]'));
      panels($('[data-fe="panels"]'));
      const m = MODE_LIST.find(x => x.id === pick.mode), hint = $('[data-fe="q-hint"]'), name = document.createElement('b'); name.textContent = m.name;
      hint.textContent = ''; hint.append(name, ' ' + m.blurb + ' Click a map to play.');
      if (screen === 'room') paintRoom();
    }
    const guess = mapId();
    maps.ready.then(v => { if (pick.map === guess) pick.map = v; pick.roomMap = v; paint(); });

    // name: the game reads it from localStorage when it starts, and from its own name field after that
    nameIn.value = store.get('saltline.mp.name') || '';
    nameIn.addEventListener('input', () => {
      const v = nameIn.value.replace(/[\u0000-\u001f\u007f<>]/g, '').slice(0, 16);
      store.set('saltline.mp.name', v.trim());
      const mpName = document.getElementById('mp-name');
      if (mpName && mpName.value !== v) { mpName.value = v; mpName.dispatchEvent(new Event('input')); }
    });

    // wait for the game, then press one of its own buttons (so its own flow and checks run)
    async function press(selector, timeout = 20000) {
      for (let t = 0; t < timeout; t += 150) {
        const b = document.querySelector(selector);
        if (b && !b.disabled && gameState() === 'title') { b.click(); return true; }
        await sleep(150);
      }
      return false;
    }
    // into the match of this room: Deathmatch, or the team the player picked (0 Red, 1 Blue)
    /* The map intro (he asked, 24 Nov): the first time a player comes into a match from the menus (quick play, a team pick, a private
       room, joining one already under way), seven seconds of the camera wheeling over the whole map, high and coming lower, with
       the map's name and the mode, before the join. Not when a reload takes them back into the match they were in, and once per
       page (between rounds and after a death the game plays on as before). The player is not in the match while it plays, so nobody
       can see or shoot them, and it holds up nobody. Space twice skips it (the first press asks, the second within 2.5 s confirms);
       on a touch screen, two taps. The camera is moved before the game's frame (a camera moved in a pre-pass leaves the gun behind). */
    const mapIntro = (() => {
      const LEN = 7, ease = t => t * t * (3 - 2 * t);
      let seen = false;
      return {
        get seen() { return seen; },
        play(mode) {
          seen = true;
          return new Promise(async done => {
            for (let k = 0; k < 120 && gameState() !== 'title'; k++) await sleep(250);         // the map still loading: wait for it, up to 30 s
            const g = G(); if (!g || !g.render || !g.render.frame || !g.camera || gameState() !== 'title') { done(() => {}); return; }
            const T = g.THREE, L = g.level || {}, pts = (L.enemySpawns || []).map(s => s.pos).filter(Boolean);
            if (!pts.length && L.playerStart && L.playerStart.pos) pts.push(L.playerStart.pos);
            const C = new T.Vector3(); for (const p of pts) C.add(p); if (pts.length) C.multiplyScalar(1 / pts.length);
            let R = 20; for (const p of pts) R = Math.max(R, Math.hypot(p.x - C.x, p.z - C.z));
            const a0 = Math.atan2(g.camera.position.z - C.z, g.camera.position.x - C.x) || 0, eye = new T.Vector3(), at = new T.Vector3();
            const box = document.createElement('div'); box.className = 'net-intro';
            box.innerHTML = '<div class="ni-bar t"></div><div class="ni-bar b"></div><div class="ni-name"><b></b><small></small></div><div class="ni-skip">Press Space twice to skip</div>';
            box.querySelector('b').textContent = maps.name(mapId()); box.querySelector('small').textContent = (MODE_LIST.find(m => m.id === mode) || {}).name || '';
            const skipEl = box.querySelector('.ni-skip'), touch = matchMedia('(pointer: coarse)').matches; if (touch) skipEl.textContent = 'Tap twice to skip';
            const gateWas = gate.hidden; gate.hidden = true; document.documentElement.classList.add('net-intro'); document.body.appendChild(box);
            requestAnimationFrame(() => box.classList.add('on')); setTimeout(() => box.classList.add('named'), 600);
            const t0 = performance.now(); let end = LEN, asked = 0, black = false, over = false;
            const frame = g.render.frame, fov0 = g.camera.fov;
            const flown = g.render.frame = function (...args) {
              if (over) return frame.apply(this, args);
              const t = Math.min(end, (performance.now() - t0) / 1000), u = ease(Math.min(1, t / LEN)), cam = g.camera;
              const a = a0 + u * 2.0, d = R * (1.35 - 0.5 * u), h = Math.max(14, R * (0.78 - 0.38 * u));
              eye.set(C.x + Math.cos(a) * d, C.y + h, C.z + Math.sin(a) * d); at.set(C.x + Math.cos(a + 1.2) * R * 0.25, C.y, C.z + Math.sin(a + 1.2) * R * 0.25);
              cam.position.copy(eye); cam.lookAt(at); if (Math.abs(cam.fov - 60) > 0.01) { cam.fov = 60; cam.updateProjectionMatrix(); } cam.updateMatrixWorld(true);
              const post = g.render.post; if (post) post.fade = black ? 1 : Math.max(1 - t / 0.8, Math.min(1, Math.max(0, (t - (end - 0.6)) / 0.6)));
              return frame.apply(this, args);
            };
            const finish = () => { if (black) return; black = true; clearInterval(tick); removeEventListener('keydown', key, true); box.removeEventListener('pointerdown', tap);
              done(ok => {     // called once the join has gone through (or not): back to the game's own frame, the bars away
                // (Beta's soldier may have come up during the flyover and put his own drawing round this one: then it stays, and this
                // one only passes the frame on. Putting the old frame back took him out for the whole match)
                over = true; if (g.render.frame === flown) g.render.frame = frame;
                if (g.camera.fov !== fov0 && !g.params?.fov) { g.camera.fov = fov0; g.camera.updateProjectionMatrix(); }
                if (g.render.post) g.render.post.fade = 0; document.documentElement.classList.remove('net-intro'); box.remove(); if (!ok) gate.hidden = gateWas; }); };
            const tick = setInterval(() => { if ((performance.now() - t0) / 1000 >= end) finish(); }, 50);
            const skip = () => { const now = performance.now(); if (now - asked < 2500) { end = Math.min(end, (now - t0) / 1000 + 0.6); skipEl.textContent = 'Skipping'; return; }
              asked = now; skipEl.classList.add('ask'); skipEl.textContent = touch ? 'Tap again to skip' : 'Press Space again to skip';
              setTimeout(() => { if (performance.now() - asked >= 2400 && !black) { skipEl.classList.remove('ask'); skipEl.textContent = touch ? 'Tap twice to skip' : 'Press Space twice to skip'; } }, 2500); };
            const key = e => { if (e.code === 'Space') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) skip(); } }, tap = e => { e.preventDefault(); skip(); };
            addEventListener('keydown', key, true); box.addEventListener('pointerdown', tap);
          });
        },
      };
    })();

    /* Watching: the way in, once the room has answered and the map is up. The game shows the match (scripts/watch-hooks.mjs)
       and web/watch.js moves the camera; the page never joins. Leaving goes to the room's lobby (showGate). */
    async function watchMatch() {
      const m = maps.list.find(x => x.id === mapId());
      joining = true; wait(maps.name((m && m.replaces) || mapId()), 'Watching room ' + session.code, mapId(), loadingText());
      for (;;) {
        if (session.kind === 'dead') { joining = false; return; }   // (fatal() has said why)
        const W = window.__SALTLINE_WATCH;
        if (W && room && room.connected() && gameState() === 'title' && W.start(pick.roomMode)) break;
        await sleep(150);
      }
      joining = false; setBusy(false); gate.hidden = true;
    }

    async function joinMatch(mode, team, { intro = true } = {}) {
      joining = true;
      const introDone = intro && !mapIntro.seen ? await mapIntro.play(mode) : null;
      if (mode !== 'dm' && team !== 0 && team !== 1) {   // no side picked: once the room has said who is here, the smaller one
        for (let k = 0; k < 40 && !(room && room.connected()); k++) await sleep(150);
        team = autoTeam();
      }
      const ok = await press(mode === 'dm' ? '.mp-lobby [data-mp="join-dm"]' : `.mp-lobby [data-mp="join-t${team}"]`, 30000);
      if (introDone) introDone(ok);
      joining = false;
      if (ok && (session.kind === 'public' || session.kind === 'private')) resume.set({ kind: session.kind, code: session.code, mode, team, map: mapId() });
      return ok;
    }

    async function quickPlay(mode, team = -1) {
      if (busy) return;
      store.set('saltline.mode', mode);
      if (session.kind === 'public' && room && session.mode === mode) { // already in a public room for this mode: back into its match
        waitMatch(mode, mapId(), 'Joining the match…');
        const ok = await joinMatch(mode, team);
        setBusy(false);
        if (ok) gate.hidden = true; else fail('Could not join. Try again.');
        return;
      }
      waitMatch(mode, mapId(), 'Finding a match…');
      if (session.kind) { visit(mapId(), '/?play=' + mode); return; } // the game connects once per page; start over, on the same map
      try {
        const r = await post('/api/quick', { map: mapId(), mode, build: maps.build || 'old' });
        if (!r.ok) throw new Error(String(r.status));
        const { code } = await r.json();
        startRoom(code, 'public'); session.mode = mode;
        status(gameState() === 'title' ? 'Joining the match…' : loadingText(), 'busy');
        const ok = await joinMatch(mode, team);
        setBusy(false);
        if (ok) gate.hidden = true; else if (session.kind !== 'dead') fail('Could not join. Check your connection and try again.');
      } catch { joining = false; fail('Could not reach the server. Check your connection and try again.'); }
    }
    function findMatch() {
      if (busy) return;
      if (pick.map !== mapId()) { waitMatch(pick.mode, pick.map, 'Loading ' + maps.name(pick.map) + '…'); store.set('saltline.mode', pick.mode); maps.choose(pick.map, '/?play=' + pick.mode); return; }
      quickPlay(pick.mode);
    }

    function enterPrivate(code, info) {
      if (session.kind) { location.assign('/r/' + code); return; }
      history.replaceState(null, '', '/r/' + code);
      startRoom(code, 'private');
      if (info && info.mode && !roomModeSet) pick.roomMode = info.mode === 'dm' ? 'dm' : 'tdm';
      show('room');
    }
    async function createRoom() {
      if (busy) return;
      setBusy(true); status('Creating a room…', 'busy');
      try {
        const r = await post('/api/rooms', { map: mapId(), mode: pick.mode, build: maps.build || 'old' });
        if (!r.ok) throw new Error(String(r.status));
        const { code, map, mode } = await r.json();
        if (await toClipboard(location.origin + '/r/' + code)) try { sessionStorage.setItem('saltline.invited', code); } catch { /* the lobby then asks to copy it */ }
        if (map && map !== mapId() && maps.list.some(m => m.id === map)) { status('Loading ' + maps.name(map) + '…', 'busy'); visit(map, '/r/' + code); return; } // the room plays another map: load it, then come in
        status('');
        setBusy(false);
        enterPrivate(code, { mode });
        return;
      } catch { status('Could not create a room. Check your connection and try again.', 'err'); }
      setBusy(false);
    }
    async function joinRoom() {
      if (busy) return;
      const code = codeIn.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!CODE_RE.test(code)) { status('Room codes are 6 letters and numbers.', 'err'); codeIn.focus(); return; }
      setBusy(true); status('Looking for room ' + code + '…', 'busy');
      try {
        const info = await (await fetch('/api/rooms/' + code)).json();
        if (!info.exists) status(`No room ${code}. It may have expired.`, 'err');
        else if (info.players >= info.max) fullRoom(code);
        else if (maps.switchBuild && (info.build || 'old') !== (maps.build || 'old')) { status(info.build === 'beta' ? 'Room ' + code + ' plays Beta: switching to Beta…' : 'Room ' + code + ' plays the normal game: switching to it…', 'busy'); maps.switchBuild(info.build || 'old', '/r/' + code); return; } // the room plays the other build: switch to it, then join
        else if (info.map && info.map !== mapId() && maps.list.some(m => m.id === info.map)) { status('Loading ' + maps.name(info.map) + '…', 'busy'); visit(info.map, '/r/' + code); return; } // the room plays another map: load it, then join
        else { status(''); setBusy(false); enterPrivate(code, info); return; }
      } catch { status('Could not reach the server. Check your connection and try again.', 'err'); }
      setBusy(false);
    }
    async function joinFromRoom(team) {
      if (busy || !room) return;
      const mode = pick.roomMode, repaint = paintRoom;
      setBusy(true); repaint(); status(gameState() === 'title' ? 'Joining the match…' : loadingText(), 'busy');
      const ok = await joinMatch(mode, team);
      if (ok) { gate.hidden = true; status(''); } else status('Could not join. Check your connection and try again.', 'err');
      setBusy(false); repaint();
    }
    // out of the match and back into the same one on the other side: the reload path does it, which keeps the player's kills
    function switchTeam() {
      const m = window.__SALTLINE_MATCH; if (!m || !m.live || m.mode !== 'tdm') return;
      resume.set({ kind: session.kind, code: session.code, mode: 'tdm', team: m.team ? 0 : 1, map: mapId() });
      location.reload();
    }
    // straight into the mission, with the difficulty last used; options = stay on its title screen (mission or holdout, difficulty)
    async function solo(options) {
      if (busy) return;
      const at = options ? '/?play=solo' : '/?play=solo&go=1';
      wait('Solo mission', 'Saltline Terminal', 'terminal', gameState() === 'title' && mapId() === 'terminal' ? 'Starting…' : 'Loading the yard…');
      if (mapId() !== 'terminal') { visit('terminal', at); return; } // the mission is set in the harbour
      if (session.kind === 'public' || session.kind === 'private' || session.kind === 'dead') { location.assign(at); return; } // (a room this page left: start clean)
      if (!session.kind) { session.kind = 'solo'; resolveRoom(null); }
      document.documentElement.classList.add('net-solo');
      const ok = await press('.mp-lobby [data-mp="solo"]', 60000); // the game's solo title: difficulty, settings, Deploy
      if (!ok) { fail('The mission did not load. Try again.'); return; }
      if (!options) await press('#ui .m-screen[data-s="title"] [data-act="deploy"]');
      gate.hidden = true; setBusy(false);
    }
    gate.addEventListener('click', ev => {
      const b = ev.target.closest('button'); if (!b || b.disabled) return;
      if (b.dataset.team) { joinFromRoom(+b.dataset.team); return; }
      const a = b.dataset.act;
      if (a === 'solo') solo();
      else if (a === 'cancel') { resume.clear(); location.assign('/'); }   // (a fresh page: whatever was on its way is dropped)
      else if (a === 'create') createRoom();
      else if (a === 'join') joinFromRoom(-1);
      else if (a === 'leave') goFrom('/');
      else if (a === 'watch') goFrom('/r/' + session.code + '?watch=1');   // (a fresh page, so this one's place among the players is free)
      else if (a === 'copy') copyInvite(b, 'Copy invite');
      else if (a === 'copy-watch') copyInvite(b, 'Copy watch link', true);
      else if (a === 'map-yes') changeMap(pick.askMap);
      else if (a === 'map-no') { pick.askMap = ''; $('[data-fe="map-ask"]').hidden = true; paint(); }
      else if (a === 'settings') openSettings();
      else if (a === 'news') { if (window.__SALTLINE_NEWS) window.__SALTLINE_NEWS.open(); }   // news.js: the what's new card
    });
    // the room's invite link to the clipboard; the button says so for a moment. Where the clipboard is refused, the button
    // shows the link itself so it can be read out
    function copyInvite(b, label, watch) {
      const link = location.origin + '/r/' + session.code + (watch ? '?watch=1' : '');
      const done = ok => { // the link as typed: no capitals, no letter spacing
        b.textContent = ok ? 'Link copied' : link; b.style.textTransform = b.style.letterSpacing = ok ? '' : 'none';
        setTimeout(() => { b.textContent = label; b.style.textTransform = b.style.letterSpacing = ''; }, ok ? 1600 : 6000);
      };
      toClipboard(link).then(done);
    }
    function toClipboard(text) {
      const old = () => {
        const t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
        document.body.appendChild(t); t.select(); let ok = false; try { ok = document.execCommand('copy'); } catch {} t.remove(); return ok;
      };
      if (!navigator.clipboard || !navigator.clipboard.writeText) return Promise.resolve(old());
      return Promise.race([navigator.clipboard.writeText(text).then(() => true, old), sleep(1500).then(() => false)]);   // (a browser asking for permission must not hold up the room)
    }
    $('.fe-join').addEventListener('submit', ev => { ev.preventDefault(); joinRoom(); });
    for (const inp of [nameIn, codeIn]) for (const t of ['keydown', 'keyup']) inp.addEventListener(t, ev => { if (ev.key !== 'Escape') ev.stopPropagation(); }); // keep typing out of the game
    codeIn.addEventListener('input', () => { codeIn.value = codeIn.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); status(''); if (codeIn.value.length === 6) joinRoom(); });
    // the solo title's "Multiplayer" button opens these screens instead of the game's own room lobby
    addEventListener('click', ev => {
      const b = ev.target.closest && ev.target.closest('[data-mp="to-lobby-title"]');
      if (b) { ev.stopPropagation(); ev.preventDefault(); location.assign('/'); }
    }, true);

    /* The mouse. A browser only gives it to a page the player has clicked on, and many matches start right after a page load
       (another map, the other side, a reload). The game asks for it as the match starts, is refused, and then plays the whole
       match without it, whatever is clicked later. So it does not ask before there has been a click (it then says "Click once
       to capture the mouse", and that click takes it), and after a refusal every click in play asks again. */
    (function mouse() {
      const g = G(), input = g && g.input;
      if (!input || typeof input.requestLock !== 'function') { setTimeout(mouse, 50); return; }
      const ask = input.requestLock, ua = navigator.userActivation; let had = false;
      document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement) had = true; });
      input.requestLock = () => { if (had || !ua || ua.isActive) ask(); };
      addEventListener('mousedown', ev => {
        if (input.mode === 'drag' && !input.locked && !input.touch && gameState() === 'playing' && ev.target && ev.target.tagName === 'CANVAS') input.requestLock();
      }, true);
    })();

    // back to the title after a match: bring these screens up in the same tick, not on the next poll
    (function hook() {
      const g = G();
      if (!g || !g.events || typeof g.events.on !== 'function') { setTimeout(hook, 200); return; }
      g.events.on('game:state', e => { if (e && e.state === 'title' && (session.kind === 'public' || session.kind === 'private') && !joining && !inSettings) { resume.clear(); showGate(); } });
      setInterval(() => { if (gameState() === 'playing' || gameState() === 'paused') resume.touch(); }, 5000);   // still in the match: keep the way back fresh
    })();

    // A tab of an open match that sits on the menus holds a place in that match for as long as it stays open, and quick
    // play sends nobody else there. After three minutes on the menus without a key or a tap, or one minute there with the
    // tab out of sight, it leaves the room; the next Find match starts over (the game connects once per page). A
    // private room is never left this way: its lobby is where friends wait for each other.
    (() => {
      const IDLE_MS = 180000, HIDDEN_MS = 60000;
      // (performance.now: Date.now follows the room's clock, and a page whose own clock is off would jump on its hello)
      let input = performance.now(), hiddenAt = document.hidden ? performance.now() : 0;
      for (const t of ['pointerdown', 'keydown']) addEventListener(t, () => { input = performance.now(); }, true);
      document.addEventListener('visibilitychange', () => { hiddenAt = document.hidden ? performance.now() : 0; if (!document.hidden) input = performance.now(); });
      setInterval(() => {
        const now = performance.now();
        if (session.kind !== 'public' || !room || joining || inSettings || gameState() !== 'title') { input = Math.max(input, now - 1000); return; } // (time in a match does not count)
        if (!(now - input > IDLE_MS || (hiddenAt && now - hiddenAt > HIDDEN_MS))) return;
        try { voiceMic.stop(); } catch { /* fine */ }
        room.leave();
        session.kind = 'dead'; session.code = ''; resume.clear();
        document.documentElement.classList.remove('net-public');
      }, 1000);
    })();

    // /api/online -> { online, dm: {players, matches}, rooms: {players, rooms} }, or null when the server can't be reached
    async function fetchStats() {
      try { const r = await fetch('/api/online', { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; }
    }

    // live numbers on the first screen: who's online, how many in quick play, how many rooms are going. Every 10 s while up
    // and in view.
    const gateStats = (() => {
      const onlineEl = $('[data-net-stat="online"]');
      let at = 0, inflight = false;
      function render(s) {
        if (!s || !s.online) { onlineEl.textContent = ''; return; }
        onlineEl.textContent = '';
        const live = document.createElement('span'); live.className = 'net-live';
        live.append(document.createElement('i'), s.online + ' online' + (s.dm.players ? ', ' + s.dm.players + ' in a match' : ''));
        onlineEl.appendChild(live);
      }
      // a tab in the background asks nothing; it asks at once when it is looked at again
      document.addEventListener('visibilitychange', () => { if (document.hidden) return; at = 0; });
      return () => {
        if (gate.hidden || document.hidden || inflight || Date.now() - at < 10000) return;
        inflight = true;
        fetchStats().then(s => { render(s); at = Date.now(); inflight = false; });
      };
    })();

    // players in your match, shown under the tally while you play online. Live from the room connection: counts you plus
    // everyone in the same mode (in a private room, players still in the lobby or in the other mode aren't counted).
    const online = (() => {
      const el = document.createElement('div'); el.className = 'net-online'; el.hidden = true;
      el.innerHTML = '<i></i><span><b></b> in this match<em></em></span>';
      const numEl = el.querySelector('b'), watchEl = el.querySelector('em');
      const live = p => p && (p.m === 'dm' || p.m === 'tdm') && Array.isArray(p.p);
      function inMatch() {
        if (!room || !room.connected()) return 0;
        if (WATCHING) { const M = window.__SALTLINE_MATCH; return room.peers().filter(x => !x.sameTab && live(x.presence) && x.presence.m === (M && M.mode)).length; }
        const mine = room.mine() || {};
        if (!live(mine)) return 1;
        return room.peers().filter(x => x.sameTab || (live(x.presence) && x.presence.m === mine.m)).length;
      }
      return (show) => {
        const box = document.querySelector('#ui .h-obj');
        show = show && !!box && box.classList.contains('has');
        if (show && el.parentNode !== box) box.appendChild(el);
        if (el.hidden === show) el.hidden = !show;
        if (!show) return;
        const num = String(Math.max(WATCHING ? 0 : 1, inMatch())), w = watchText();
        if (numEl.textContent !== num) numEl.textContent = num;
        if (watchEl.textContent !== w) watchEl.textContent = w;
      };
    })();

    // a few times a second: which overlay belongs on screen, and who is talking
    let talkSig = '';
    // Settings: a "Voice chat volume" slider under the game's Master volume, built from the game's own row and slider
    function voiceRow() {
      if (!voice.supported || document.getElementById('s-voice')) return;
      const after = document.getElementById('s-vol'), row = after && after.closest('.row');
      if (!row) return;
      const r = document.createElement('div'); r.className = 'row';
      r.innerHTML = '<label for="s-voice">Voice chat volume</label><div class="slider"><input id="s-voice" type="range" min="0" max="' + voice.maxVolume * 100 + '" step="5"><output></output></div>';
      const input = r.querySelector('input'), o = r.querySelector('output');
      const show = () => { o.textContent = Math.round(voice.volume * 100) + '%'; };
      input.value = String(Math.round(voice.volume * 100)); show();
      input.addEventListener('input', () => { voice.setVolume(+input.value / 100); show(); });
      row.after(r);
    }
    setInterval(() => {
      voiceRow();
      const st = gameState(), onTitle = st === 'title';
      // after a match the game drops back to its title: these screens come back, on the session's own (the team pick, the
      // room lobby). Only while they are hidden: once they show, the player moves between them freely (Back to home works)
      if ((session.kind === 'public' || session.kind === 'private') && onTitle && !joining && !inSettings && gate.hidden) showGate();
      if (fsBtn.hidden === fsWanted()) fsBtn.hidden = !fsWanted();
      if (screen === 'room' && !gate.hidden) paintRoom();
      // solo: the ways out, the same two on each of its cards (paused, down, complete): Mission options is the mission's own
      // title screen (mission or holdout, difficulty), Main menu is home. The game's own "Back to lobby" is hidden (.net-solo)
      const toMenu = document.querySelector('[data-mp="to-lobby-title"]');
      if (toMenu && toMenu.textContent !== 'Main menu') toMenu.textContent = 'Main menu';
      if (session.kind === 'solo') {
        for (const card of document.querySelectorAll('#ui [data-s="paused"] .m-actions, #ui [data-s="dead"] .m-actions, #ui [data-s="complete"] .m-actions')) {
          if (card.querySelector('[data-net-menu]')) continue;
          for (const [label, to] of [['Mission options', '/?play=solo'], ['Main menu', '/']]) {   // (each a fresh page, so nothing of the mission carries over)
            const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.dataset.netMenu = '1'; b.textContent = label;
            b.addEventListener('click', ev => { ev.stopPropagation(); location.assign(to); });
            card.append(b);
          }
        }
        // the game's own lobby (Join deathmatch, Join Red) is not a screen of ours: should anything lead to it, go home
        const menu = document.querySelector('#ui .menu') || document.querySelector('.menu');
        if (onTitle && gate.hidden && !inSettings && menu && !menu.classList.contains('mp-solo')) location.assign('/');
      }
      // Team deathmatch: the other side, from the pause screen
      const live = window.__SALTLINE_MATCH, tdmOn = !!live && live.live && live.mode === 'tdm', acts0 = document.querySelector('#ui [data-s="paused"] .m-actions');
      let sw = acts0 && acts0.querySelector('[data-net-switch]');
      if (acts0 && tdmOn && !sw) {
        sw = document.createElement('button'); sw.type = 'button'; sw.className = 'btn'; sw.dataset.netSwitch = '1';
        sw.addEventListener('click', ev => { ev.stopPropagation(); switchTeam(); });
        acts0.insertBefore(sw, acts0.lastElementChild);
      }
      if (sw) { sw.hidden = !tdmOn; const t = tdmOn ? 'Switch to ' + TEAMS[live.team ? 0 : 1].name : ''; if (tdmOn && sw.textContent !== t) sw.textContent = t; }
      // a private room: its code and invite link on the pause screen, in a block of its own above the game's buttons
      const paused = session.kind === 'private' && session.code && document.querySelector('#ui [data-s="paused"]');
      if (paused && !paused.querySelector('.net-invite')) {
        const acts = paused.querySelector('.m-actions');
        if (acts) {
          const box = document.createElement('div'); box.className = 'net-invite';
          box.innerHTML = '<span><small>' + (WATCHING ? 'Watch link to this room' : 'Invite to this room') + '</small><b></b></span><button type="button" class="btn small">Copy link</button>';
          box.querySelector('b').textContent = session.code;
          const b = box.querySelector('button');
          b.addEventListener('click', ev => { ev.stopPropagation(); copyInvite(b, 'Copy link', WATCHING); });
          acts.before(box);
        }
      }
      const room = document.querySelector('[data-net-room]');
      const roomText = session.code && session.kind !== 'dead' ? (session.kind === 'public' ? 'Open match' : 'Room ' + session.code) + ' · ' + maps.name(mapId()) : 'Online room';
      if (room && room.textContent !== roomText) room.textContent = roomText;
      online((session.kind === 'public' || session.kind === 'private') && (st === 'playing' || st === 'paused'));
      gateStats();
      const names = st === 'playing' || st === 'paused' || onTitle ? voice.tick() : [];
      const sig = names.map(t => t.n + (t.all ? '+' : '') + (t.foe ? '!' : '')).join('|');
      if (sig !== talkSig) {
        talkSig = sig; talk.textContent = '';
        for (const t of names) {
          const d = document.createElement('div'); d.append(document.createElement('i'), t.n);
          if (t.all) { const b = document.createElement('b'); b.textContent = 'All'; d.appendChild(b); d.classList.add('all'); }
          if (t.foe) d.classList.add('foe');
          talk.appendChild(d);
        }
      }
    }, 250);

    function mount() {
      document.body.append(gate, fsBtn, talk);
      const path = location.pathname.match(/^\/r\/([A-Za-z0-9]{6})\/?$/);
      const code = path ? path[1].toUpperCase() : '';
      const asked = new URLSearchParams(location.search), play = asked.get('play'), side = { red: 0, blue: 1 }[asked.get('team')];
      if (CODE_RE.test(code)) {
        startRoom(code, 'private');
        show('room'); gate.hidden = false;
        if (room) room.onPeers(() => { if (screen === 'room' && !gate.hidden) paintRoom(); });
        const again = WATCHING ? null : resume.get();
        if (WATCHING) watchMatch();
        if (again && again.kind === 'private' && again.code === code) {   // reloaded in the middle of this room's match: straight back in
          pick.roomMode = again.mode === 'dm' ? 'dm' : 'tdm'; roomModeSet = true;
          waitMatch(again.mode, mapId(), 'Back into the match…');
          joinMatch(again.mode, again.team, { intro: false }).then(ok => { setBusy(false); if (ok) gate.hidden = true; else { resume.clear(); if (session.kind !== 'dead') fail('Could not get back into the match. Join it again.', 'room'); } });
        }
        // maps.js already asked this room for its map before the game started; if that answer came too late, load the right map now
        Promise.all([fetch('/api/rooms/' + code).then(r => r.json()), maps.ready]).then(([info, now]) => {
          if (info && info.exists && maps.switchBuild && (info.build || 'old') !== (maps.build || 'old')) { maps.switchBuild(info.build || 'old', '/r/' + code); return; }   // the other build's room
          if (info && info.exists && info.map && info.map !== now && maps.list.some(m => m.id === info.map)) { visit(info.map, '/r/' + code); return; }
          if (info && info.mode && !roomModeSet) { pick.roomMode = info.mode === 'dm' ? 'dm' : 'tdm'; paint(); }
        }).catch(() => {});
        return;
      }
      if (location.search) history.replaceState(null, '', '/');
      const again = !play && resume.get();
      if (again && again.kind === 'public' && CODE_RE.test(again.code)) {   // reloaded in the middle of a quick-play match: back into the same one
        if (again.map !== mapId() && maps.list.some(m => m.id === again.map)) { visit(again.map, '/'); return; }
        pick.mode = again.mode; gate.hidden = false; waitMatch(again.mode, mapId(), 'Back into the match…');
        startRoom(again.code, 'public'); session.mode = again.mode;
        joinMatch(again.mode, again.team, { intro: false }).then(ok => { setBusy(false); if (ok) gate.hidden = true; else { resume.clear(); if (session.kind !== 'dead') fail('Could not get back into the match. Find another.'); } });
        return;
      }
      if (play === 'dm' || play === 'tdm') { pick.mode = play; show('home'); gate.hidden = false; quickPlay(play, side); }
      else if (play === 'solo') { show('home'); gate.hidden = false; solo(!asked.get('go')); }
      else { show('home'); gate.hidden = false; }
    }
    if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);

    return {
      roomMap(map, by, hello) {
        if (session.kind !== 'private' || !maps.list.some(m => m.id === map)) return;
        if (map === mapId()) { pick.roomMap = map; if (screen === 'room') paint(); return; }
        const code = session.code;
        if (hello) { visit(map, '/r/' + code); return; } // the room moved while this page was away
        const p = by && by !== peerId && room ? room.get(by) : null;
        const who = by === peerId ? 'You' : p && p.presence && typeof p.presence.n === 'string' && p.presence.n.trim() ? p.presence.n.trim().slice(0, 16) : 'Someone';
        const st = gameState();
        if (st === 'playing' || st === 'paused') { hudMsg(who + ' changed the map to ' + maps.name(map) + '. Moving the room there', 3); setTimeout(() => visit(map, '/r/' + code), 2500); return; }
        clearTimeout(mapWait);
        if (!gate.hidden && screen === 'room') { setBusy(true); status((who === 'You' ? 'Moving' : who + ' changed the map. Moving') + ' the room to ' + maps.name(map) + '…', 'busy'); }
        visit(map, '/r/' + code);
      },
      watching(n) { watchers = n; if (screen === 'room' && !gate.hidden) paintRoom(); },
      count(n) { if (n !== count) { count = n; if (screen === 'room' && !gate.hidden) paintRoom(); } },
      fatal(why) {
        const { code, kind } = session, mode = session.mode || 'dm';
        session.kind = 'dead'; session.code = '';
        if (kind === 'public') { // the open match filled up between finding it and joining: find another
          if (quickTry < 3) { visit(mapId(), '/?play=' + mode + '&try=' + (quickTry + 1)); return; }
          fail('Every open match filled up just now. Try again.');
          return;
        }
        history.replaceState(null, '', '/');
        show('home'); gate.hidden = false; setBusy(false);
        codeIn.value = code;
        if (why === 'full' && !WATCHING) { fullRoom(code); return; }
        status(why === 'full' ? `Room ${code} has as many watching as it can take.` : why === 'no_watching' ? 'Only private rooms can be watched.' : why === 'not_found' ? `No room ${code}. It may have expired.` : 'Could not join that room.', 'err');
      },
    };
  })();
})();

/* Crouch and peek: hold or toggle (Settings, Crouch and Peek). Some players hold the key; others press it once to go down
   (or lean out) and once more to come back. The game itself only knows "held".
   Crouch: in toggle mode the input's crouch is replaced, every frame, by a state that flips on each press of any crouch key
   or button (keyboard, controller, touch: whatever the game counts as crouch). Pressing jump or starting a sprint stands
   the player up, as in other shooters, and going down clears it. The game still keeps a crouched player down under a low
   ceiling.
   Peek: the game asks window.__SALTLINE_PEEK for the lean (gun hook 21). In toggle mode a press of lean left leans left and
   another comes back; lean right the same; pressing the other side leans that way at once. Sprinting, going down or
   leaving play brings the player upright.
   Mixed (between the two, for both): a short press works as toggle, a press held for half a second or more works as hold, so
   letting go of it comes back up. A press while toggled down (or out) comes back at once. The choices are kept in this
   browser. */
(() => {
  'use strict';
  const KEY = 'saltline.crouch', PEEK_KEY = 'saltline.peek';
  const MODES = ['hold', 'mixed', 'toggle'], LONG_MS = 500, pick = m => (MODES.includes(m) ? m : 'hold');
  let mode = 'hold', peekMode = 'hold', down = false, lean = 0, was = { crouch: false, jump: false, sprint: false, leanL: false, leanR: false };
  let crouchHold = 0, leanHold = null;            // mixed: when the press that went down (or out) began, while it is still held
  try { mode = pick(localStorage.getItem(KEY)); peekMode = pick(localStorage.getItem(PEEK_KEY)); } catch { /* private mode: hold */ }
  function setMode(m) {
    mode = pick(m); down = false; crouchHold = 0;
    try { localStorage.setItem(KEY, mode); } catch { /* private mode */ }
    mark();
  }
  function setPeek(m) {
    peekMode = pick(m); lean = 0; leanHold = null;
    try { localStorage.setItem(PEEK_KEY, peekMode); } catch { /* private mode */ }
    mark();
  }
  // what the game's peek asks for: the toggled lean, or the two keys as they are held
  window.__SALTLINE_PEEK = G => peekMode !== 'hold' ? lean : (G.input.down('interact') ? 1 : 0) - (G.input.down('leanL') ? 1 : 0);
  // the game's input: its per-frame update is wrapped once the game has made it
  function hook() {
    const G = window.__G, inp = G && G.input;
    if (!inp || inp.__crouchMode || typeof inp.update !== 'function' || typeof inp.down !== 'function') return;
    const update = inp.update;
    inp.update = function () {
      const r = update.apply(this, arguments), P = G.player;
      const held = { crouch: !!this.down('crouch'), jump: !!this.down('jump'), sprint: !!this.sprint, leanL: !!this.down('leanL'), leanR: !!this.down('interact') };
      const now = performance.now();
      if (mode !== 'hold') {
        if (!P || !P.alive || P.enabled === false) { down = false; crouchHold = 0; }   // (a player down in a match stays alive at 1 health, disabled)
        else {
          if (held.crouch && !was.crouch) {
            if (mode === 'toggle') down = !down;
            else if (down && !crouchHold) down = false;                  // mixed, toggled down: a press stands up
            else { down = true; crouchHold = now; }
          }
          if (!held.crouch && was.crouch && crouchHold) { if (now - crouchHold >= LONG_MS) down = false; crouchHold = 0; }   // mixed: a long press was a hold
          if (down && ((held.jump && !was.jump) || (held.sprint && !was.sprint))) { down = false; crouchHold = 0; }
        }
        this.crouch = down;
      }
      if (peekMode !== 'hold') {
        if (!P || !P.alive || P.enabled === false || P.sprinting || held.sprint || !G.game || G.game.state !== 'playing') { lean = 0; leanHold = null; }
        else for (const [side, k] of [[-1, 'leanL'], [1, 'leanR']]) {
          if (held[k] && !was[k]) {
            if (peekMode === 'toggle') lean = lean === side ? 0 : side;
            else if (lean === side && !leanHold) lean = 0;                // mixed, toggled out: a press comes back
            else { lean = side; leanHold = { side, at: now }; }
          }
          if (!held[k] && was[k] && leanHold && leanHold.side === side) { if (now - leanHold.at >= LONG_MS) lean = 0; leanHold = null; }
        }
      }
      was = held;
      return r;
    };
    inp.__crouchMode = true;
  }
  // Settings: a "Crouch" and a "Peek" row of three, Hold, Mixed and Toggle, under Invert Y, drawn like the game's own choices
  function seg(id, label, attr, after) {
    let r = document.getElementById(id);
    if (!r) {
      r = document.createElement('div'); r.className = 'row'; r.id = id;
      r.innerHTML = `<label id="l-${attr}">${label}</label><div class="seg" role="group" aria-labelledby="l-${attr}">` +
        `<button type="button" data-${attr}="hold" aria-pressed="false">Hold</button><button type="button" data-${attr}="mixed" aria-pressed="false">Mixed</button><button type="button" data-${attr}="toggle" aria-pressed="false">Toggle</button></div>`;
      r.addEventListener('click', ev => { const b = ev.target.closest(`button[data-${attr}]`); if (!b) return; ev.stopPropagation(); (attr === 'crouch' ? setMode : setPeek)(b.dataset[attr]); });
      after.after(r);
    }
    return r;
  }
  function row() {
    const inv = document.querySelector('.panel [data-act="invert"]'), r0 = inv && inv.closest('.row');
    if (!r0) return;
    const c = seg('crouch-row', 'Crouch', 'crouch', r0);
    seg('peek-row', 'Peek', 'peek', c);
    mark();
  }
  function mark() {
    for (const b of document.querySelectorAll('#crouch-row button[data-crouch]')) b.setAttribute('aria-pressed', String(b.dataset.crouch === mode));
    for (const b of document.querySelectorAll('#peek-row button[data-peek]')) b.setAttribute('aria-pressed', String(b.dataset.peek === peekMode));
  }
  const tick = () => { hook(); row(); };
  setInterval(tick, 500); tick();
  window.__saltlineCrouch = { get mode() { return mode; }, set: setMode };
  window.__saltlinePeek = { get mode() { return peekMode; }, set: setPeek, get lean() { return lean; } };
})();

/* Deathmatch colours. In Deathmatch every player wears their own colour, and no two players in a room wear the same one.
   A row of the ten colours sits under the gun on the Quick play screen and in the room lobby whenever Deathmatch is the
   mode there, and on the pause card during a Deathmatch match. A colour another player in the room has is faded and
   crossed out; hovering it (or focusing it) says who has it. If two players end up with the same colour (both picked it
   at once, or someone joins wearing it), whoever was in the room first keeps it and the other is moved to the first free
   one, with a line saying so. Who came first is the room's own join order, which every page agrees on. The colour itself
   is the game's (window.__SALTLINE_COLOR, import patch 11), kept in this browser. Team deathmatch wears team colours, so
   none of this shows there. */
(() => {
  'use strict';
  const css = document.createElement('style');
  css.textContent = `
    .net-colors[hidden] { display: none; }
    .net-sw { display: flex; flex-wrap: wrap; gap: 8px; }
    .net-c { position: relative; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 0; background: var(--c); cursor: pointer;
      box-shadow: inset 0 0 0 2px rgba(11,13,15,.55); transition: transform .1s ease, box-shadow .1s ease; -webkit-appearance: none; appearance: none; }
    .net-c:hover { transform: scale(1.08); }
    .net-c:active { transform: scale(.94); }
    .net-c:focus-visible { outline: 2px solid var(--signal, #ffb347); outline-offset: 3px; }
    .net-c[aria-checked="true"] { box-shadow: inset 0 0 0 2px var(--ink, #0b0d0f), 0 0 0 2px var(--bone, #e8e4da); }
    /* taken: the colour dimmed under a dark veil and crossed out (a veil, not opacity, so its tooltip stays solid) */
    .net-c[aria-disabled="true"] { cursor: not-allowed; transform: none;
      background: linear-gradient(to top right, transparent calc(50% - 1.5px), rgba(11,13,15,.92) calc(50% - 1.5px), rgba(11,13,15,.92) calc(50% + 1.5px), transparent calc(50% + 1.5px)),
        linear-gradient(rgba(11,13,15,.62), rgba(11,13,15,.62)), var(--c); }
    .net-c::after { content: attr(data-tip); position: absolute; left: 50%; bottom: calc(100% + 8px); z-index: 3; transform: translate(-50%, 4px);
      padding: 6px 8px 5px; background: rgba(11,13,15,.94); border: 1px solid var(--line, rgba(232,228,218,.2)); color: var(--bone, #e8e4da);
      font: 600 11px/1 var(--f-label, sans-serif); letter-spacing: .16em; text-transform: uppercase; white-space: nowrap; pointer-events: none; opacity: 0; transition: opacity .12s ease, transform .12s ease; }
    .net-c:nth-child(-n+2)::after { left: 0; transform: translate(0, 4px); }
    .net-c:nth-last-child(-n+2)::after { left: auto; right: 0; transform: translate(0, 4px); }
    .net-c:hover::after, .net-c:focus-visible::after { opacity: 1; transform: translate(-50%, 0); }
    .net-c:nth-child(-n+2):hover::after, .net-c:nth-child(-n+2):focus-visible::after, .net-c:nth-last-child(-n+2):hover::after, .net-c:nth-last-child(-n+2):focus-visible::after { transform: translate(0, 0); }
    .net-colors-note { min-height: 18px; margin: 9px 0 0; font: 400 15px/1.3 var(--f-label, sans-serif); color: var(--bone-dim, rgba(232,228,218,.64)); }
    .net-colors.pause { margin: 18px 0 6px; }
    .net-colors.pause .net-colors-k { margin: 0 0 10px; font: 600 11px/1 var(--f-label, sans-serif); letter-spacing: .24em; text-transform: uppercase; color: var(--steel, #8d9aa3); }
    .net-colors.pause .net-c { width: 26px; height: 26px; }
    .net-colors.pause .net-sw { gap: 7px; }
    .net-colors.pause .net-colors-note { font-size: 13px; margin-top: 7px; }
    @media (prefers-reduced-motion: reduce) { .net-c, .net-c::after { transition: none; } }`;
  document.head.appendChild(css);

  let room = null, note = '', noteUntil = 0;
  setInterval(() => { const n = window.__net; room = n && n.room ? n.room() : null; }, 500);   // the page's room, once it has one
  const C = () => window.__SALTLINE_COLOR || null;
  const hex = c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
  const nameOf = p => { const n = p && p.presence && typeof p.presence.n === 'string' ? p.presence.n.trim() : ''; return n ? n.slice(0, 16) : 'Breacher ' + String(p.peer).slice(-3).toUpperCase(); };
  const shade = c => { const col = C(); if (!col) return c; const i = col.palette.findIndex(x => x.toLowerCase() === c); return col.names[i] || c; };
  // the colours the other players in this room wear, and whether each was here before this page joined
  function taken() {
    const t = new Map();
    if (!room || !room.peers) return t;
    for (const p of room.peers()) {
      if (p.sameTab || !p.presence || !hex(p.presence.c)) continue;
      const c = p.presence.c.toLowerCase(), first = room.earlier ? room.earlier(p.peer) : true, had = t.get(c);
      if (!had) t.set(c, { name: nameOf(p), first }); else if (first && !had.first) t.set(c, { name: nameOf(p), first });
    }
    return t;
  }
  const modeOn = s => { const b = document.querySelector(`.fe-screen[data-s="${s}"] .fe-mode[aria-pressed="true"]`); return b ? b.dataset.mode : ''; };
  function inDeathmatch() {
    const M = window.__SALTLINE_MATCH, sess = window.__net && window.__net.session;
    if (M && M.live) return M.mode === 'dm';
    if (!sess) return false;
    if (sess.kind === 'public') return sess.mode === 'dm';
    if (sess.kind === 'private') return modeOn('room') === 'dm';
    return false;
  }
  // a clash: whoever was in the room first keeps the colour, and this player takes the first free one
  function settle() {
    const col = C(); if (!col || !room || !inDeathmatch()) return;
    const mine = String(col.get()).toLowerCase(), t = taken(), who = t.get(mine);
    if (!who || !who.first) return;
    const free = col.palette.map(c => c.toLowerCase()).find(c => !t.has(c));
    if (!free) return;
    col.set(free);
    note = `${shade(mine)} is ${who.name}'s, so you are ${shade(free)}`; noteUntil = performance.now() + 7000;
    try { const M = window.__SALTLINE_MATCH, G = window.__G; if (M && M.live && G && G.hud && G.hud.message) G.hud.message(note, 4); } catch { /* the row says it too */ }
  }
  function box(host, kind, before) {
    let b = host.querySelector(':scope > .net-colors');
    if (!b) {
      b = document.createElement('div'); b.className = 'net-colors ' + kind;
      b.innerHTML = `<div class="${kind === 'pause' ? 'net-colors-k' : 'fe-k'}">Your colour</div><div class="net-sw" role="radiogroup" aria-label="Your colour"></div><p class="net-colors-note" role="status"></p>`;
      if (before) host.insertBefore(b, before); else host.appendChild(b);
    }
    return b;
  }
  function paint(b, hint) {
    const col = C(); if (!col) { b.hidden = true; return; }
    const sw = b.querySelector('.net-sw'), mine = String(col.get()).toLowerCase(), t = taken();
    if (!sw.firstChild) col.palette.forEach(c => {
      const x = document.createElement('button'); x.type = 'button'; x.className = 'net-c'; x.dataset.c = c.toLowerCase(); x.style.setProperty('--c', c); x.setAttribute('role', 'radio');
      x.addEventListener('click', ev => { ev.stopPropagation(); ev.preventDefault(); if (x.getAttribute('aria-disabled') === 'true') return; col.set(x.dataset.c); note = ''; tick(); });
      sw.appendChild(x);
    });
    for (const x of sw.children) {
      const c = x.dataset.c, who = t.get(c), me = c === mine, off = !!who && !me;
      x.setAttribute('aria-checked', String(me)); x.setAttribute('aria-disabled', String(off)); x.tabIndex = me ? 0 : -1;
      x.dataset.tip = off ? 'Taken by ' + who.name : me ? shade(c) + ' · yours' : shade(c);
      x.setAttribute('aria-label', shade(c) + (off ? ', taken by ' + who.name : me ? ', your colour' : ''));
    }
    const n = b.querySelector('.net-colors-note'), text = performance.now() < noteUntil ? note : hint;
    if (n.textContent !== text) n.textContent = text;
  }
  // arrow keys move along the row, as in any group of choices
  document.addEventListener('keydown', ev => {
    const x = ev.target && ev.target.closest ? ev.target.closest('.net-c') : null; if (!x) return;
    const k = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : 0; if (!k) return;
    ev.preventDefault(); ev.stopPropagation();
    const all = [...x.parentElement.children]; let i = all.indexOf(x);
    for (let s = 0; s < all.length; s++) { i = (i + k + all.length) % all.length; if (all[i].getAttribute('aria-disabled') !== 'true') break; }
    all[i].tabIndex = 0; all[i].focus(); all[i].click();
  }, true);
  function tick() {
    if (!C()) return;
    settle();
    for (const s of ['room']) {
      const scr = document.querySelector(`.fe-screen[data-s="${s}"]`), host = scr && scr.querySelector('.fe-col:last-child');
      if (!host) continue;
      const show = !scr.hidden && modeOn(s) === 'dm';
      let b = host.querySelector(':scope > .net-colors');
      if (show) { b = box(host, 'lobby'); paint(b, ''); }
      if (b) b.hidden = !show;
    }
    const card = document.querySelector('#ui [data-s="paused"]'), M = window.__SALTLINE_MATCH;
    if (card) {
      const show = !!(M && M.live && M.mode === 'dm');
      let b = card.querySelector(':scope > .net-colors');
      if (show) { b = box(card, 'pause', card.querySelector('.m-actions')); paint(b, ''); }
      if (b) b.hidden = !show;
    }
  }
  setInterval(tick, 300);
})();
