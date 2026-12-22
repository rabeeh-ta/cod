/* Agent mode: lets an AI agent play. Loaded by maps.js only on a page opened with ?agent=1 (kept for the tab until
   ?agent=0), before anything else of the game, so a normal page has none of this.

   An agent in a cloud browser has no graphics card (the game draws about one frame a second there, and its clock runs
   slow with it), no mouse capture, and seconds between one action and the next. So here the game runs without drawing,
   and the agent gives orders ("attack", "goto 10 -4") that this file carries out every frame. It moves the player only
   through the game's own input, yaw and pitch: walking, collision, guns, spread, recoil and damage are the game's.

   Two ways in, the same commands:
     window.agent.do('attack nearest')   or the methods below (agent.attack('nearest'), agent.status() ...)
     the text box on the page            for agents that can only click and type
   The commands are listed once, in COMMANDS; /agent.json and /agent.txt are made from it (scripts/agent-manifest.mjs).

   What an agent is told of its opponents is what a player could know: those in clear sight of its eyes, those the
   minimap shows (three seconds after they fire; machines in solo), and where it last saw them. */
(() => {
  'use strict';
  // where agents may play. All on for now (owner's call, 22 Dec 2026); turn one off here to keep agents out of it
  const PLACES = { public: true, private: true, solo: true };

  const COMMANDS = {
    'join dm|tdm|solo [map] [red|blue]': 'Find a match and enter it. The page reloads if the map changes. In a room link you join by yourself.',
    'status': 'Your health, ammo, score, position, the time left, opponents you know of, and what happened since the last status.',
    'attack [name|nearest]': 'Hunt: shoot whoever is in sight, go to where they were last seen, else search the map. Keeps going, also after a respawn, until another order.',
    'goto <x> <z> | <name> | ammo | random | objective': 'Walk there by the shortest way. Shoots at opponents met on the way unless hold is on.',
    'look <name> | <x> <z> | left|right|back [degrees]': 'Turn to face something.',
    'cover': 'Go to the nearest place out of sight of the opponents you know of, and crouch.',
    'grenade [name|nearest] | <x> <z>': 'Throw a grenade there (up to about 30 m).',
    'reload': 'Reload the gun in your hands.',
    'gun rifle|shotgun|sniper|knife|pistol': 'Switch to it if you carry it, else you get it in your next life. In a match you carry a gun and a knife; the pistol is for solo.',
    'use': 'Hold the use key for five seconds (solo: cut an uplink you stand next to).',
    'hold on|off': 'On: never shoot unless told to attack.',
    'name <name>': 'Your name, shown to everyone with [AI] after it. Taken when the page next loads.',
    'stop': 'Stand still and drop the current order.',
    'leave': 'Leave the match.',
  };
  if (typeof document === 'undefined') { globalThis.__AGENT_COMMANDS = COMMANDS; globalThis.__AGENT_PLACES = PLACES; return; } // read by scripts/agent-manifest.mjs

  const TAG = ' [AI]', NAME = 'saltline.agent.name', WANT = 'saltline.agent.want', GAME_NAME = 'saltline.mp.name', CYCLE = 310000, ROUND = 300000;
  const G = () => window.__G, M = () => window.__SALTLINE_MATCH;
  const ss = { get(k) { try { return sessionStorage.getItem(k); } catch { return null; } }, set(k, v) { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch { /* this load only */ } } };
  const clean = n => String(n || '').replace(/[\u0000-\u001f\u007f<>[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16 - TAG.length);
  const r1 = n => Math.round(n * 10) / 10;
  const maps = () => window.__saltlineMaps;

  /* ---------------------------------------------------------------- the name. The game and the menus read it from
     localStorage; here they are given the agent's, and the person's own, kept there, is neither shown nor changed */
  const qs = new URLSearchParams(location.search);
  if (clean(qs.get('name'))) ss.set(NAME, clean(qs.get('name')));
  if (!ss.get(NAME)) ss.set(NAME, 'Agent ' + Math.random().toString(36).slice(2, 5).toUpperCase());
  const agentName = (ss.get(NAME) || 'Agent') + TAG;
  const own = { get: Storage.prototype.getItem, set: Storage.prototype.setItem };
  Storage.prototype.getItem = function (k) { return k === GAME_NAME ? agentName : own.get.call(this, k); };
  Storage.prototype.setItem = function (k, v) { if (k !== GAME_NAME) own.set.call(this, k, v); };

  /* ---------------------------------------------------------------- what to join. Kept for the tab, as a change of map
     reloads the page */
  const roomCode = () => (location.pathname.match(/^\/r\/([A-Za-z0-9]{6})\/?$/) || [])[1];
  let want = null;
  try { want = JSON.parse(ss.get(WANT) || 'null'); } catch { want = null; }
  const setWant = w => { want = w; ss.set(WANT, w && JSON.stringify(w)); };
  const MODES = ['dm', 'tdm', 'solo'], team = t => (/^(red|0)$/i.test(t) ? 0 : /^(blue|1)$/i.test(t) ? 1 : -1);
  if (roomCode()) setWant({ mode: MODES.includes(qs.get('play')) ? qs.get('play') : '', team: team(qs.get('team')), room: roomCode().toUpperCase() });
  else if (MODES.includes(qs.get('play'))) setWant({ mode: qs.get('play'), team: team(qs.get('team')) });

  /* ---------------------------------------------------------------- the clock. A browser gives a tab that is not in front one
     frame a second or none, and the game calls a hidden tab away and pauses. An agent's tab is often not in front, so here
     the frames come from a worker's timer, which is not slowed, and the page counts as shown */
  try {
    const worker = new Worker(URL.createObjectURL(new Blob(['onmessage = () => setTimeout(() => postMessage(0), 15)'], { type: 'text/javascript' })));
    let queue = new Map(), n = 0, asked = false; const ask = () => { if (!asked) { asked = true; worker.postMessage(0); } };
    worker.onmessage = () => { asked = false; const now = performance.now(), q = queue; queue = new Map(); for (const f of q.values()) try { f(now); } catch (e) { console.error(e); } if (queue.size) ask(); };
    window.requestAnimationFrame = f => { queue.set(++n, f); ask(); return n; };
    window.cancelAnimationFrame = i => { queue.delete(i); };
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    for (const t of ['visibilitychange', 'blur']) addEventListener(t, e => { if (e.target === window || e.target === document) e.stopImmediatePropagation(); }, true);
  } catch (e) { console.warn('[agent] no worker: keep this tab in front. ' + e); }

  /* ---------------------------------------------------------------- no drawing. The boot runs before the game makes
     its renderer, so each part is changed the moment the game sets it */
  const onSet = (o, key, fn) => { let v = o[key]; Object.defineProperty(o, key, { configurable: true, enumerable: true, get: () => v, set(x) { v = x; if (x) fn(x); } }); if (v) fn(v); };
  const nothing = async () => {};
  window.__SALTLINE_AGENT_BOOT = g => {
    g.params.noaudio = '1';
    if (window.__SALTLINE_PERF) Object.assign(window.__SALTLINE_PERF, { warm: nothing, warmGun: nothing, match: nothing, adapt() {} });
    onSet(g, 'renderer', r => { r.render = () => {}; r.compile = () => {}; r.compileAsync = nothing; });
    onSet(g, 'render', r => { r.frame = () => { g.camera.updateMatrixWorld(); }; });
    onSet(g, 'input', hookInput);
  };

  /* ---------------------------------------------------------------- driving the player, once a frame */
  const taps = new Set(), held = new Map();     // keys pressed for one frame; keys held until a game time
  let order = null, holdFire = false, path = null, wp = 0, planAt = 0, wpAt = 0, ahead = 0, trip = null, finder = null, side = 1, sideUntil = 0, wander = null, scanAt = 0, fireTick = 0, turnTo = null, nade = null, lastWhy = '';
  const seen = new Map();                       // what is known of each opponent: { x, y, z, t, how }
  const log = []; const say = s => { log.push({ t: Date.now(), s }); if (log.length > 60) log.shift(); };

  function hookInput(input) {
    const update = input.update, pressed = input.pressed, down = input.down;
    input.requestLock = () => {};               // no mouse capture: nothing here comes from a mouse
    input.pressed = n => taps.has(n) || pressed.call(input, n);
    input.down = n => held.has(n) || down.call(input, n);
    input.update = function (dt) {
      update.call(input, dt);
      input.look.dx = input.look.dy = 0;        // without capture the game turns the view when the pointer is near an edge
      try { drive(input, dt); } catch (e) { if (!drive.err) { drive.err = 1; console.error('[agent] ' + (e && e.stack || e)); } }
    };
    const end = input.endFrame;
    input.endFrame = function (...a) { taps.clear(); return end && end.apply(input, a); };
  }

  const playing = () => { const g = G(); return !!(g && g.game && g.game.state === 'playing' && g.player && g.player.alive && g.player.enabled && (!M() || !M().live || M().alive)); };
  const V = (x, y, z) => new (G().THREE.Vector3)(x, y, z);

  // everyone who can be shot at: other players in a match, machines in solo
  function foes() {
    const g = G(), m = M(), out = [];
    if (m && m.live) {
      for (const R of m.players()) {
        if (!R.pr || R.away || (m.mode === 'tdm' && R.tm === m.team)) continue;
        const drop = R.crouchT * .45;
        out.push({ key: R.peer, name: R.name || R.peer, alive: R.alive, prot: R.prot, pos: R.pos, aim: [V(R.pos.x + (R.lsx || 0), R.pos.y + 1.05 - drop, R.pos.z + (R.lsz || 0)), V(R.pos.x + Math.cos(R.yaw) * R.lean * .7, R.pos.y + 1.63 - drop, R.pos.z - Math.sin(R.yaw) * R.lean * .7)], mapped: performance.now() - R.shotAt < 3000 });
      }
    } else (g.enemies.list || []).forEach((e, i) => { if (e && e.pos) { if (!e.__agentKey) e.__agentKey = e.type + '-' + (foes.n = (foes.n || 0) + 1); out.push({ key: e.__agentKey, name: e.__agentKey, alive: e.alive, pos: e.pos, aim: [V(e.pos.x, e.pos.y + (e.type === 'hound' ? .5 : 0), e.pos.z)], mapped: true }); } });
    return out;
  }
  // the ones in clear sight now, nearest first; what was seen is remembered
  function look() {
    const g = G(), eye = g.player.eye, now = performance.now(), out = [], live = new Set();
    for (const f of foes()) {
      if (!f.alive) { seen.delete(f.key); continue; }
      live.add(f.key);
      f.dist = eye.distanceTo(f.aim[0]);
      f.at = f.aim.find(p => g.physics.lineOfSight(eye, p)) || null;
      if (f.at || f.mapped) seen.set(f.key, { name: f.name, x: f.pos.x, y: f.pos.y, z: f.pos.z, t: now, how: f.at ? 'in sight' : 'on the minimap' });
      if (f.at) out.push(f);
    }
    for (const k of seen.keys()) if (!live.has(k)) seen.delete(k);
    return out.sort((a, b) => a.dist - b.dist);
  }
  const named = (list, n) => (!n || n === 'nearest' ? list[0] : list.find(f => f.name.toLowerCase().includes(n)));

  function aimAt(p) { const P = G().player, e = P.eye, dx = p.x - e.x, dy = p.y - e.y, dz = p.z - e.z; P.yaw = Math.atan2(-dx, -dz); P.pitch = Math.max(-1.5, Math.min(1.5, Math.atan2(dy, Math.hypot(dx, dz)))); }
  function moveTo(input, dx, dz) {              // a direction in the world, as the stick of a player who faces P.yaw
    const y = G().player.yaw, l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    input.move.x = dx * Math.cos(y) - dz * Math.sin(y); input.move.y = -dx * Math.sin(y) - dz * Math.cos(y);
  }
  /* The way there. The game's own path finder is flat (made for the machines, on the ground), and Maram and Area 51 have
     stairs, ramps, roofs and tunnels. So this one goes over the same boxes the player collides with: a step from one half-metre cell to the next is
     open if a player's body fits there, by the rules of its moveCapsule. Steps up are walked, up to a jump's height is jumped, a drop of up to
     4 m is taken (a longer one hurts). A search runs a few milliseconds a frame; steps already tried are remembered. */
  const CELL = .5, DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]], steps = new Map(), bad = new Map();
  let stepsAt = 0;
  const id = (i, k, y) => i + ',' + k + ',' + Math.round(y * 2);
  // the game's boxes filed by 2 m squares: its own test goes through all of them (thousands on Area 51) for every step
  let cells = null; const SQ = 2, STEP = .42, WIDE = .32, TALL = 1.8, at = (x, z) => cells.get(Math.floor(x / SQ) + ',' + Math.floor(z / SQ)) || [];
  function file() {
    cells = new Map();
    for (const b of G().physics.boxes) {
      if (b.bulletOnly) continue;
      for (let i = Math.floor((b.min.x - .4) / SQ); i <= Math.floor((b.max.x + .4) / SQ); i++) for (let k = Math.floor((b.min.z - .4) / SQ); k <= Math.floor((b.max.z + .4) / SQ); k++) { const c = i + ',' + k; if (!cells.has(c)) cells.set(c, []); cells.get(c).push(b); }
    }
  }
  const floorAt = (x, z, top) => { const W = G().consts.world; let y = x <= W.quayX ? W.groundY : W.seaY; for (const b of at(x, z)) if (x >= b.min.x && x <= b.max.x && z >= b.min.z && z <= b.max.z && b.max.y <= top && b.max.y > y) y = b.max.y; return y; };
  // does a body with its feet at y fit here? (touching a wall by 6 cm is let go: the game slides along it)
  const fits = (x, y, z, step) => { const r = WIDE - .06; for (const b of at(x, z)) { if (b.max.y <= y + step || b.min.y >= y + TALL) continue; const dx = x - Math.max(b.min.x, Math.min(b.max.x, x)), dz = z - Math.max(b.min.z, Math.min(b.max.z, z)); if (dx * dx + dz * dz < r * r) return false; } return true; };
  // can a body with its feet at y go from one spot to another next to it?
  const pass = (x, y, z, X, Z, up) => { const s = up ? STEP : .08; return fits((x + X) / 2, y, (z + Z) / 2, s) && fits(X, y, Z, s); };
  function around(n) {
    let l = steps.get(n.id); if (l) return l; l = [];
    const B = G().physics.bounds, x = n.i * CELL, z = n.k * CELL;
    for (const [di, dk] of DIRS) {
      const i = n.i + di, k = n.k + dk, X = i * CELL, Z = k * CELL, d = CELL * Math.hypot(di, dk);
      if (X < B.min.x + .5 || X > B.max.x - .5 || Z < B.min.z + .5 || Z > B.max.z - .5) continue;
      if (pass(x, n.y, z, X, Z, true)) {
        const y = floorAt(X, Z, n.y + .45); if (y > n.y - 4 && y > -.5) l.push({ i, k, y, c: d + Math.max(0, n.y - y - .5), id: id(i, k, y) });
      } else if (!di || !dk) {
        const y = floorAt(X, Z, n.y + 1.15); if (y > n.y + .4 && pass(x, n.y + 1.2, z, X, Z, false)) l.push({ i, k, y, c: d + 3, jump: true, id: id(i, k, y) });
      }
    }
    steps.set(n.id, l); return l;
  }
  function* search(from, to) {                  // A*; gives the way as a list of points, to the nearest place reached if there is no way
    const goal = { x: to.x, z: to.z }, far = n => Math.hypot(n.i * CELL - goal.x, n.k * CELL - goal.z) + (to.y === undefined ? 0 : Math.max(0, Math.abs(n.y - to.y) - 1));
    const best = new Map(), heap = [], less = (a, b) => a.f < b.f;
    const push = n => { let i = heap.push(n) - 1; while (i) { const p = (i - 1) >> 1; if (!less(n, heap[p])) break; heap[i] = heap[p]; i = p; } heap[i] = n; };
    const pop = () => { const top = heap[0], n = heap.pop(); if (heap.length) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= heap.length) break; if (c + 1 < heap.length && less(heap[c + 1], heap[c])) c++; if (!less(heap[c], n)) break; heap[i] = heap[c]; i = c; } heap[i] = n; } return top; };
    const I = Math.round(from.x / CELL), K = Math.round(from.z / CELL);
    for (let di = -1; di <= 1; di++) for (let dk = -1; dk <= 1; dk++) { const i = I + di, k = K + dk; if (!pass(from.x, from.y, from.z, i * CELL, k * CELL, true)) continue; const y = floorAt(i * CELL, k * CELL, from.y + .45); if (y < from.y - 1) continue; const n = { i, k, y, id: id(i, k, y), g: Math.hypot(i * CELL - from.x, k * CELL - from.z), up: null }; n.f = n.g + far(n); if (!best.has(n.id)) { best.set(n.id, n.g); push(n); } }
    let near = null, nd = 1e9, count = 0, t0 = performance.now();
    while (heap.length && count < 60000) {
      const n = pop(); if (n.g > best.get(n.id)) continue; count++;
      const d = far(n); if (d < nd) { nd = d; near = n; } if (d < .6) break;
      for (const m of around(n)) { const g = n.g + m.c + (bad.get(n.id + '>' + m.id) || 0); if (best.has(m.id) && best.get(m.id) <= g) continue; best.set(m.id, g); push({ i: m.i, k: m.k, y: m.y, jump: m.jump, id: m.id, g, f: g + far(m) * 1.1, up: n }); }
      if (performance.now() - t0 > 4) { yield null; t0 = performance.now(); }
    }
    const way = []; for (let n = near; n; n = n.up) way.unshift({ x: n.i * CELL, y: n.y, z: n.k * CELL, jump: !!n.jump, id: n.id });
    return Object.assign(way, { short: nd > 1.2 });
  }
  function straight(a, b) {                     // can a body walk straight from a to b?
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / .35)); let y = a.y, x = a.x, z = a.z;
    for (let i = 1; i <= n; i++) { const X = a.x + (b.x - a.x) * i / n, Z = a.z + (b.z - a.z) * i / n; if (!pass(x, y, z, X, Z, true)) return false; const g = floorAt(X, Z, y + .45); if (g < y - .6) return false; x = X; z = Z; y = g; }
    return Math.abs(y - b.y) < .5;
  }
  // one step along the way to (x, z), at height y if it is known. 'there', 'going', 'near' (as close as one can get) or 'no way'
  function walk(input, x, z, free, y) {
    const g = G(), P = g.player, t = g.time.t;
    if (Math.hypot(x - P.pos.x, z - P.pos.z) < .8 && (y === undefined || Math.abs(y - P.pos.y) < 1.5)) { path = null; return 'there'; }
    if (!cells || t - stepsAt > 60) { file(); stepsAt = t; steps.clear(); bad.clear(); }        // walls can be blown open
    if (!trip || Math.hypot(trip.x - x, trip.z - z) > 1.5) { trip = { x, z, y, fails: 0 }; finder = null; if (path) planAt = 0; }
    if (!finder && (!path || t > planAt) && P.onGround) finder = search({ x: P.pos.x, y: P.pos.y, z: P.pos.z }, trip);
    if (finder) {
      const r = finder.next();
      if (r.done) { finder = null; path = r.value.length ? r.value : null; wp = 0; planAt = t + (free ? 15 : 3); wpAt = t; ahead = 0; if (!path) return ++trip.fails > 3 ? 'no way' : 'going'; }
    }
    if (!path) return 'going';
    const flat = n => Math.hypot(n.x - P.pos.x, n.z - P.pos.z);
    while (wp < path.length - 1 && flat(path[wp]) < .45 && Math.abs(path[wp].y - P.pos.y) < 1) { wp++; wpAt = t; }
    if (wp >= path.length - 1 && flat(path[wp]) < .5) { const short = path.short; path = null; return short ? 'near' : 'there'; }
    // cut the corners of the half-metre cells: the farthest point ahead that can be walked to in a straight line
    if (t > ahead && P.onGround) { ahead = t + .15; for (let j = Math.min(path.length - 1, wp + 14); j > wp; j--) { if (path.slice(wp, j + 1).some(n => n.jump)) continue; if (straight(P.pos, path[j])) { wp = j; wpAt = t; break; } } }
    const n = path[wp], dx = n.x - P.pos.x, dz = n.z - P.pos.z;
    if (n.jump && P.onGround && flat(n) < .9) taps.add('jump');
    if (t - wpAt > 2.5) {                        // no headway: that step is not what it seemed
      const b = path[wp - 1]; if (b) bad.set(b.id + '>' + n.id, 20); wpAt = t; path = null; taps.add('jump'); if (++trip.fails > 5) { trip = null; return 'no way'; } return 'going';
    }
    if (free) { P.yaw = Math.atan2(-dx, -dz); P.pitch *= .8; input.sprint = true; }
    moveTo(input, dx, dz);
    return 'going';
  }

  function drive(input) {
    const g = G(), P = g.player, t = g.time.t;
    for (const [k, until] of held) if (t > until) held.delete(k);
    if (!playing()) { path = trip = finder = null; return; }
    input.move.x = input.move.y = 0; input.fire = input.ads = input.sprint = false; input.crouch = held.has('crouch');
    const inSight = look(), w = g.weapon, rig = w.rigs[w.current];
    if (nade) { throwing(input, t); return; }
    if (turnTo != null) { P.yaw = turnTo; P.pitch = 0; turnTo = null; }

    // who to shoot at: the one ordered, else whoever is nearest, unless told to hold
    const hunting = order && order.do === 'attack';
    let foe = hunting ? named(inSight.filter(f => !f.prot), order.who) || null : null;
    if (!foe && !holdFire && order && order.do !== 'look') foe = inSight.find(f => !f.prot) || null;
    if (!foe && !holdFire && !order) foe = inSight.find(f => !f.prot) || null;
    const blade = knifeOut(), reach = blade ? 1.6 : Math.min(rig.def.range || 300, w.current === 'shotgun' ? 14 : 200);
    if (foe) {
      aimAt(foe.at);
      input.ads = !blade && foe.dist > 10 && w.current !== 'shotgun';
      const ready = !input.ads || w.ads > .85;
      if (foe.dist <= reach && ready) input.fire = rig.def.auto && !blade ? true : (fireTick++ & 1) === 0;
    }

    if (!order) return;
    const o = order;
    if (o.do === 'goto') {
      const r = walk(input, o.x, o.z, !foe, o.y);
      if (r !== 'going') { say(r === 'there' ? `arrived at ${o.label}` : r === 'near' ? `got as close to ${o.label} as one can: ${r1(P.pos.x)} ${r1(P.pos.z)}` : `could not get to ${o.label}`); order = null; }
    } else if (o.do === 'cover') {
      const r = walk(input, o.x, o.z, !foe, o.y);
      if (r === 'there' || r === 'near') { input.crouch = true; if (!o.said) { o.said = 1; say('in cover'); } } else if (r === 'no way') { say('could not get to cover'); order = null; }
    } else if (hunting) {
      if (foe) {                                // in the fight: close in if out of reach, else keep moving across their aim
        if (foe.dist > Math.min(reach, 45)) walk(input, foe.pos.x, foe.pos.z, false, foe.pos.y);
        else { if (t > sideUntil) { side = Math.random() < .5 ? -1 : 1; sideUntil = t + .4 + Math.random() * .7; } moveTo(input, (foe.pos.z - P.pos.z) * side, -(foe.pos.x - P.pos.x) * side); }
        wander = null; return;
      }
      const last = [...seen.values()].filter(s => !o.who || o.who === 'nearest' || s.name.toLowerCase().includes(o.who)).sort((a, b) => b.t - a.t)[0];
      if (last) { const r = walk(input, last.x, last.z, true, last.y > 6 && !M().live ? undefined : last.y); if (r !== 'going') for (const [k, s] of seen) if (s === last) seen.delete(k); return; }
      if (t > scanAt) { scanAt = t + 1; places(); }
      if (!wander) wander = somewhere();
      if (!wander || walk(input, wander.x, wander.z, true, wander.y) !== 'going') wander = null;
    }
  }
  // a place to search next: of the places players come into the map, the nearest not looked at lately. All those in clear sight count as looked at
  const looked = new Map();
  function places() {
    const g = G(), P = g.player.pos; const l = (g.level.enemySpawns || []).filter(s => s && s.pos && s.type === 'ground').map((s, i) => ({ i, x: s.pos.x, y: s.pos.y, z: s.pos.z, d: Math.hypot(s.pos.x - P.x, s.pos.z - P.z) }));
    for (const s of l) if (s.d < 3 || (s.d < 40 && g.physics.lineOfSight(g.player.eye, V(s.x, s.y + 1.2, s.z)))) looked.set(s.i, g.time.t);
    return l;
  }
  function somewhere(any) {
    const g = G(), l = places();
    if (l.length) { const far = l.filter(s => s.d > 8), t = g.time.t, s = any ? far[Math.floor(Math.random() * far.length)] : far.sort((a, b) => (a.d - b.d) + 100 * ((t - (looked.get(a.i) ?? -90) > 45 ? 0 : 1) - (t - (looked.get(b.i) ?? -90) > 45 ? 0 : 1)))[0]; if (s) { looked.set(s.i, t); return { x: s.x, y: s.y, z: s.z }; } }
    for (let i = 0; i < 8; i++) { const p = g.physics.nav.randomPoint(g.player.pos, 40); if (p) return { x: p.x, z: p.z }; }
    return null;
  }

  /* a grenade: the game's own throw (19 m/s along the view plus 5 up, gravity 20: FRAG in the game), so the pitch that lands
     nearest is found by flying it. The key goes down and up as a player's would */
  const key = (type, code) => dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
  function throwing(input, t) {
    const P = G().player, n = nade; aimAt(V(n.x, P.eye.y, n.z)); P.pitch = n.pitch;
    const code = window.__SALTLINE_KB ? window.__SALTLINE_KB.code('frag') : 'KeyF';
    if (!n.t) { n.t = t; key('keydown', code); } else if (t - n.t > .25) { key('keyup', code); nade = null; say('threw a grenade'); }
  }
  function arc(x, y, z) {
    const e = G().player.eye, D = Math.hypot(x - e.x, z - e.z); let best = 0, err = 1e9;
    for (let p = -1.2; p <= 1.2; p += .02) {
      const vx = Math.cos(p) * 19, vy = Math.sin(p) * 19 + 5, tt = D / vx, h = e.y + vy * tt - 10 * tt * tt, d = Math.abs(h - y);
      if (d < err) { err = d; best = p; }
    }
    return { pitch: best, err, D };
  }

  /* ---------------------------------------------------------------- the commands */
  const place = () => { const s = window.__net && window.__net.session.kind; return s === 'public' || s === 'private' ? s : s === 'solo' ? 'solo' : ''; };
  const bagOn = () => !!(window.__SALTLINE_BAG && window.__SALTLINE_BAG.on());
  const carrying = () => (bagOn() ? window.__SALTLINE_BAG.state().slots.map(x => x.g) : ['rifle', 'pistol']);
  const knifeOut = () => bagOn() && window.__SALTLINE_BAG.state().hands.knife;
  const inGame = () => { if (!playing()) return M() && M().live ? 'You are down or between rounds. Wait a few seconds.' : 'You are not in a match. Use: join dm'; return ''; };
  const spot = (a, b) => (a !== '' && b !== '' && Number.isFinite(+a) && Number.isFinite(+b) && b !== undefined ? { x: +a, z: +b, label: `${+a} ${+b}` } : null);
  function find(a, b) {                         // a place from what was typed: coordinates, a name, ammo, random, objective
    const xy = spot(a, b); if (xy) { const B = G().physics.bounds; return xy.x < B.min.x || xy.x > B.max.x || xy.z < B.min.z || xy.z > B.max.z ? { off: `That is off the map. x goes from ${r1(B.min.x)} to ${r1(B.max.x)}, z from ${r1(B.min.z)} to ${r1(B.max.z)}.` } : xy; }
    const P = G().player.pos, near = l => l.sort((p, q) => Math.hypot(p.x - P.x, p.z - P.z) - Math.hypot(q.x - P.x, q.z - P.z))[0];
    if (a === 'random') { const s = somewhere(true); return s && { ...s, label: 'a random place' }; }
    if (a === 'ammo') { const s = near(ammoSpots().filter(s => s.there)); return s && { x: s.x, z: s.z, label: 'ammo' }; }
    if (a === 'objective') { const s = objectives()[0]; return s && { x: s.x, z: s.z, label: s.what }; }
    const k = [...seen.values()].filter(s => a === 'nearest' || s.name.toLowerCase().includes(a)), s = near(k); if (s) return { x: s.x, z: s.z, y: s.y, label: s.name };
    const mate = mates().find(m => m.name.toLowerCase().includes(a)); return mate ? { x: mate.x, z: mate.z, label: mate.name } : null;
  }
  const ammoSpots = () => ((window.__SALTLINE_GUNS && window.__SALTLINE_GUNS.ammo) || []).map(s => { const p = s.pos || s; return { x: r1(p.x), z: r1(p.z), there: !s.pile || s.pile.visible !== false }; });
  const mates = () => { const m = M(); return m && m.live && m.mode === 'tdm' ? [...m.players()].filter(R => R.pr && R.tm === m.team).map(R => ({ name: R.name, x: r1(R.pos.x), z: r1(R.pos.z), alive: R.alive, health: R.hp })) : []; };
  function objectives() {
    const g = G(), run = g.game && g.game.run; if (!run || (M() && M().live)) return [];
    const P = g.player.pos, out = (run.relays || []).filter(r => !r.cut && r.o && r.o.pos).map(r => ({ what: 'uplink', x: r1(r.o.pos.x), z: r1(r.o.pos.z) }));
    if (run.allCut && g.level.extraction && g.level.extraction.pos) out.push({ what: 'boat', x: r1(g.level.extraction.pos.x), z: r1(g.level.extraction.pos.z) });
    return out.sort((a, b) => Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z));
  }
  const newOrder = o => { order = o; path = trip = finder = null; wander = null; held.delete('crouch'); };

  const api = {
    join(mode = 'dm', ...rest) {
      mode = String(mode).toLowerCase(); if (mode === 'deathmatch') mode = 'dm'; if (mode === 'team' || mode === 'team-deathmatch') mode = 'tdm';
      if (!MODES.includes(mode)) return 'Say: join dm, join tdm or join solo';
      if (!PLACES[mode === 'solo' ? 'solo' : 'public']) return 'Agents cannot play there for now.';
      const words = rest.filter(Boolean).map(s => String(s).toLowerCase()), side = words.map(team).find(t => t >= 0), mapWord = words.find(w => team(w) < 0);
      const flat = s => s.toLowerCase().replace(/[^a-z0-9]/g, ''), map = mapWord && maps().list.find(m => flat(m.id) === flat(mapWord) || flat(m.name).includes(flat(mapWord)));
      if (mapWord && !map) return `No map "${mapWord}". Maps: ${maps().list.filter(maps().shown).map(m => m.id).join(', ')}`;
      setWant({ mode, team: side === undefined ? -1 : side });
      location.assign(`/?agent=1&play=${mode}&map=${mode === 'solo' ? 'terminal' : (map ? map.id : maps().id)}${side === undefined ? '' : '&team=' + (side ? 'blue' : 'red')}`);
      return 'Joining. The page reloads; ask for status in a few seconds.';
    },
    attack(who = 'nearest') { const no = inGame(); if (no && !(M() && M().live)) return no; newOrder({ do: 'attack', who: String(who).toLowerCase() }); return `Hunting ${who === 'nearest' ? 'the nearest opponent' : who}. This goes on until another order.`; },
    goto(a, b) { const no = inGame(); if (no) return no; const p = find(typeof a === 'string' ? a.toLowerCase() : a, b); if (!p) return `Nothing known by that name: ${a}. Try coordinates, ammo or random.`; if (p.off) return p.off; newOrder({ do: 'goto', x: p.x, y: p.y, z: p.z, label: p.label }); return `Going to ${p.label}.`; },
    look(a, b) {
      const no = inGame(); if (no) return no; const P = G().player, turn = { left: 1, right: -1, back: 1 }[a];
      if (turn) { turnTo = P.yaw + turn * (a === 'back' ? 180 : +b || 45) * Math.PI / 180; return `Turned ${a}.`; }
      const p = find(typeof a === 'string' ? a.toLowerCase() : a, b); if (!p) return `Nothing known by that name: ${a}`; if (p.off) return p.off; turnTo = Math.atan2(-(p.x - P.pos.x), -(p.z - P.pos.z)); return `Facing ${p.label}.`;
    },
    cover() {
      const no = inGame(); if (no) return no; if (!cells) file(); const g = G(), P = g.player.pos, from = [...seen.values()]; if (!from.length) return 'No opponents known, so nothing to hide from.';
      let best = null, bd = 1e9;
      for (let r = 2; r <= 24; r += 2) for (let a = 0; a < 16; a++) {
        const x = P.x + Math.cos(a * .3927) * r, z = P.z + Math.sin(a * .3927) * r; if (r >= bd) continue;
        const y = floorAt(x, z, P.y + 1.5); if (Math.abs(y - P.y) > 1.2 || !pass(x, y, z, x, z, true)) continue;
        if (from.every(s => !g.physics.lineOfSight(V(s.x, s.y + 1.6, s.z), V(x, y + 1, z)))) { best = { x, y, z }; bd = r; }
      }
      if (!best) return 'No cover found within 24 m.'; newOrder({ do: 'cover', x: best.x, y: best.y, z: best.z }); return `Taking cover ${bd} m away.`;
    },
    grenade(a = 'nearest', b) {
      const no = inGame(); if (no) return no; const p = find(typeof a === 'string' ? a.toLowerCase() : a, b); if (!p) return 'No opponent known. Give coordinates: grenade <x> <z>';
      if (p.off) return p.off; if (!cells) file(); const y = p.y !== undefined ? p.y : floorAt(p.x, p.z, G().player.pos.y + 2), s = arc(p.x, y, p.z); if (s.err > 2) return `Too far: ${Math.round(s.D)} m.`;
      nade = { x: p.x, z: p.z, pitch: s.pitch, t: 0 }; return `Throwing a grenade at ${p.label}, ${Math.round(s.D)} m away.`;
    },
    reload() { const no = inGame(); if (no) return no; taps.add('reload'); return 'Reloading.'; },
    gun(id) {
      id = String(id || '').toLowerCase(); const w = G() && G().weapon, no = inGame(); if (!w) return 'Not loaded yet.';
      const have = carrying(), all = [...new Set([...have, ...window.__SALTLINE_GUNS.list.map(g => g.id || g)])];
      if (!all.includes(id)) return `Guns: ${all.join(', ')}. You carry: ${have.join(', ')}.`;
      if (!no && have.includes(id)) { if (bagOn()) window.__SALTLINE_BAG.key(have.indexOf(id)); else w.switchTo(id); return `Switching to the ${id}.`; }
      if (id === 'knife' || id === 'pistol') return `You do not carry a ${id}.`;
      window.__SALTLINE_GUNS.pick(id); return `You get the ${id} in your next life.`;
    },
    use() { const no = inGame(); if (no) return no; taps.add('interact'); held.set('interact', G().time.t + 5); return 'Holding use for five seconds.'; },
    hold(v = 'on') { holdFire = v === true || v === 'on'; return holdFire ? 'Holding fire unless told to attack.' : 'Firing at opponents in sight.'; },
    name(...n) { const c = clean(n.join(' ')); if (!c) return 'Say: name <your name>'; ss.set(NAME, c); return `You are ${c}${TAG} from the next page load (join does one).`; },
    stop() { newOrder(null); nade = null; return 'Stopped.'; },
    leave() { setWant(null); ss.set('saltline.resume', null); location.assign('/?agent=1'); return 'Leaving.'; },
    status() {
      const g = G(), m = M(), out = { state: 'loading', map: maps() && maps().id };
      if (!g || !g.game || !m || !g.weapon) return out;
      const live = m.live, t = Date.now() % CYCLE, mine = live ? (window.__net.room() && window.__net.room().mine()) || {} : {}, w = g.weapon, P = g.player, ok = playing();
      out.state = live ? (t >= ROUND ? 'between rounds' : ok ? 'playing' : 'down') : g.game.state === 'title' ? (want ? 'joining' : 'menu') : ok ? 'playing' : g.game.state;
      if (out.state === 'menu') { out.hint = 'join dm'; if (lastWhy) out.problem = lastWhy; return out; }
      if (out.state === 'joining') { if (lastWhy) out.problem = lastWhy; return out; }
      const slot = w.rigs[w.current].slot, now = performance.now(); if (ok) look();
      const face = ((Math.atan2(-Math.sin(P.yaw), Math.cos(P.yaw)) * 180 / Math.PI) + 360) % 360;
      Object.assign(out, {
        place: place(), mode: live ? m.mode : 'solo', ...(live && m.mode === 'tdm' ? { team: m.team === 0 ? 'red' : 'blue' } : {}), ...(live && window.__net.session.code ? { room: window.__net.session.code } : {}), name: agentName,
        health: Math.round(P.health), gun: knifeOut() ? 'knife' : w.current, carrying: carrying().join(' and '), ammo: slot.ammo, reserve: Number.isFinite(slot.reserve) ? slot.reserve : 'unlimited',
        ...(live ? { kills: mine.k | 0, deaths: mine.d | 0, secondsLeft: Math.max(0, Math.round((ROUND - t) / 1000)) } : {}),
        position: { x: r1(P.pos.x), y: r1(P.pos.y), z: r1(P.pos.z) }, facingDegrees: Math.round(face),
        order: order ? order.do + (order.label ? ' ' + order.label : order.who ? ' ' + order.who : '') : 'none',
        opponents: [...seen.values()].map(s => ({ name: s.name, x: r1(s.x), z: r1(s.z), distance: Math.round(Math.hypot(s.x - P.pos.x, s.z - P.pos.z)), known: now - s.t < 400 ? s.how : `last seen ${Math.round((now - s.t) / 1000)} s ago` })).sort((a, b) => a.distance - b.distance).slice(0, 12),
        ...(live ? { playersInMatch: 1 + [...m.players()].filter(R => R.pr).length } : { objectives: objectives() }),
        ...(live && m.mode === 'tdm' ? { teammates: mates() } : {}), ammoPiles: ammoSpots(),
        events: log.splice(0).map(e => e.s),
      });
      return out;
    },
    commands: COMMANDS,
    // one typed line: 'goto 10 -4', 'attack nearest'. Gives back what the box shows
    do(line) {
      const [c, ...a] = String(line).trim().split(/[\s,]+/), cmd = { go: 'goto', kill: 'attack', hunt: 'attack', throw: 'grenade', switch: 'gun', deathmatch: 'join' }[c.toLowerCase()] || c.toLowerCase();
      if (cmd === 'help' || !cmd) return Object.entries(COMMANDS).map(([k, v]) => `${k}: ${v}`).join('\n');
      if (cmd === 'commands' || cmd === 'do' || !Object.hasOwn(api, cmd)) return `No command "${c}". Type help.`;
      if (cmd === 'goto' && a[0] === 'to') a.shift(); if (cmd === 'look' && a[0] === 'at') a.shift();
      const r = api[cmd](...a); return typeof r === 'string' ? r : text(r);
    },
  };
  function text(s) {
    const line = (k, v) => `${k}: ${v}`, out = [];
    for (const [k, v] of Object.entries(s)) {
      if (Array.isArray(v)) out.push(line(k, v.length ? '' : 'none'), ...v.map(x => '  ' + (typeof x === 'string' ? x : Object.entries(x).map(([a, b]) => `${a} ${b}`).join(', '))));
      else out.push(line(k, v && typeof v === 'object' ? Object.entries(v).map(([a, b]) => `${a} ${b}`).join(', ') : v));
    }
    return out.join('\n');
  }
  window.agent = api;

  /* ---------------------------------------------------------------- going in: presses the menus' own buttons, as a
     player would, so their checks run */
  const button = s => [...document.querySelectorAll(s)].find(b => !b.disabled && b.getClientRects().length);
  let deployed = false, joinT = 0;
  setInterval(() => {
    const g = G(), m = M(); if (!g || !m || !g.game || !window.__net) return;
    if (document.documentElement.classList.contains('net-intro')) { key('keydown', 'Space'); key('keydown', 'Space'); }   // the map's fly-over: skip it
    if (m.live) { setWantDone(); return; }
    if (!want || g.game.state !== 'title') { if (g.game.state === 'playing') setWantDone(); return; }
    const err = document.querySelector('.fe-status.err'); lastWhy = err ? err.textContent : '';
    if (!PLACES[want.room ? 'private' : want.mode === 'solo' ? 'solo' : 'public']) { lastWhy = 'Agents cannot play there for now.'; return; }
    if (want.mode === 'solo') { const b = document.querySelector('[data-act="deploy"]'); if (place() === 'solo' && b && !deployed) { deployed = true; b.click(); } return; }
    if (performance.now() - joinT < 1500) return;
    if (want.room && want.mode) { const b = button(`.fe-mode[data-mode="${want.mode}"][aria-pressed="false"]`); if (b) b.click(); }
    const pickTeam = () => { if (want.team >= 0) return want.team; const n = [0, 0]; for (const p of window.__net.room() ? window.__net.room().peers() : []) if (p.presence && p.presence.m === 'tdm' && n[p.presence.tm] !== undefined) n[p.presence.tm]++; return n[0] <= n[1] ? 0 : 1; };
    const b = button(`button[data-team="${pickTeam()}"]`) || (want.room && button('[data-act="join"]'));
    if (b) { joinT = performance.now(); b.click(); }
  }, 300);
  function setWantDone() { if (want) { setWant(null); lastWhy = ''; say('joined the match'); } }

  // the kill feed, into the events
  const told = new WeakSet();
  setInterval(() => { for (const e of document.querySelectorAll('.mp-kills > *')) if (!told.has(e)) { told.add(e); const c = [...e.querySelectorAll('i.ic')].map(i => i.className.replace(/\bic\b/, '').trim()).filter(Boolean).join(' '); say('feed: ' + [...e.childNodes].map(n => n.textContent.trim()).filter(Boolean).join(' > ') + (c ? ` (${c})` : '')); } }, 250);

  /* ---------------------------------------------------------------- the page: a text box, the answer, the status. What is
     typed must not reach the game (P pauses it, F throws a grenade), and this listener is on the page before the game's */
  let box = null, root = null;
  const mine = e => root && e.target instanceof Node && root.contains(e.target);
  for (const type of ['keydown', 'keyup', 'keypress']) addEventListener(type, e => { if (!mine(e)) return; e.stopImmediatePropagation(); if (type === 'keydown' && e.key === 'Enter') { e.preventDefault(); run(); } }, true);
  for (const type of ['mousedown', 'mouseup', 'pointerdown', 'pointerup']) addEventListener(type, e => { if (mine(e)) e.stopImmediatePropagation(); }, true);
  let answer = null;
  function run() { const v = box.value.trim(); if (!v) return; box.value = ''; answer.textContent = '> ' + v + '\n' + api.do(v); }
  function page() {
    const css = document.createElement('style');
    // the menus and the HUD stay as they are for the scripts, but unpainted: on a software renderer painting them under
    // this page cost over a processor core (measured 133% of one with them, 11% without)
    css.textContent = `#view{display:none!important}body>:not(#agent),body>:not(#agent) *{visibility:hidden!important;animation:none!important;transition:none!important;backdrop-filter:none!important}#agent{position:fixed;inset:0;z-index:2147483000;overflow:auto;background:#0b0d0f;color:#e8e4da;font:16px/1.45 ui-monospace,Menlo,Consolas,monospace;padding:24px;box-sizing:border-box}
      #agent h1{font-size:20px;margin:0 0 4px}#agent p{margin:0 0 14px;max-width:80ch}#agent a{color:#ffb347}#agent form{display:flex;gap:8px;max-width:720px}#agent input{flex:1;min-width:0;font:inherit;padding:10px;background:#15191c;color:inherit;border:1px solid #59606a}
      #agent button{font:inherit;padding:10px 18px;background:#ffb347;color:#0b0d0f;border:0;cursor:pointer}#agent pre{white-space:pre-wrap;margin:14px 0 0;max-width:100ch}#agent h2{font-size:16px;margin:20px 0 0;color:#ffb347}`;
    document.head.appendChild(css);
    const el = document.createElement('main'); el.id = 'agent';
    el.innerHTML = `<h1>Saltline: agent mode</h1><p>Type a command and press Enter. Try: <b>join dm</b>, <b>attack</b>, <b>status</b>, <b>help</b>. Guide: <a href="/agent.txt" target="_blank">/agent.txt</a>. From JavaScript: <b>agent.do('status')</b>. Leave this mode: <a href="/?agent=0">play as a person</a>.</p>
      <form><input id="agent-command" aria-label="Command" placeholder="Command" autocomplete="off" spellcheck="false"><button type="submit">Send</button></form><pre id="agent-answer" role="status"></pre><h2>Status</h2><pre id="agent-status"></pre>`;
    document.body.appendChild(el); root = el; box = el.querySelector('input'); answer = el.querySelector('#agent-answer');
    el.querySelector('form').addEventListener('submit', e => { e.preventDefault(); run(); });
    const st = el.querySelector('#agent-status');
    setInterval(() => { const keep = log.slice(), s = api.status(); log.push(...keep); s.events = keep.slice(-8).map(e => e.s); const v = text(s); if (st.textContent !== v) st.textContent = v; }, 1000);
  }
  if (document.body) page(); else addEventListener('DOMContentLoaded', page);
})();
