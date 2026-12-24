/* Agent mode: lets an AI agent play. Loaded by maps.js only on a page opened with ?agent=1 (kept for the tab until
   ?agent=0), before anything else of the game, so a normal page has none of this.

   An agent in a cloud browser has no graphics card (the game draws about one frame a second there, and its clock runs
   slow with it), no mouse capture, and seconds between one action and the next. So here the game runs without drawing,
   and the agent gives orders ("attack", "goto 10 -4") that this file carries out every frame. It moves the player only
   through the game's own input, yaw and pitch: walking, collision, guns, spread, recoil and damage are the game's.

   Two ways in, the same commands:
     window.agent.do('attack nearest')   or the methods below (agent.attack('nearest'), agent.status() ...)
     the text box on the page            for agents that can only click and type
   The commands are listed once, in COMMANDS; /agent.json, /agent.txt and /llms.txt (the same guide, at the address agents
   look for one) are made from it (scripts/agent-manifest.mjs). An agent that has just come in is given the whole guide on
   the page, until its first order; the order guide brings it back.

   An agent never knows where an opponent is unless it sees them (owner's call, 22 Dec 2026). It sees what is in front of
   it, as wide as a player's screen, with nothing in between; it remembers for a few seconds where it last saw somebody; it
   hears shots and footsteps from as far as a player does, but only roughly from where; and it feels from which side it is
   hit. It does not get the minimap's red dots. Team mates it always knows, as a player does. It aims like a person: it takes
   a moment to react, turns at a limited speed and is a little off (SKILL). All this binds the orders and the status; a
   program that reads the page's own variables can still find everybody, as in any player's browser. */
(() => {
  'use strict';
  // where agents may play. All on for now (owner's call, 22 Dec 2026); turn one off here to keep agents out of it
  const PLACES = { public: true, private: true, solo: true };

  const COMMANDS = {
    'join dm|tdm|solo [map] [red|blue]': 'Find a match and enter it. The page reloads if the map changes. In a room link you join by yourself.',
    'guide': 'The whole guide to playing, as this page shows it before your first order.',
    'status': 'Your health, ammo, score, position, the time left, opponents you see or saw a moment ago, what you hear, and what happened since the last status.',
    'attack [name|nearest]': 'Hunt: search the map, go to where somebody was seen or heard, and shoot who you see. Keeps going, also after a respawn, until another order. A name you have not seen for 15 seconds becomes nearest.',
    'goto <x> <z> | <name> | ammo | high | random | objective': 'Walk there by the shortest way (high: a roof or an upper floor you can get to), for a minute at most, and stay 15 seconds. At ammo you restock. Shoots at opponents met on the way unless hold is on.',
    'look <name> | <x> <z> | left|right|back [degrees]': 'Turn to face something. You only see what is in front of you.',
    'play hardcore|mid|steady|own': 'How you play when you give no order. hardcore: keep moving, hunt and push. steady: hold a good spot for a short while, peek, take high ground, throw frags at who hides, then move on. mid: in between, a short hold and then a hunt, in turns. own, or never sent: you begin with one at random and change it by yourself as the match goes. Change it any time.',
    'camp [high|here]': 'Go to a good spot, or a high one, or stay here, and hold it: watch, peek and shoot from there. For 10 to 18 seconds, then you move on.',
    'peek [left|right]': 'Lean out round a corner for two seconds and back. The events say who you saw.',
    'cover': 'Go to the nearest place out of sight of the opponents you know of, and crouch there for 15 seconds.',
    'grenade [name|nearest] | <x> <z>': 'Throw a frag there (up to about 30 m): over a wall, into a room, at somebody who hides. You also throw one now and then by yourself. Keep 8 m away from it.',
    'reload': 'Reload the gun in your hands.',
    'gun rifle|shotgun|sniper|knife|pistol': 'Switch to it if you carry it, else you get it in your next life. Each is played its own way, and so do you: the shotgun close up (under 10 m), the sniper from afar (25 to 70 m), the rifle in between. In a match you carry a gun and a knife; the pistol is for solo.',
    'use': 'Stand still and hold the use key for five seconds (solo: cut an uplink you stand next to).',
    'hold on|off': 'On: never shoot unless told to attack.',
    'name <name>': 'Your name, shown to everyone with [AI] after it. Taken when the page next loads.',
    'stop': 'Stand still and do not shoot, until another order.',
    'leave': 'Leave the match.',
  };
  /* A mind of its own (his, 24 Dec 2026): an agent nobody told how to play begins a round with a way picked at random, and
     thinks again as the match goes. It goes by what any player goes by: the scoreboard, the clock, its gun, how its last
     lives went and whether it meets anybody. Each of these makes a way more or less likely, and then it draws, so nobody can
     count on what it does next. No now: the first pick, all three alike. behind: kills behind the best other player (or the
     other team), less than 0 when ahead; downs and kills: since it plays this way; quiet: seconds without seeing anybody;
     left: seconds of the round. Gives back the way and what spoke for it most */
  const WAYS = ['hardcore', 'mid', 'steady'];
  function think({ now, gun, behind = 0, downs = 0, kills = 0, quiet = 0, left = 300 } = {}) {
    const w = { hardcore: 1, mid: 1, steady: 1 }, why = {}, top = {};
    const lean = (way, by, because) => { w[way] *= by; if (by > (top[way] || 1.25)) { top[way] = by; why[way] = because; } };
    if (now) {
      const away = WAYS.filter(k => k !== now);
      lean(now, 1.25);
      if (left > 75 && left < 225) lean('mid', 1.5, 'the middle of the match');
      if (gun === 'sniper') lean('steady', 1.5, 'a sniper likes to wait'); if (gun === 'shotgun') lean('hardcore', 1.5, 'a shotgun wants to be close');
      if (behind >= 2) { const s = `${behind} kills behind`; lean('hardcore', 1 + Math.min(behind, 6) / 2, s); lean('mid', 1.4, s); if (left < 75) lean('hardcore', 2, s + ' and little time left'); }
      if (behind <= -2) { const s = `${-behind} kills ahead`; lean('steady', left < 75 ? 4 : 2.5, s); lean('mid', 1.4, s); }
      if (downs >= 2 && downs > kills) { lean(now, .2); for (const k of away) lean(k, 1.3, `went down ${downs} times playing ${now}`); }
      else if (kills >= 2 && kills > downs) lean(now, 2.5, 'it works');
      if (quiet > 40) { lean('hardcore', 2, 'nobody met for a while'); lean('mid', 1.6, 'nobody met for a while'); }
    }
    let r = Math.random() * (w.hardcore + w.mid + w.steady), way = 'steady'; for (const k of WAYS) { r -= w[k]; if (r < 0) { way = k; break; } }
    return { way, why: now ? why[way] || (way === now ? 'no reason to change' : 'for a change') : 'picked at random' };
  }
  if (typeof document === 'undefined') { globalThis.__AGENT_COMMANDS = COMMANDS; globalThis.__AGENT_PLACES = PLACES; globalThis.__AGENT_THINK = think; return; } // read by scripts/agent-manifest.mjs

  const TAG = ' [AI]', NAME = 'saltline.agent.name', WANT = 'saltline.agent.want', ORDER = 'saltline.agent.order', READ = 'saltline.agent.read', GAME_NAME = 'saltline.mp.name', CYCLE = 310000, ROUND = 300000;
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

  // no voice chat: an agent has no use for it, and opening the sound device for it could stop the page for seconds. net.js takes
  // this for a browser that has none
  try { Object.defineProperty(window, 'RTCPeerConnection', { configurable: true, value: undefined }); } catch { /* voice stays */ }

  /* ---------------------------------------------------------------- no drawing. The boot runs before the game makes
     its renderer, so each part is changed the moment the game sets it */
  const onSet = (o, key, fn) => { let v = o[key]; Object.defineProperty(o, key, { configurable: true, enumerable: true, get: () => v, set(x) { v = x; if (x) fn(x); } }); if (v) fn(v); };
  const nothing = async () => {};
  window.__SALTLINE_AGENT_BOOT = g => {
    g.params.noaudio = '1';
    if (window.__SALTLINE_PERF) Object.assign(window.__SALTLINE_PERF, { warm: nothing, warmGun: nothing, match: nothing, adapt() {} });
    // reading a picture back waits for all the drawing asked for so far: the turning guns on the card shown when down (guns.js) do it
    // every frame, and without a graphics card that stopped the page for up to ten seconds
    onSet(g, 'renderer', r => { r.render = r.compile = r.clear = r.initTexture = r.readRenderTargetPixels = () => {}; r.compileAsync = nothing; });
    onSet(g, 'render', r => { r.frame = () => { g.camera.updateMatrixWorld(); }; });
    onSet(g, 'input', hookInput);
  };

  /* ---------------------------------------------------------------- how well an agent sees, hears and aims: about as an
     ordinary player. Angles in radians, times in seconds of the game's clock */
  const DEG = Math.PI / 180;
  const SKILL = {
    wide: 53 * DEG, high: 37 * DEG, far: 120,       // what it sees to either side, up and down (the game shows 74 degrees up and down, 107 across on a wide screen), and how far
    look: .1,                                       // it looks ten times a second
    react: [.28, .48], again: .8,                   // from seeing somebody to the first shot; out of sight for longer than `again`, it has to react anew
    turn: 5, tilt: 3.5, ease: 13,                   // the fastest it turns (radians a second), and how it slows down as it gets there
    miss: 8 * DEG, steady: 2.7 * DEG, settle: 1.4, // how far off it aims at first and once settled, and how fast it settles (23 Dec, his: "they are too strong"; it was 5, 1.4 and .9)
    near: .12, follow: .1,                          // and further off up close (metres), and the faster they cross its view (seconds of that movement): somebody running is harder to hit
    memory: 8,                                      // how long it remembers where somebody was
    shots: 90, run: 26, walk: 18, crouch: 6,        // how far it hears (the steps: the game's own distances)
    ear: 14 * DEG, guess: [.75, 1.3],               // how far off it hears the direction, and the distance
  };
  /* How each gun is played (23 Dec, his: "snipers are for distance, the shotgun is for close range, the rifle balances between
     them"). It goes by the gun in its hands. Metres: near, it backs away from anybody closer; far, it closes in on anybody
     further; reach, it shoots no further than that; sights, it aims down them from there on. pause: seconds between the shots
     of a gun that is not automatic. still: it stops to shoot and shifts after each shot. hand: how much steadier the scope makes
     its aim, from `near` on. watch: with nobody in sight, it watches a place where somebody was seen or heard from afar for so
     many seconds, instead of walking up to it. No gun may kill faster than the rifle at the distance it likes */
  const STYLE = {
    rifle: { near: 6, far: 45, reach: 200, sights: 10, pause: [.17, .26], text: 'middle range, about 10 to 45 m: it keeps moving and fires in bursts' },
    shotgun: { near: 2.5, far: 5, reach: 14, sights: 1e9, pause: [.45, .7], text: 'close range, under 10 m: it runs in close before it shoots, so go round corners and through houses, not over open ground' },
    sniper: { near: 20, far: 70, reach: 200, sights: 0, pause: [1.7, 2.5], still: true, hand: .4, watch: 7, text: 'long range, about 25 to 70 m: it stands still to shoot, watches from afar and backs away from anybody close. One hit kills' },
    knife: { near: 0, far: 1.6, reach: 1.6, sights: 1e9, pause: [.17, .26], text: 'arm\'s length: get behind them' },
  };
  STYLE.pistol = { ...STYLE.rifle, text: 'short to middle range, up to about 25 m' };
  const styleOf = id => STYLE[id] || STYLE.rifle, style = () => styleOf(knifeOut() ? 'knife' : G().weapon.current);
  const STAY = 15, TRIP = 60, LOST = 15;            // seconds: at a place it was sent to; on the way to it; without seeing the one it was told to attack

  /* ---------------------------------------------------------------- driving the player, once a frame */
  const taps = new Set(), held = new Map();     // keys pressed for one frame; keys held until a game time
  let order = null, holdFire = false, pace = '', path = null, wp = 0, planAt = 0, wpAt = 0, wpD = 1e9, ahead = 0, trip = null, finder = null, wander = null, nade = null, lastWhy = '';
  let clock = 0, scanAt = 0, placeAt = 0;       // clock: seconds this page has been in play, so an order does not run out while down
  let view = null, off = 9, go = null, heading = null;                    // where to look, how far the view is from it, where to walk (world), and the way the path goes
  let target = null, trigger = { on: false, t: 0 }, step = { t: 0 }, lead = null, gaze = null, alert = null, sweep = null, glance = null, glanceAt = 0, reloadAt = 0, restock = null, ammoAt = 0;
  const contacts = new Map(), ears = new Map(), shotsHeard = new Map(), heard = [];     // contacts: who is or was in sight { name, x, y, z, t, vis, since, react }; heard: { what, x, z, t }
  const log = []; const say = s => { log.push({ t: Date.now(), s }); if (log.length > 60) log.shift(); };
  const rnd = (a, b) => a + Math.random() * (b - a), clamp = (v, a, b) => Math.max(a, Math.min(b, v)), wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

  // the order is kept for the tab, as a reload or a change of map loads the page again. A link opened anew starts afresh, but for an attack
  const keepOrder = () => ss.set(ORDER, order || holdFire || pace ? JSON.stringify({ order: order && { do: order.do, who: order.who, x: order.x, y: order.y, z: order.z, label: order.label, ammo: order.ammo, high: order.high, map: order.map }, hold: holdFire, pace }) : null);
  try {
    const k = JSON.parse(ss.get(ORDER) || 'null'), nav = performance.getEntriesByType('navigation')[0], anew = qs.get('agent') === '1' && !(nav && nav.type === 'reload');
    if (k) { holdFire = !!k.hold; if (WAYS.includes(k.pace)) pace = k.pace; if (k.order && k.order.do !== 'use' && (!anew || k.order.do === 'attack')) order = { ...k.order, at: 0 }; }
  } catch { /* none kept */ }

  function hookInput(input) {
    const update = input.update, pressed = input.pressed, down = input.down;
    input.requestLock = () => {};               // no mouse capture: nothing here comes from a mouse
    input.pressed = n => taps.has(n) || pressed.call(input, n);
    input.down = n => held.has(n) || down.call(input, n);
    input.update = function (dt) {
      update.call(input, dt);
      input.look.dx = input.look.dy = 0;        // without capture the game turns the view when the pointer is near an edge
      beat(); try { drive(input, dt); } catch (e) { const w = String(e && e.message || e); if (drive.err !== w) { drive.err = w; say('fault in the agent page: ' + w); console.error('[agent] ' + (e && e.stack || e)); } }
    };
    const end = input.endFrame;
    input.endFrame = function (...a) { taps.clear(); return end && end.apply(input, a); };
  }

  // how many frames a second the page gets: an agent in a browser that slows or freezes the tab can read it in its status
  const pulse = { n: 0, t: performance.now(), fps: 0, last: 0 };
  function beat() { const now = performance.now(); pulse.last = now; pulse.n++; if (now - pulse.t > 2000) { pulse.fps = Math.round(pulse.n * 1000 / (now - pulse.t)); pulse.n = 0; pulse.t = now; } }

  const playing = () => { const g = G(); return !!(g && g.game && g.game.state === 'playing' && g.player && g.player.alive && g.player.enabled && (!M() || !M().live || M().alive)); };
  const V = (x, y, z) => new (G().THREE.Vector3)(x, y, z);

  // everyone who can be shot at: other players in a match, machines in solo. Only scan(), listen() and pick() read this: nothing else may know where they are
  const machine = e => e.__agentKey || (e.__agentKey = e.type + '-' + (machine.n = (machine.n || 0) + 1));
  function foes() {
    const g = G(), m = M(), out = [];
    if (m && m.live) {
      for (const R of m.players()) {
        if (!R.pr || R.away || (m.mode === 'tdm' && R.tm === m.team)) continue;
        const drop = R.crouchT * .45;
        out.push({ key: R.peer, name: R.name || R.peer, alive: R.alive, prot: R.prot, pos: R.pos, shot: R.shotAt, step: R.speed > .5 && R.speed < 9 && !R.air ? (R.crouch ? SKILL.crouch : R.speed > 4.6 ? SKILL.run : SKILL.walk) : 0,
          aim: [V(R.pos.x + (R.lsx || 0), R.pos.y + 1.05 - drop, R.pos.z + (R.lsz || 0)), V(R.pos.x + Math.cos(R.yaw) * R.lean * .7, R.pos.y + 1.63 - drop, R.pos.z - Math.sin(R.yaw) * R.lean * .7)] });
      }
    } else for (const e of g.enemies.list || []) if (e && e.pos) out.push({ key: machine(e), name: machine(e), alive: e.alive, pos: e.pos, shot: 0, step: 0, aim: [V(e.pos.x, e.pos.y + (e.type === 'hound' ? .5 : 0), e.pos.z)] });   // (what machines sound like comes from the game's events: wire())
    return out;
  }
  const bearing = (x, z) => { const e = G().player.eye; return Math.atan2(-(x - e.x), -(z - e.z)); };
  const angles = p => { const e = G().player.eye; return { yaw: bearing(p.x, p.z), pitch: clamp(Math.atan2(p.y - e.y, Math.hypot(p.x - e.x, p.z - e.z)), -1.5, 1.5) }; };
  const inView = p => { const P = G().player, a = angles(p); return P.eye.distanceTo(p) < SKILL.far && Math.abs(wrap(a.yaw - P.yaw)) < SKILL.wide && Math.abs(a.pitch - P.pitch) < SKILL.high; };
  const sees = f => f.aim.find(p => inView(p) && G().physics.lineOfSight(G().player.eye, p)) || null;     // the part of them in sight: the chest, else the head

  // a look round: who is in sight, who went out of it, who can be heard
  function scan(t) {
    const here = new Set();
    for (const f of foes()) {
      if (!f.alive) continue;
      here.add(f.key); const c = contacts.get(f.key);
      if (sees(f)) {
        const back = c && t - c.t < SKILL.again;
        contacts.set(f.key, { name: f.name, x: f.pos.x, y: f.pos.y, z: f.pos.z, t, vis: true, since: back ? c.since : t, react: back ? c.react : rnd(...SKILL.react) });
      } else { if (c) c.vis = false; listen(f, t); }
      shotsHeard.set(f.key, f.shot);
    }
    for (const [k, c] of contacts) if (!here.has(k) || (!c.vis && t - c.t > SKILL.memory)) contacts.delete(k);
    while (heard.length && t - heard[heard.length - 1].t > 10) heard.pop();
  }
  function listen(f, t) {
    const d = G().player.eye.distanceTo(f.pos), fired = f.shot !== shotsHeard.get(f.key) && performance.now() - f.shot < 400;
    if (fired && d < SKILL.shots) noise(f.key, 'shots', f.pos, t); else if (d < f.step) noise(f.key, 'footsteps', f.pos, t);
  }
  /* A noise: roughly from where, and not from whom. How far off the ear is stays the same for as long as somebody keeps making noise
     (their mean would give the place away), and the place is told every three seconds at most, so it does not follow them */
  function noise(key, what, pos, t) {
    let e = ears.get(key); if (!e || t - e.t > 10) ears.set(key, e = { ang: rnd(-SKILL.ear, SKILL.ear), mul: rnd(...SKILL.guess), told: -9 });
    e.t = t; if (t - e.told < 3) return; e.told = t;
    const P = G().player.pos, dx = pos.x - P.x, dz = pos.z - P.z, d = Math.max(4, Math.hypot(dx, dz) * e.mul), a = Math.atan2(dz, dx) + e.ang, n = { what, x: P.x + Math.cos(a) * d, z: P.z + Math.sin(a) * d, t };
    heard.unshift(n); if (heard.length > 6) heard.pop();
    if (d < 40 && !target) alert = { yaw: bearing(n.x, n.z), from: t + rnd(.2, .4), until: t + 1.4 };
  }
  // what the game tells every player: from which side a hit came (its arc on the screen), and the machines' shots and steps
  function wire(g) {
    const own = window.__SALTLINE_PEEK; window.__SALTLINE_PEEK = G => leaning || (own ? own(G) : 0);      // (net.js has set its own long before a match)
    wire.done = true; const t = () => g.time.t, unseen = e => e && e.enemy && e.pos && playing() && !M().live && !(contacts.get(machine(e.enemy)) || {}).vis;
    g.events.on('player:hit', e => { if (e && playing() && !target) hurt = true; if (e && e.fromPos && playing() && !target) alert = { yaw: bearing(e.fromPos.x, e.fromPos.z) + rnd(-.2, .2), from: t() + rnd(.15, .3), until: t() + 1.6 }; });
    g.events.on('enemy:fire', e => { if (unseen(e) && g.player.eye.distanceTo(e.pos) < SKILL.shots) noise(machine(e.enemy), 'shots', e.pos, t()); });
    g.events.on('enemy:step', e => { if (unseen(e) && g.player.eye.distanceTo(e.pos) < SKILL.walk) noise(machine(e.enemy), 'footsteps', e.pos, t()); });
  }

  // who to fight: the one ordered if in sight, else the one already being fought, unless somebody else is far closer
  const called = (c, who) => !who || who === 'nearest' || c.name.toLowerCase().includes(who);
  function pick(t, who) {
    const g = G(), eye = g.player.eye, l = [];
    for (const f of foes()) { const c = contacts.get(f.key); if (!f.alive || f.prot || !c || !c.vis) continue; f.at = sees(f); if (!f.at) { c.vis = false; continue; } f.c = c; f.dist = eye.distanceTo(f.aim[0]); l.push(f); }
    l.sort((a, b) => a.dist - b.dist);
    const now = target && l.find(f => f.key === target.key), named = who && who !== 'nearest' && l.find(f => called(f, who));
    let f = named || l[0]; if (!f) return null;
    if (now && !named && f !== now && !(f.dist < now.dist * .5 && now.dist - f.dist > 4)) f = now;
    if (!target || target.key !== f.key) target = { key: f.key, t0: t, ex: 0, ey: 0, tx: 0, ty: 0, next: 0 };
    Object.assign(f.c, { x: f.pos.x, y: f.pos.y, z: f.pos.z, t }); target.at = f.at; target.t = t;
    return f;
  }
  const bell = () => (Math.random() + Math.random() + Math.random() - 1.5) * 1.6;       // about a normal spread of 1 (0.8)
  // where the hand holds the gun: near them, further off at first, never still
  function aim(p, t, dt) {
    const T = target, a = angles(p);
    if (dt > 0) { const v = T.was === undefined ? 0 : clamp(wrap(a.yaw - T.was) / dt, -3, 3), e = 1 - Math.exp(-dt * 6); T.cross = (T.cross || 0) + (Math.abs(v) - (T.cross || 0)) * e; T.rate = (T.rate || 0) + (v - (T.rate || 0)) * e; T.was = a.yaw; }
    let s = SKILL.steady + (SKILL.miss - SKILL.steady) * Math.exp(-(t - T.t0) / SKILL.settle) + SKILL.near / Math.max(2, G().player.eye.distanceTo(p)) + SKILL.follow * (T.cross || 0);
    const S = style(), scoped = S.hand && G().weapon.ads > .85 && G().player.eye.distanceTo(p) > S.near; if (scoped) s *= S.hand;
    if (t > T.next) { T.next = t + rnd(.16, .3); T.tx = bell() * s; T.ty = bell() * s * .7; }
    const k = T.set ? 1 - Math.exp(-dt * 8) : 1; T.set = true; T.ex += (T.tx - T.ex) * k; T.ey += (T.ty - T.ey) * k;
    return { yaw: a.yaw + T.ex + (scoped ? T.rate / SKILL.ease : 0), pitch: a.pitch + T.ey };      // (the view trails what it follows by 1 / ease of a second: through a scope it leads a runner by that)
  }
  // the view goes to where it is wanted, no faster than a hand turns it. This is the only place that turns the player
  function turn(dt) {
    const P = G().player; if (!view) { off = 9; return; }
    const k = 1 - Math.exp(-dt * SKILL.ease), dy = wrap(view.yaw - P.yaw), dp = clamp(view.pitch, -1.5, 1.5) - P.pitch;
    const y = clamp(dy * k, -SKILL.turn * dt, SKILL.turn * dt), p = clamp(dp * k, -SKILL.tilt * dt, SKILL.tilt * dt);
    P.yaw += y; P.pitch += p; off = Math.hypot((dy - y) * Math.cos(P.pitch), dp - p);
  }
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
  const fits = (x, y, z, step, r = WIDE - .06) => { for (const b of at(x, z)) { if (b.max.y <= y + step || b.min.y >= y + TALL) continue; const dx = x - Math.max(b.min.x, Math.min(b.max.x, x)), dz = z - Math.max(b.min.z, Math.min(b.max.z, z)); if (dx * dx + dz * dz < r * r) return false; } return true; };
  // can a body with its feet at y go from one spot to another next to it?
  const pass = (x, y, z, X, Z, up) => { const s = up ? STEP : .08; return fits((x + X) / 2, y, (z + Z) / 2, s) && fits(X, y, Z, s); };
  /* Up a flight of stairs, tread by tread, as the game takes it: half a metre at once is two treads of 25 cm, more than a step.
     The feet stand on the highest tread under any part of the body. Gives the height it ends at, or null */
  const footing = (x, z, y) => { let f = floorAt(x, z, y + STEP); for (const b of at(x, z)) { if (b.max.y > y + STEP || b.max.y <= f) continue; const dx = x - Math.max(b.min.x, Math.min(b.max.x, x)), dz = z - Math.max(b.min.z, Math.min(b.max.z, z)); if (dx * dx + dz * dz < .0676) f = b.max.y; } return f; };
  function climb(x, y, z, X, Z) {
    if (floorAt(X, Z, y + .95) < y + .2) return null;
    const n = Math.ceil(Math.hypot(X - x, Z - z) / .12); let h = y;
    for (let i = 0; i <= n; i++) { const a = x + (X - x) * i / n, c = z + (Z - z) * i / n; h = footing(a, c, h); if (!fits(a, h, c, .02)) return null; }
    const f = floorAt(X, Z, h + .02); return f > y + .1 ? f : null;
  }
  function around(n, keep = true) {
    let l = steps.get(n.id); if (l) return l; l = [];
    const B = G().physics.bounds, x = n.i * CELL, z = n.k * CELL;
    for (const [di, dk] of DIRS) {
      const i = n.i + di, k = n.k + dk, X = i * CELL, Z = k * CELL, d = CELL * Math.hypot(di, dk);
      if (X < B.min.x + .5 || X > B.max.x - .5 || Z < B.min.z + .5 || Z > B.max.z - .5) continue;
      if (pass(x, n.y, z, X, Z, true)) {
        const y = floorAt(X, Z, n.y + .45); if (y > n.y - 4 && y > -.5) l.push({ i, k, y, c: d + Math.max(0, n.y - y - .5), id: id(i, k, y) });
        continue;
      }
      const up = climb(x, n.y, z, X, Z); if (up !== null) { l.push({ i, k, y: up, c: d + .3, id: id(i, k, up) }); continue; }
      if (!di || !dk) {
        const y = floorAt(X, Z, n.y + 1.15); if (y > n.y + .4 && pass(x, n.y + 1.2, z, X, Z, false)) l.push({ i, k, y, c: d + 3, jump: true, id: id(i, k, y) });
      }
    }
    if (keep) steps.set(n.id, l); return l;
  }
  // a point of the way, moved over by up to 18 cm so that the whole body goes by a rail or a door post with room to spare
  function clearOf(x, y, z) {
    if (fits(x, y, z, .7, WIDE + .03)) return { x, z };
    for (const r of [.06, .12, .18]) for (const [i, k] of DIRS) { const l = r / Math.hypot(i, k), X = x + i * l, Z = z + k * l; if (fits(X, y, Z, .7, WIDE + .03)) return { x: X, z: Z }; }
    return { x, z };
  }
  function* search(from, to) {                  // A*; gives the way as a list of points, to the nearest place reached if there is no way
    const goal = { x: to.x, z: to.z }, far = n => Math.hypot(n.i * CELL - goal.x, n.k * CELL - goal.z) + (to.y === undefined ? 0 : Math.max(0, Math.abs(n.y - to.y) - 1));
    const best = new Map(), heap = [], less = (a, b) => a.f < b.f;
    const push = n => { let i = heap.push(n) - 1; while (i) { const p = (i - 1) >> 1; if (!less(n, heap[p])) break; heap[i] = heap[p]; i = p; } heap[i] = n; };
    const pop = () => { const top = heap[0], n = heap.pop(); if (heap.length) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= heap.length) break; if (c + 1 < heap.length && less(heap[c + 1], heap[c])) c++; if (!less(heap[c], n)) break; heap[i] = heap[c]; i = c; } heap[i] = n; } return top; };
    const I = Math.round(from.x / CELL), K = Math.round(from.z / CELL);
    // where it can start: a cell beside it, or down to one, as off a narrow top every way is a drop
    for (let di = -1; di <= 1; di++) for (let dk = -1; dk <= 1; dk++) { const i = I + di, k = K + dk; if (!pass(from.x, from.y, from.z, i * CELL, k * CELL, true)) continue; const y = floorAt(i * CELL, k * CELL, from.y + .45); if (y < from.y - 4) continue; const n = { i, k, y, id: id(i, k, y), g: Math.hypot(i * CELL - from.x, k * CELL - from.z) + Math.max(0, from.y - y - .5), up: null }; n.f = n.g + far(n); if (!best.has(n.id)) { best.set(n.id, n.g); push(n); } }
    let near = null, nd = 1e9, count = 0, t0 = performance.now();
    while (heap.length && count < 60000) {
      const n = pop(); if (n.g > best.get(n.id)) continue; count++;
      const d = far(n); if (d < nd) { nd = d; near = n; } if (d < .6) break;
      for (const m of around(n)) { const g = n.g + m.c + (bad.get(n.id + '>' + m.id) || 0); if (best.has(m.id) && best.get(m.id) <= g) continue; best.set(m.id, g); push({ i: m.i, k: m.k, y: m.y, jump: m.jump, id: m.id, g, f: g + far(m) * 1.1, up: n }); }
      if (performance.now() - t0 > 4) { yield null; t0 = performance.now(); }
    }
    const way = []; for (let n = near; n; n = n.up) way.unshift({ ...clearOf(n.i * CELL, n.y, n.k * CELL), y: n.y, jump: !!n.jump, id: n.id });
    return Object.assign(way, { short: nd > 1.2 });
  }
  function straight(a, b) {                     // can a body walk straight from a to b?
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / .35)); let y = a.y, x = a.x, z = a.z;
    for (let i = 1; i <= n; i++) { const X = a.x + (b.x - a.x) * i / n, Z = a.z + (b.z - a.z) * i / n; if (!pass(x, y, z, X, Z, true)) return false; const g = floorAt(X, Z, y + .45); if (g < y - .6) return false; x = X; z = Z; y = g; }
    return Math.abs(y - b.y) < .5;
  }
  // can a body walk this far that way from where it stands?
  const clear = (dx, dz, far) => { const p = G().player.pos, l = Math.hypot(dx, dz) || 1, x = p.x + dx / l * far, z = p.z + dz / l * far; return straight(p, { x, y: floorAt(x, z, p.y + .45), z }); };
  // until the first way is found: off towards the goal, or beside it, where the ground is clear
  function meanwhile(x, z) {
    const p = G().player.pos, a = Math.atan2(z - p.z, x - p.x);
    for (const d of [0, .6, -.6, 1.2, -1.2, 1.9, -1.9]) { const dx = Math.cos(a + d), dz = Math.sin(a + d); if (clear(dx, dz, 1.2)) { go = { x: dx, z: dz }; heading = Math.atan2(-dx, -dz); return; } }
  }
  // the nearest place to (x, z) where a body fits: a noise is only roughly heard, and may come out inside a wall
  function room(x, z) {
    const B = G().physics.bounds, top = G().player.pos.y + 1.5;
    for (let r = 0; r <= 6; r += 1.5) for (let a = 0; a < (r ? 8 : 1); a++) { const X = clamp(x + Math.cos(a * .785) * r, B.min.x + 1, B.max.x - 1), Z = clamp(z + Math.sin(a * .785) * r, B.min.z + 1, B.max.z - 1); if (fits(X, floorAt(X, Z, top), Z, .08)) return { x: X, z: Z }; }
    return null;
  }
  // one step along the way to (x, z), at height y if it is known. 'there', 'going', 'near' (as close as one can get) or 'no way'
  function walk(input, x, z, free, y) {
    const g = G(), P = g.player, t = g.time.t;
    if (Math.hypot(x - P.pos.x, z - P.pos.z) < .8 && (y === undefined || Math.abs(y - P.pos.y) < 1.5)) { path = null; return 'there'; }
    if (!cells || t - stepsAt > 60) { file(); stepsAt = t; steps.clear(); bad.clear(); }        // walls can be blown open
    // the goal moved: a search under way is finished first if it is still roughly right (starting it over each time, it never ended and the player stood still)
    const gone = trip ? Math.hypot(trip.x - x, trip.z - z) : 1e9;
    if (gone > 1.5 && !(finder && gone < 15)) { trip = { x, z, y, fails: trip && gone < 15 ? trip.fails : 0 }; finder = null; planAt = 0; }
    if (!finder && (!path || t > planAt) && P.onGround) finder = search({ x: P.pos.x, y: P.pos.y, z: P.pos.z }, trip);
    if (finder) {
      const r = finder.next();
      if (r.done) { finder = null; path = r.value.length ? r.value : null; wp = 0; planAt = t + (free ? 15 : 3); wpAt = t; wpD = 1e9; ahead = 0; if (!path) return ++trip.fails > 3 ? 'no way' : 'going'; }
    }
    if (!path) { meanwhile(x, z); return 'going'; }
    const flat = n => Math.hypot(n.x - P.pos.x, n.z - P.pos.z);
    while (wp < path.length - 1 && flat(path[wp]) < .45 && Math.abs(path[wp].y - P.pos.y) < 1) { wp++; wpAt = t; wpD = 1e9; }
    if (wp >= path.length - 1 && flat(path[wp]) < .5 && P.pos.y - path[wp].y < 1.2) { const short = path.short; path = null; return gone > 1.5 ? 'going' : short ? 'near' : 'there'; }
    // cut the corners of the half-metre cells: the farthest point ahead that can be walked to in a straight line
    if (t > ahead && P.onGround) { ahead = t + .15; for (let j = Math.min(path.length - 1, wp + 14); j > wp; j--) { if (path.slice(wp, j + 1).some(n => n.jump)) continue; if (straight(P.pos, path[j])) { wp = j; wpD = 1e9; break; } } }
    const n = path[wp], dx = n.x - P.pos.x, dz = n.z - P.pos.z;
    if (n.jump && P.onGround && flat(n) < .9) taps.add('jump');
    if (flat(n) < wpD - .25) { wpD = flat(n); wpAt = t; }
    if (t - wpAt > 1.6) {                        // no headway: that step is not what it seemed
      const b = path[wp - 1]; if (b) bad.set(b.id + '>' + n.id, 20 + (bad.get(b.id + '>' + n.id) || 0)); wpAt = t; wpD = 1e9; path = null; taps.add('jump'); if (++trip.fails > 5) { trip = null; return 'no way'; } return 'going';
    }
    if (free) { heading = Math.atan2(-dx, -dz); input.sprint = true; }
    go = { x: dx, z: dz };
    return 'going';
  }

  function drive(input, dt) {
    const g = G(), P = g.player, t = g.time.t;
    if (!wire.done) wire(g);
    for (const [k, until] of held) if (t > until) held.delete(k);
    if (!playing()) { rest(); return; }
    clock += dt; if (!cells) { file(); stepsAt = t; }
    input.move.x = input.move.y = 0; input.fire = input.ads = input.sprint = false; input.crouch = held.has('crouch');
    view = go = heading = null; leaning = 0;
    if (t > scanAt) { scanAt = t + SKILL.look; scan(t); }
    expire();
    const o = order, w = g.weapon, rig = w.rigs[w.current], blade = knifeOut(), S = style(), reach = Math.min(rig.def.range || 300, S.reach);
    if (M().live && surveyed !== 'all' && P.onGround || survey) { survey ||= (surveyed = 'part', overlook()); if (survey.next().done) { survey = null; surveyed = 'all'; } }
    if (nade && nade.own && !nade.t && [...contacts.values()].some(c => c.vis)) nade = null;      // they came back into sight: the gun is quicker
    if (nade) { leaning = nade.lean || 0; throwing(t); turn(dt); return; }
    rethink();

    const armed = o && o.do === 'attack' ? true : !holdFire && !(o && (o.do === 'stop' || o.do === 'use'));
    const foe = armed ? pick(t, o && o.who) : null;
    if (!foe && target && t - target.t > .5) target = null;
    if (foe && restock) { restock = letGo(restock); ammoAt = t + 3; }              // a fight first; the way to the ammo is taken up again after it

    if (restock) restocking(t);
    else if (o ? o.do === 'camp' : waits(t, foe)) steady(input, t, foe, S, o);
    else if (!o || o.do === 'attack') hunt(input, t, foe, o, S);
    else if (o.do === 'goto' || o.do === 'cover') {
      if (o.stay) { if (o.do === 'cover') input.crouch = true; else if (!sweep && t > glanceAt) { glanceAt = t + rnd(3, 5); sweep = { t, yaw: P.yaw }; } } else {
        const r = walk(input, o.x, o.z, !foe, o.y);
        if (r === 'no way') { say(o.do === 'cover' ? 'could not get to cover' : `could not get to ${o.label}`); newOrder(null); }
        else if (r !== 'going') {
          if (!o.told) say(o.do === 'cover' ? 'in cover' : r === 'there' ? `arrived at ${o.label}` : `got as close to ${o.label} as one can: ${r1(P.pos.x)} ${r1(P.pos.z)}`);
          o.told = true; if (!o.ammo) o.stay = clock; else if (!foe) restock = { t: 0 };
        }
      }
    }

    // where to look: at them; where they just were; where it was told to; where a noise or a hit came from; round about; the way it walks
    if (foe || target) view = aim(target.at, t, dt);
    else if (gaze) { view = gaze; if (off < .03 && !gaze.until) gaze.until = t + 2.5; if (gaze.until && t > gaze.until) gaze = null; }
    else if (alert && t >= alert.from) { view = { yaw: alert.yaw, pitch: 0 }; if (t > alert.until) alert = null; }
    else if (sweep) { const s = t - sweep.t; view = { yaw: sweep.yaw + (s < .8 ? 80 : -80) * DEG, pitch: 0 }; if (s > 1.9) sweep = null; }
    else if (heading !== null) {
      if (t > glanceAt) { glanceAt = t + rnd(2.5, 5); glance = { a: rnd(45, 80) * DEG * (Math.random() < .5 ? -1 : 1), until: t + .6 }; }
      view = { yaw: heading + (glance && t < glance.until ? glance.a : 0), pitch: 0 };
    }
    if (peeking) {                              // the order peek: out for a moment, wherever it stands
      for (const c of contacts.values()) if (c.vis) peeking.saw.add(c.name);
      if (t > peeking.until) { say(`peeked ${peeking.side > 0 ? 'right' : 'left'}: ${peeking.saw.size ? 'saw ' + [...peeking.saw].join(', ') : 'nobody'}`); peeking = null; } else { leaning = peeking.side; go = null; input.sprint = false; view = foe || target ? view : null; }
    }
    if (!foe && armed && (!o || o.do === 'attack' || o.do === 'camp')) lob(t);
    if (blast) {                               // not after its own frag: it waits for it, and steps back from it
      const x = P.pos.x - blast.x, z = P.pos.z - blast.z, d = Math.hypot(x, z) || 1; if (t > blast.until) blast = null;
      else if (d < 9) { go = null; for (const a of [0, .7, -.7, 1.3, -1.3]) { const X = x / d * Math.cos(a) - z / d * Math.sin(a), Z = x / d * Math.sin(a) + z / d * Math.cos(a); if (clear(X, Z, .9)) { go = { x: X, z: Z }; break; } } }
      else if (d < 11 && go && go.x * x + go.z * z < 0) { go = null; input.sprint = false; }
      if (blast && !go) wpAt = t;
    }
    turn(dt);
    if (go) moveTo(input, go.x, go.z);
    if (foe) shoot(input, t, foe, rig, blade, reach, S);
  }
  // fire once it has had time to react and the gun points at them; in bursts from afar, and a gun that is not automatic no faster than a finger
  function shoot(input, t, foe, rig, blade, reach, S) {
    const w = G().weapon, v = G().player.vel;
    input.ads = !blade && foe.dist > S.sights;
    const ready = foe.dist <= reach && t - foe.c.since > foe.c.react && t - target.t0 > .2 && off < Math.max(1.2 * DEG, Math.atan(.3 / foe.dist)) && (!input.ads || w.ads > .85) && (!S.still || foe.dist < S.near || Math.hypot(v.x, v.z) < 1);
    if (rig.def.auto && !blade) {
      if (t > trigger.t) { trigger.on = !trigger.on || foe.dist < 18; trigger.t = t + (trigger.on ? rnd(.35, .7) : rnd(.18, .35)); }
      input.fire = ready && trigger.on;
    } else if (ready && t > trigger.t) { input.fire = true; trigger.shot = t; trigger.t = t + rnd(...S.pause); }
  }
  /* ---------------------------------------------------------------- how it plays a match (his, 23 Dec: "they don't necessarily
     have to hunt and kill always"): hardcore hunts all the time; steady goes from one good spot to the next, holds each a
     short while, peeks, and takes high ground; mid does the two in turns, a shorter hold somewhere near and then a hunt.
     Chosen with the order play, and then kept; an agent that has not chosen decides by itself (think, at the top). An attack
     order hunts whatever the pace. Solo is always hunted */
  const PACE = {
    hardcore: 'keep moving, go to where somebody was seen or heard and fight them there',
    mid: 'in between: hold a spot near you for five to nine seconds, then hunt for a while, and so on in turns',
    steady: 'hold a good spot for ten to eighteen seconds, peek, take high ground, throw frags at who hides, then move on',
  };
  const MID = { hold: [5, 9], most: 13, hunt: [9, 16], met: [3, 5], near: 35 };        // seconds, and how far off a spot may be. met: what is left of its turn to hunt after a fight on the way to a spot
  const POST = { hold: [10, 18], most: 26, again: 60, apart: 15, out: [1.5, 2.1], back: [.5, .75], wait: [.9, 1.8], high: 2.4 };   // seconds and metres. out and back: a peek, and the time behind the corner between two
  const LOB = { near: 10, far: 26, off: 2, every: [11, 18], steady: .65, mid: .5, hardcore: .4 };      // a frag at somebody who just went out of sight: from how near (its blast reaches 7.5 m) to how far, how far off, how often, and how likely
  let mood = null, post = null, posts = [], survey = null, surveyed = '', peeking = null, leaning = 0, hurt = false, lobAt = 0, misses = 0, roam = 0, metAt = 0, blast = null;       // blast: where its own frag is about to go off
  const held4 = new Map();                       // spots held lately, and when it left them
  const paceNow = () => {
    if (!M() || !M().live) return 'hardcore'; if (pace) return pace;
    const round = Math.floor(Date.now() / CYCLE); if (!mood || mood.round !== round) feel(think(), round);
    return mood.way;
  };
  // its own choice, and from when it counts: how often it went down and what it got since, and when it thinks again (seconds in play)
  const myRow = () => { const r = window.__net.room() && window.__net.room().mine(); return r && r.rd === Math.floor(Date.now() / CYCLE) ? r : {}; };      // (last round's counts are still in it for a moment when a round begins)
  function feel(m, round) { const me = myRow(); mood = { ...m, round, k: me.k | 0, d: me.d | 0, next: clock + rnd(35, 60) }; metAt = Math.max(metAt, clock - 20); }
  // how many kills behind the best other player, or the other team: what the scoreboard shows
  function behind(me) {
    const m = M(); if (m.mode === 'tdm') return Array.isArray(me.ts) && (m.team === 0 || m.team === 1) ? (me.ts[1 - m.team] | 0) - (me.ts[m.team] | 0) : 0;
    const l = [...m.players()].filter(R => R.pr).map(R => R.k | 0); return l.length ? Math.max(...l) - (me.k | 0) : 0;
  }
  // in the middle of a match: not while it fights, sits in a spot, restocks or has an order. Sooner when this way got it killed twice
  function rethink() {
    for (const c of contacts.values()) if (c.vis) metAt = clock;
    if (pace || order || target || peeking || restock || post && post.since || !M().live) return; const now = paceNow(), me = myRow(), downs = Math.max(0, (me.d | 0) - mood.d), kills = Math.max(0, (me.k | 0) - mood.k);
    if (clock < mood.next && !(downs >= 2 && downs > kills)) return;
    const others = [...M().players()].some(R => R.pr), n = think({ now, gun: G().weapon.current, behind: behind(me), downs, kills, quiet: others ? clock - metAt : 0, left: (ROUND - Date.now() % CYCLE) / 1000 });
    feel(n, mood.round); if (n.way === now) return;
    post = path = trip = finder = null; leaning = 0; roam = 0; say(`now playing ${n.way}, by your own choice: ${n.why}`);
  }
  // whether it goes to a spot now, or holds one. mid: in turns with a hunt, and never when somebody is about
  function waits(t, foe) {
    const p = paceNow(); if (p !== 'mid') return p === 'steady';
    if (foe && post && !post.since) { post = path = trip = finder = null; roam = t + rnd(...MID.met); }
    return !!post || t >= roam && !foe && (!lead || t > roam + 5);
  }
  const fragsLeft = () => document.querySelectorAll('.mp-frag span i:not(.off)').length;
  // the way it faces at yaw, and its right hand
  const ahead1 = y => [-Math.sin(y), -Math.cos(y)], right1 = y => [Math.cos(y), -Math.sin(y)];
  const reach1 = (x, y, z, dx, dz, far) => { const h = G().physics.raycast(V(x, y, z), V(dx, 0, dz), far); return h ? h.dist : far; };
  // which way to lean to see past what is in front: 1 right, -1 left, 0 neither. An eye goes half a metre out (the game's peek)
  function corner(x, y, z, yaw, far = 60) {
    const [fx, fz] = ahead1(yaw), [rx, rz] = right1(yaw); let side = 0, len = 0;
    for (const s of [1, -1]) { if (reach1(x, y, z, rx * s, rz * s, .8) < .78) continue; const l = reach1(x + rx * s * .5, y, z + rz * s * .5, fx, fz, far); if (l > len) { len = l; side = s; } }
    return { side, len };
  }
  /* The good spots of the map, found once by walking all of it in the mind, a few milliseconds a frame: corners to peek round
     (hidden until it leans), nooks open to few sides, and high places that can be reached on foot */
  function* overlook() {
    const g = G(), P = g.player.pos, seen = new Set(), line = [], squares = new Map(), floor = new Set(), sq = (x, z) => Math.floor(x / 3) + ',' + Math.floor(z / 3);
    const ys = (g.level.enemySpawns || []).filter(s => s && s.pos && s.type === 'ground').map(s => s.pos.y).sort((a, b) => a - b), base = ys.length ? ys[ys.length >> 1] : P.y;
    const I = Math.round(P.x / CELL), K = Math.round(P.z / CELL); let t0 = performance.now(); const late = () => performance.now() - t0 > 3;
    for (let di = -1; di <= 1; di++) for (let dk = -1; dk <= 1; dk++) { const i = I + di, k = K + dk; if (!pass(P.x, P.y, P.z, i * CELL, k * CELL, true)) continue; const y = floorAt(i * CELL, k * CELL, P.y + .45), n = { i, k, y, id: id(i, k, y) }; if (y > P.y - 4 && !seen.has(n.id)) { seen.add(n.id); line.push(n); } }
    for (let h = 0; h < line.length && line.length < 120000; h++) {
      const n = line[h], l = around(n, false), x = n.i * CELL, z = n.k * CELL, key = sq(x, z) + ',' + Math.round(n.y / 2); floor.add(sq(x, z));
      for (const m of l) if (!seen.has(m.id)) { seen.add(m.id); line.push(m); }
      let s = squares.get(key); if (!s) squares.set(key, s = { any: n, walls: [], n: 0 });
      if (l.length > 2 && l.length < 7) { s.n++; if (s.walls.length < 3) s.walls.push(n); else if (Math.random() < 3 / s.n) s.walls[Math.floor(Math.random() * 3)] = n; }
      if (late()) { yield; t0 = performance.now(); }
    }
    const all = [...squares.values()]; for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
    for (const s of all) {
      for (const n of [...s.walls, s.any]) {
        const x = n.i * CELL, z = n.k * CELL, y = n.y + 1.55, high = n.y >= base + POST.high, len = []; let open = 0, best = null;
        for (let d = 0; d < 16; d++) { const [fx, fz] = ahead1(d * Math.PI / 8); len.push(reach1(x, y, z, fx, fz, 60)); if (len[d] > 14) open++; }
        const inside = (yaw, l) => { const [fx, fz] = ahead1(yaw); return [.35, .6].some(k => floor.has(sq(x + fx * Math.min(l, 50) * k, z + fz * Math.min(l, 50) * k))); };      // (over the map, not out of it)
        if (open <= 4) for (let d = 0; d < 16; d++) if (len[d] < 3) { const c = corner(x, y, z, d * Math.PI / 8); if (c.side && c.len > 9 && (!best || c.len > best.len) && inside(d * Math.PI / 8, c.len)) best = { side: c.side, len: c.len, yaw: d * Math.PI / 8 }; }
        if (!best && open && (high || open <= 4)) { const d = len.indexOf(Math.max(...len)); if (len[d] > 9 && inside(d * Math.PI / 8, len[d])) best = { side: 0, len: len[d], yaw: d * Math.PI / 8 }; }
        if (best && (high || posts.length < 240)) { posts.push({ ...best, x, y: n.y, z, high, open, key: n.id }); break; }
        if (late()) { yield; t0 = performance.now(); }
      }
      if (late()) { yield; t0 = performance.now(); }
    }
  }
  // the next spot: one that suits the gun, not too open, not far, and not where it has just been
  function choose(t, high) {
    const S = style(), P = G().player.pos, far = high ? 110 : !order && paceNow() === 'mid' ? MID.near : 60; let best = null, top = -1e9;
    for (const p of posts) {
      if (high && !p.high) continue; const d = Math.hypot(p.x - P.x, p.z - P.z); if (d > far || (!high && held4.size && d < POST.apart) || t - (held4.get(p.key) ?? -99) < POST.again) continue;
      const long = Math.min(S.far, 45), short = Math.max(S.near, 4), fit = p.len < short ? -8 : p.len > long * 2.5 ? -3 : 4;
      const score = fit + (p.side ? 5 : 0) + (p.high ? (S.watch ? 7 : 4) : 0) - Math.min(p.open, 8) * .6 - d / 9 + rnd(0, 6); if (score > top) { top = score; best = p; }
    }
    return best && { ...best, from: t, since: 0 };
  }
  function leave(t, why) {
    if (!post) return; held4.set(post.key, t); post = null; leaning = 0; path = trip = finder = null; if (paceNow() === 'mid') roam = t + rnd(...MID.hunt);
    if (order && order.do === 'camp') { say(why); newOrder(null); }
  }
  // one frame of it. o: the order camp, else nothing
  function steady(input, t, foe, S, o) {
    const g = G(), P = g.player, mid = !o && paceNow() === 'mid';
    if (hurt) { hurt = false; if (post && post.since) leave(t, 'hit from another side: left the spot'); return; }
    // somebody in sight: from its spot it fights from there; on the way, or once they are on top of it, as in the open, but it does not run after them
    const here = post && post.since;
    if (foe && foe.dist <= S.reach && (!here || foe.dist < Math.max(5, S.near * .6))) { if (here) leave(t, 'somebody came too close: left the spot'); hunt(input, t, foe, null, { ...S, far: 1e9 }); return; }
    if (!foe && !(o && o.do === 'camp')) { supplies(t); if (lead && lead.what === 'ammo' && !here) { hunt(input, t, null, null, S); return; } } else if (!foe) supplies(t, true);
    if (!post) {
      if (!o && t < roam) { hunt(input, t, foe, null, S); return; }
      post = o && o.here ? { x: P.pos.x, y: P.pos.y, z: P.pos.z, yaw: P.yaw, side: corner(P.pos.x, P.eye.y, P.pos.z, P.yaw).side, len: 0, key: 'here', from: t, since: 0 } : choose(t, o && o.high);
      path = trip = finder = null;
      if (!post) { if (o && (surveyed === 'all' || clock - o.at > 40)) { say(o.high ? 'found no high place it can get to' : 'found no good spot to camp'); newOrder(null); } else { if (mid) roam = t + 6; hunt(input, t, foe, null, S); } return; }
    }
    if (!post.since) {
      const r = walk(input, post.x, post.z, !foe, post.y), near = Math.hypot(post.x - P.pos.x, post.z - P.pos.z) < 1.2 && Math.abs(post.y - P.pos.y) < 1;
      if (!P.onGround) return;                 // (dropping onto it)
      if (near && r !== 'going') { misses = 0; Object.assign(post, { since: t, until: t + rnd(...(mid ? MID : POST).hold), out: false, turn: t + .5 }); path = trip = finder = null; if (o) say(`camping at ${r1(post.x)} ${r1(post.z)}`); }
      else if (t - post.from > 45 || (r !== 'going' && (post.tries = (post.tries || 0) + 1) > 2)) { if (++misses > 2) { misses = 0; roam = t + 8; } leave(t, 'could not get to a spot to camp'); }      // (three in a row: it goes about for a while first)
      else if (r !== 'going') path = trip = finder = null;
      return;
    }
    let last = null; for (const c of contacts.values()) if (t - c.t < 6 && (!last || c.t > last.t)) last = c;
    if (t > post.until && (mid || !(last && t - last.t < 4)) || t - post.since > (mid ? MID : POST).most) { leave(t, 'camped long enough: moving on'); return; }
    // out to look (or to shoot), and back: round the corner if there is one, else up from a crouch
    if (t > post.turn) { post.out = !post.out; post.turn = t + rnd(...(post.out ? POST.out : last ? POST.back : POST.wait)); }
    if (post.side) leaning = post.out ? post.side : 0; else input.crouch = !post.out;
    heading = last && Math.abs(wrap(bearing(last.x, last.z) - post.yaw)) < 1.2 ? bearing(last.x, last.z) : post.yaw; if (post.side || last) glanceAt = t + 2;
  }
  /* Frags of its own accord: at the place where somebody went out of sight a moment ago, or not at all. Never at somebody in
     sight, near a team mate, or where a wall would send it back: the way there is looked over first */
  function lands(to, pitch) {
    const g = G(), e = g.player.eye, [fx, fz] = ahead1(bearing(to.x, to.z)), vx = Math.cos(pitch) * 19, vy = Math.sin(pitch) * 19 + 5; let a = V(e.x, e.y, e.z);
    for (let s = .05; s < 3; s += .05) { const b = V(e.x + fx * vx * s, e.y + vy * s - 10 * s * s, e.z + fz * vx * s), d = b.clone().sub(a), l = d.length(), h = g.physics.raycast(a, d.multiplyScalar(1 / l), l + .1); if (h) return h.point || a; if (b.y < to.y - 2) return b; a = b; }
    return a;
  }
  const safe = (to, pitch) => { const l = lands(to, pitch), P = G().player.pos; return Math.hypot(l.x - to.x, l.z - to.z) < 3.5 && Math.hypot(l.x - P.x, l.z - P.z) > LOB.near - 1; };
  function lob(t) {
    if (t < lobAt || !M().live || !fragsLeft() || knifeOut()) return; const g = G(), P = g.player.pos; if ([...contacts.values()].some(c => c.vis)) return;
    for (const c of contacts.values()) {
      const age = t - c.t; if (age < .5 || age > 4) continue; c.lob ??= Math.random() < LOB[paceNow()] ? { x: c.x + (Math.random() + Math.random() - 1) * LOB.off * 1.5, z: c.z + (Math.random() + Math.random() - 1) * LOB.off * 1.5 } : null; if (!c.lob) continue;
      const D = Math.hypot(c.lob.x - P.x, c.lob.z - P.z); if (D < LOB.near || D > LOB.far || mates().some(m => Math.hypot(m.x - c.lob.x, m.z - c.lob.z) < 9)) continue;
      const y = floorAt(c.lob.x, c.lob.z, c.y + 1), to = { x: c.lob.x, y, z: c.lob.z }, s = arc(to.x, y, to.z); if (s.err > 1.5 || !safe(to, s.pitch)) continue;
      nade = { ...to, pitch: s.pitch, t: 0, own: true, lean: leaning }; lobAt = t + rnd(...LOB.every); return;
    }
  }
  // down, between rounds or on the menus: what was known is forgotten and every key let go
  function rest() {
    path = trip = finder = target = lead = gaze = alert = sweep = view = post = peeking = blast = null; leaning = 0; hurt = false; contacts.clear(); heard.length = 0; ears.clear();
    if (nade && nade.t) key('keyup', nade.code); nade = null; if (restock) restock = letGo(restock);
  }
  // orders that have had their time
  function expire() {
    const o = order; if (!o) return; const age = clock - (o.stay ?? o.at);
    if (o.map && o.map !== maps().id) { newOrder(null); return; }                                              // (kept from another map)
    if (o.do === 'use' ? age > 5.3 : o.do === 'goto' || o.do === 'cover' ? age > (o.stay !== undefined ? STAY : TRIP) : false) { if (o.stay === undefined && o.do !== 'use') say(`gave up on ${o.label || 'cover'} after ${TRIP} seconds`); say('no order: on patrol'); newOrder(null); return; }
    if (o.do === 'attack' && o.who !== 'nearest') { for (const c of contacts.values()) if (c.vis && called(c, o.who)) o.at = clock; if (age > LOST) { say(`lost ${o.who}: hunting anybody`); newOrder({ do: 'attack', who: 'nearest' }); } }
  }
  // with nobody in sight: a new magazine, and the way to more rounds when they run low
  function supplies(t, stay) {
    const g = G(), slot = g.weapon.rigs[g.weapon.current].slot;
    if (!knifeOut() && t > reloadAt && slot.ammo < slot.magSize * .4 && slot.reserve > 0) { reloadAt = t + 4; taps.add('reload'); }
    if (!stay && M().live && !lead && t > ammoAt && slot.ammo + slot.reserve < slot.magSize) { ammoAt = t + 30; const a = nearAmmo(); if (a) { lead = { x: a.x, z: a.z, t, what: 'ammo' }; say('low on ammo: going for more'); } }
  }
  // attack, and what it does with no order: fight who it sees, go where somebody was seen or heard, else search the map
  function hunt(input, t, foe, o, S) {
    const g = G(), P = g.player;
    if (foe) {
      if (lead && lead.what === 'ammo') ammoAt = t + 3; lead = wander = null;
      // close in, running while it cannot shoot yet. Somebody it cannot get to, up on a roof, is fought from where it stands
      if (foe.dist > S.far && walk(input, foe.pos.x, foe.pos.z, foe.dist > S.reach, foe.pos.y) === 'going') return;
      const close = foe.dist < S.near;
      if (S.still && !close && t - (trigger.shot ?? -9) > .8) { step = { t: 0 }; return; }                       // still for the shot, a few steps aside after it
      // else keep moving: across their aim, closer or back
      const ux = (foe.pos.x - P.pos.x) / (foe.dist || 1), uz = (foe.pos.z - P.pos.z) / (foe.dist || 1);
      if (t > step.t || (t > step.check && !clear(step.x, step.z, .9))) for (let i = 0; i < 5; i++) {
        const side = (Math.random() < .5 ? -1 : 1) * (S.still && close && i < 3 ? .5 : 1), on = S.still ? (close && i < 3 ? rnd(-1, -.6) : rnd(-.3, .1)) : foe.dist > 25 ? rnd(-.1, .9) : close ? rnd(-.9, .1) : rnd(-.5, .5);
        step = { x: uz * side + ux * on, z: -ux * side + uz * on, t: t + rnd(.45, 1.2), low: !S.still && foe.dist > 18 && Math.random() < .25 };
        if (clear(step.x, step.z, .9)) break; if (i === 4) step.stay = true;
      }
      if (t > (step.check || 0)) step.check = t + .12;
      if (step.low) input.crouch = true; if (!step.stay) go = { x: step.x, z: step.z };
      return;
    }
    supplies(t);
    // the newest trace: somebody just out of sight before a noise
    let last = null; for (const [k, c] of contacts) if (!c.vis && called(c, o && o.who) && (!last || c.t > last.t)) last = { ...c, k };
    if (last && (!lead || last.t > lead.t)) lead = { x: last.x, y: last.y > 6 && !M().live ? undefined : last.y, z: last.z, t: last.t, what: 'seen', k: last.k };
    else { const n = heard.find(h => !h.done); if (n && (!lead || (lead.what === 'shots' || lead.what === 'footsteps') && n.t > lead.t + 2 || lead.what === 'seen' && n.t > lead.t + 5)) { n.done = true; const s = room(n.x, n.z); if (s) lead = { ...s, t: n.t, what: n.what }; } }
    if (lead) {
      // a gun for afar: with the place in clear view from a good way off, it stops there and watches it
      if (S.watch && lead.what !== 'ammo') {
        const d = Math.hypot(lead.x - P.pos.x, lead.z - P.pos.z);
        if (!lead.watch && d > S.near && d < S.far && t > (lead.look || 0)) { lead.look = t + .25; const y = lead.y ?? floorAt(lead.x, lead.z, P.pos.y + 2); if (g.physics.lineOfSight(P.eye, V(lead.x, y + 1.2, lead.z))) lead.watch = t + S.watch; }
        if (lead.watch) { heading = bearing(lead.x, lead.z); if (t > lead.watch) { if (lead.k) contacts.delete(lead.k); lead = null; wander = null; } return; }
      }
      if (walk(input, lead.x, lead.z, true, lead.y) !== 'going') { if (lead.k) contacts.delete(lead.k); if (lead.what === 'ammo') restock = { t: 0 }; else sweep = { t, yaw: P.yaw }; lead = null; }
      return;
    }
    if (t > placeAt) { placeAt = t + 1; places(); }
    if (!wander) wander = somewhere();
    if (wander && walk(input, wander.x, wander.z, true, wander.y) !== 'going') { wander = null; sweep = { t, yaw: P.yaw }; }
  }
  // at an ammo pile the reload key is held till its ring is full (web/guns.js: 1.2 s)
  const code = (id, def) => (window.__SALTLINE_KB ? window.__SALTLINE_KB.code(id) : def);
  function letGo(r) { if (r && r.t) key('keyup', r.code); return null; }
  function restocking(t) {
    const r = restock; if (!r.t) { r.t = t; r.code = code('reload', 'KeyR'); key('keydown', r.code); } else if (t - r.t > 1.8) { restock = letGo(r); say('at the ammo pile: restocked if it was not empty'); if (order && order.ammo) newOrder(null); }
  }
  // a place to search next: of the places players come into the map, the nearest not looked at lately. All those in clear sight count as looked at
  const looked = new Map();
  function places() {
    const g = G(), P = g.player.pos; const l = (g.level.enemySpawns || []).filter(s => s && s.pos && s.type === 'ground').map((s, i) => ({ i, x: s.pos.x, y: s.pos.y, z: s.pos.z, d: Math.hypot(s.pos.x - P.x, s.pos.z - P.z) }));
    for (const s of l) { const p = V(s.x, s.y + 1.2, s.z); if (s.d < 3 || (s.d < 40 && inView(p) && g.physics.lineOfSight(g.player.eye, p))) looked.set(s.i, g.time.t); }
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
  function throwing(t) {
    const n = nade; if (!n.t) n.pitch = arc(n.x, n.y, n.z).pitch;
    const aimed = n.turning && off < .025; n.turning = true; view = { yaw: bearing(n.x, n.z), pitch: n.pitch };
    if (!n.t) { if (aimed) { n.t = t; n.code = code('frag', 'KeyF'); key('keydown', n.code); } else if (t - (n.from ??= t) > 3) { nade = null; say('could not throw the grenade'); } }
    else if (t - n.t > .25) { key('keyup', n.code); blast = { x: n.x, z: n.z, until: t + 3.6 }; nade = null; say('threw a grenade'); }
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
    if (a === 'ammo') { const s = nearAmmo(); return s && { x: s.x, z: s.z, label: 'ammo', ammo: true }; }
    if (a === 'high' || a === 'roof' || a === 'up') { const s = choose(G().time.t, true); return s ? { x: s.x, y: s.y, z: s.z, label: 'a high place' } : { off: surveyed === 'all' ? 'There is no high place you can get to from here.' : 'Still looking the map over. Ask again in a few seconds.' }; }
    if (a === 'objective') { const s = objectives()[0]; return s && { x: s.x, z: s.z, label: s.what }; }
    const s = near([...contacts.values()].filter(c => called(c, a))); if (s) return { x: s.x, z: s.z, y: s.y, label: s.name };
    const mate = mates().find(m => m.name.toLowerCase().includes(a)); return mate ? { x: mate.x, z: mate.z, label: mate.name } : null;
  }
  const ammoSpots = () => ((window.__SALTLINE_GUNS && window.__SALTLINE_GUNS.ammo) || []).map(s => { const p = s.pos || s; return { x: r1(p.x), z: r1(p.z), there: !s.pile || s.pile.visible !== false }; });
  const nearAmmo = () => { const P = G().player.pos; return ammoSpots().filter(s => s.there).sort((p, q) => Math.hypot(p.x - P.x, p.z - P.z) - Math.hypot(q.x - P.x, q.z - P.z))[0]; };
  const mates = () => { const m = M(); return m && m.live && m.mode === 'tdm' ? [...m.players()].filter(R => R.pr && R.tm === m.team).map(R => ({ name: R.name, x: r1(R.pos.x), z: r1(R.pos.z), alive: R.alive, health: R.hp })) : []; };
  function objectives() {
    const g = G(), run = g.game && g.game.run; if (!run || (M() && M().live)) return [];
    const P = g.player.pos, out = (run.relays || []).filter(r => !r.cut && r.o && r.o.pos).map(r => ({ what: 'uplink', x: r1(r.o.pos.x), z: r1(r.o.pos.z) }));
    if (run.allCut && g.level.extraction && g.level.extraction.pos) out.push({ what: 'boat', x: r1(g.level.extraction.pos.x), z: r1(g.level.extraction.pos.z) });
    return out.sort((a, b) => Math.hypot(a.x - P.x, a.z - P.z) - Math.hypot(b.x - P.x, b.z - P.z));
  }
  const newOrder = o => { order = o && { ...o, at: clock }; if (o && o.x !== undefined) order.map = maps().id; path = trip = finder = lead = wander = gaze = sweep = post = peeking = null; leaning = 0; held.delete('crouch'); held.delete('interact'); if (restock) restock = letGo(restock); keepOrder(); };
  const WINDS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
  const wind = (dx, dz) => WINDS[Math.round(((Math.atan2(dx, -dz) / DEG) + 360) / 45) % 8];

  const api = {
    join(mode = 'dm', ...rest) {
      mode = String(mode).toLowerCase(); if (mode === 'deathmatch') mode = 'dm'; if (mode === 'team' || mode === 'team-deathmatch') mode = 'tdm';
      if (!MODES.includes(mode)) return 'Say: join dm, join tdm or join solo';
      if (!PLACES[mode === 'solo' ? 'solo' : 'public']) return 'Agents cannot play there for now.';
      const words = rest.filter(Boolean).map(s => String(s).toLowerCase()), side = words.map(team).find(t => t >= 0), mapWord = words.find(w => team(w) < 0);
      const flat = s => s.toLowerCase().replace(/[^a-z0-9]/g, ''), map = mapWord && maps().list.find(m => flat(m.id) === flat(mapWord) || flat(m.name).includes(flat(mapWord)));
      if (mapWord && !map) return `No map "${mapWord}". Maps: ${maps().list.filter(maps().shown).map(m => m.id).join(', ')}`;
      setWant({ mode, team: side === undefined ? -1 : side }); if (order && order.do !== 'attack') newOrder(null);
      location.assign(`/?agent=1&play=${mode}&map=${mode === 'solo' ? 'terminal' : (map ? map.id : maps().id)}${side === undefined ? '' : '&team=' + (side ? 'blue' : 'red')}`);
      return 'Joining. The page reloads; ask for status in a few seconds.';
    },
    attack(who = 'nearest') { newOrder({ do: 'attack', who: String(who).toLowerCase() }); if (!(M() && M().live) && !playing()) return 'You hunt as soon as you are in a match.' + (want ? '' : ' Use: join dm'); return `Hunting ${who === 'nearest' ? 'the nearest opponent' : who}. This goes on until another order.`; },
    goto(a, b) { const no = inGame(); if (no) return no; const p = find(typeof a === 'string' ? a.toLowerCase() : a, b); if (!p) return `Nothing known by that name: ${a}. Try coordinates, ammo or random.`; if (p.off) return p.off; newOrder({ do: 'goto', x: p.x, y: p.y, z: p.z, label: p.label, ammo: p.ammo }); return `Going to ${p.label}.`; },
    look(a, b) {
      const no = inGame(); if (no) return no; const P = G().player, turn = { left: 1, right: -1, back: 1 }[a];
      if (turn) { gaze = { yaw: P.yaw + turn * (a === 'back' ? 180 : +b || 45) * DEG, pitch: 0 }; off = 9; return `Turning ${a}.`; }
      const p = find(typeof a === 'string' ? a.toLowerCase() : a, b); if (!p) return `Nothing known by that name: ${a}`; if (p.off) return p.off; gaze = { yaw: bearing(p.x, p.z), pitch: 0 }; off = 9; return `Turning to ${p.label}.`;
    },
    cover() {
      const no = inGame(); if (no) return no; if (!cells) file(); const g = G(), P = g.player.pos, from = contacts.size ? [...contacts.values()] : heard.map(h => ({ x: h.x, y: P.y, z: h.z })); if (!from.length) return 'No opponents known, so nothing to hide from.';
      let best = null, bd = 1e9;
      for (let r = 2; r <= 24; r += 2) for (let a = 0; a < 16; a++) {
        const x = P.x + Math.cos(a * .3927) * r, z = P.z + Math.sin(a * .3927) * r; if (r >= bd) continue;
        const y = floorAt(x, z, P.y + 1.5); if (Math.abs(y - P.y) > 1.2 || !pass(x, y, z, x, z, true)) continue;
        if (from.every(s => !g.physics.lineOfSight(V(s.x, s.y + 1.6, s.z), V(x, y + 1, z)))) { best = { x, y, z }; bd = r; }
      }
      if (!best) return 'No cover found within 24 m.'; newOrder({ do: 'cover', x: best.x, y: best.y, z: best.z }); return `Taking cover ${bd} m away.`;
    },
    play(how = '') {
      how = String(how).toLowerCase(); how = { slow: 'steady', hard: 'hardcore', mixed: 'mid', middle: 'mid', medium: 'mid', balanced: 'mid', auto: 'own', random: 'own', any: 'own' }[how] || how;
      if (how !== 'own' && !Object.hasOwn(PACE, how)) return `Say: play hardcore (${PACE.hardcore}), play mid (${PACE.mid}), play steady (${PACE.steady}) or play own (a random one, and you change it by yourself as the match goes).`;
      pace = how === 'own' ? '' : how; mood = null; roam = 0; if (order && order.do === 'attack') newOrder(null); else keepOrder(); post = path = trip = finder = null;
      if (!pace) return `You play as you see fit: a way picked at random, and you change it by yourself as the match goes.${M() && M().live ? ` Now: ${paceNow()}.` : ''}`; return `You play ${how}: ${PACE[how]}.${place() === 'solo' ? ' Against machines you always hunt.' : ''}`;
    },
    camp(where = '') {
      const no = inGame(); if (no) return no; if (!M().live) return 'Camping is for matches against players.'; where = String(where).toLowerCase(); newOrder({ do: 'camp', high: where === 'high' || where === 'roof', here: where === 'here' });
      return where === 'here' ? 'Camping here for a short while.' : `Going to ${order.high ? 'a high place' : 'a good spot'} to camp there for a short while.`;
    },
    peek(side = '') {
      const no = inGame(); if (no) return no; const P = G().player; side = { left: -1, l: -1, right: 1, r: 1 }[String(side).toLowerCase()] || corner(P.pos.x, P.eye.y, P.pos.z, P.yaw).side || 1;
      peeking = { side, until: G().time.t + 2, saw: new Set() }; return `Peeking ${side > 0 ? 'right' : 'left'}.`;
    },
    grenade(a = 'nearest', b) {
      const no = inGame(); if (no) return no; const p = find(typeof a === 'string' ? a.toLowerCase() : a, b); if (!p) return 'No opponent known. Give coordinates: grenade <x> <z>';
      if (p.off) return p.off; if (!cells) file(); const y = p.y !== undefined ? p.y : floorAt(p.x, p.z, G().player.pos.y + 2), s = arc(p.x, y, p.z); if (s.err > 2) return `Too far: ${Math.round(s.D)} m.`; if (M().live && !fragsLeft()) return 'No grenades left. One comes back every half a minute.';
      { const l = lands({ x: p.x, y, z: p.z }, s.pitch), P = G().player.pos; if (Math.hypot(l.x - P.x, l.z - P.z) < 8) return 'Too close: it would go off on you, or a wall is in the way. Move and try again.'; }
      nade = { x: p.x, y, z: p.z, pitch: s.pitch, t: 0 }; return `Throwing a grenade at ${p.label}, ${Math.round(s.D)} m away.`;
    },
    reload() { const no = inGame(); if (no) return no; taps.add('reload'); return 'Reloading.'; },
    gun(id) {
      id = String(id || '').toLowerCase(); const w = G() && G().weapon, no = inGame(); if (!w) return 'Not loaded yet.';
      const have = carrying(), all = [...new Set([...have, ...window.__SALTLINE_GUNS.list.map(g => g.id || g)])];
      if (!all.includes(id)) return `Guns: ${all.join(', ')}. You carry: ${have.join(', ')}.`;
      if (!no && have.includes(id)) { if (bagOn()) window.__SALTLINE_BAG.key(have.indexOf(id)); else w.switchTo(id); return `Switching to the ${id}. How it is played: ${styleOf(id).text}.`; }
      if (id === 'knife' || id === 'pistol') return `You do not carry a ${id}.`;
      window.__SALTLINE_GUNS.pick(id); return `You get the ${id} in your next life. How it is played: ${styleOf(id).text}.`;
    },
    use() { const no = inGame(); if (no) return no; newOrder({ do: 'use' }); taps.add('interact'); held.set('interact', G().time.t + 5); return 'Holding use for five seconds.'; },
    hold(v = 'on') { holdFire = v === true || v === 'on'; keepOrder(); return holdFire ? 'Holding fire unless told to attack.' : 'Firing at opponents in sight.'; },
    name(...n) { const c = clean(n.join(' ')); if (!c) return 'Say: name <your name>'; ss.set(NAME, c); return `You are ${c}${TAG} from the next page load (join does one).`; },
    stop() { newOrder({ do: 'stop' }); if (nade && !nade.t) nade = null; return 'Stopped: standing still, not shooting.'; },
    leave() { holdFire = false; newOrder(null); setWant(null); ss.set('saltline.resume', null); location.assign('/?agent=1'); return 'Leaving.'; },
    status() {
      const g = G(), m = M(), out = { state: 'loading', map: maps() && maps().id };
      if (!g || !g.game || !m || !g.weapon) return out;
      const live = m.live, t = Date.now() % CYCLE, mine = live ? (window.__net.room() && window.__net.room().mine()) || {} : {}, w = g.weapon, P = g.player, ok = playing();
      out.state = live ? (t >= ROUND ? 'between rounds' : ok ? 'playing' : 'down') : g.game.state === 'title' ? (want ? 'joining' : 'menu') : ok ? 'playing' : g.game.state;
      if (out.state === 'menu') { out.hint = 'join dm'; if (lastWhy) out.problem = lastWhy; return out; }
      if (out.state === 'joining') { if (lastWhy) out.problem = lastWhy; return out; }
      const slot = w.rigs[w.current].slot, now = performance.now();
      const face = ((Math.atan2(-Math.sin(P.yaw), Math.cos(P.yaw)) * 180 / Math.PI) + 360) % 360;
      Object.assign(out, {
        place: place(), mode: live ? m.mode : 'solo', ...(live && m.mode === 'tdm' ? { team: m.team === 0 ? 'red' : 'blue' } : {}), ...(live && window.__net.session.code ? { room: window.__net.session.code } : {}), name: agentName,
        health: Math.round(P.health), gun: knifeOut() ? 'knife' : w.current, gunStyle: style().text, carrying: carrying().join(' and '), ammo: slot.ammo, reserve: Number.isFinite(slot.reserve) ? slot.reserve : 'unlimited',
        ...(live ? { kills: mine.k | 0, deaths: mine.d | 0, secondsLeft: Math.max(0, Math.round((ROUND - t) / 1000)) } : {}),
        position: { x: r1(P.pos.x), y: r1(P.pos.y), z: r1(P.pos.z) }, facingDegrees: Math.round(face),
        order: order ? order.do + (order.label ? ' ' + order.label : order.who ? ' ' + order.who : '') : 'none: on patrol', ...(holdFire ? { holdFire: 'on' } : {}),
        ...(live ? { pace: paceNow() + (pace ? '' : ` (your own choice: ${mood.why})`), doing: nade ? 'throwing a frag' : target ? 'fighting' : post ? (post.since ? `holding a spot${post.high ? ' high up' : ''} for ${Math.max(0, Math.round(post.until - g.time.t))} s more` : `going to a spot${post.high ? ' high up' : ''} to hold`) : lead ? 'going to where somebody was seen or heard' : 'moving', grenades: fragsLeft() } : {}),
        opponents: [...contacts.values()].map(c => ({ name: c.name, x: r1(c.x), z: r1(c.z), distance: Math.round(Math.hypot(c.x - P.pos.x, c.z - P.pos.z)), known: c.vis ? 'in sight' : `last seen ${Math.round(g.time.t - c.t)} s ago` })).sort((a, b) => a.distance - b.distance).slice(0, 12),
        heard: heard.map(h => { const dx = h.x - P.pos.x, dz = h.z - P.pos.z; return { sound: h.what, direction: wind(dx, dz), distance: `about ${Math.max(5, Math.round(Math.hypot(dx, dz) / 10) * 10)} m`, ago: `${Math.round(g.time.t - h.t)} s` }; }),
        ...(live ? { playersInMatch: 1 + [...m.players()].filter(R => R.pr).length } : { objectives: objectives() }),
        ...(live && m.mode === 'tdm' ? { teammates: mates() } : {}), ammoPiles: ammoSpots(),
        framesPerSecond: now - pulse.last > 2000 ? 0 : pulse.fps, ...(drive.err ? { problem: drive.err } : {}),
        events: log.splice(0).map(e => e.s),
      });
      return out;
    },
    commands: COMMANDS,
    guide() { showGuide(true); return guideText || 'The guide is still loading. It is at /agent.txt'; },
    // one typed line: 'goto 10 -4', 'attack nearest'. Gives back what the box shows
    do(line) {
      const [c, ...a] = String(line).trim().split(/[\s,]+/), cmd = { go: 'goto', kill: 'attack', hunt: 'attack', throw: 'grenade', switch: 'gun', deathmatch: 'join' }[c.toLowerCase()] || c.toLowerCase();
      if (cmd === 'help' || !cmd) return Object.entries(COMMANDS).map(([k, v]) => `${k}: ${v}`).join('\n');
      if (cmd === 'commands' || cmd === 'do' || !Object.hasOwn(api, cmd)) return `No command "${c}". Type help.`;
      if (cmd === 'goto' && a[0] === 'to') a.shift(); if (cmd === 'look' && a[0] === 'at') a.shift();
      if (!['guide', 'status'].includes(cmd)) { ss.set(READ, '1'); showGuide(false); }   // it knows what to do: the guide makes room for the status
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
    // its mic is off, said as a page with voice would (net.js upkeep): a page that says nothing is taken for an old one, and players' pages would keep calling it
    const net = window.__net.room(), me = net && net.mine(); if (me && 'uid' in me && me.vm !== 0) net.presence({ vm: 0 }).catch(() => {});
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
  function setWantDone() { if (want) { setWant(null); lastWhy = ''; say('joined the match'); if (!pace && place() !== 'solo') say(`nobody told you how to play, so you begin with a way picked at random and change it by yourself as the match goes. If somebody did tell you: play hardcore, play mid or play steady. Or give orders: camp, peek, grenade, goto high, attack`); } }

  // the kill feed, into the events
  const told = new WeakSet();
  setInterval(() => { for (const e of document.querySelectorAll('.mp-kills > *')) if (!told.has(e)) { told.add(e); const c = [...e.querySelectorAll('i.ic')].map(i => i.className.replace(/\bic\b/, '').trim()).filter(Boolean).join(' '); say('feed: ' + [...e.childNodes].map(n => n.textContent.trim()).filter(Boolean).join(' > ') + (c ? ` (${c})` : '')); } }, 250);

  /* ---------------------------------------------------------------- the page: a text box, the answer, the status. What is
     typed must not reach the game (P pauses it, F throws a grenade), and this listener is on the page before the game's */
  let box = null, root = null;
  const mine = e => root && e.target instanceof Node && root.contains(e.target);
  for (const type of ['keydown', 'keyup', 'keypress']) addEventListener(type, e => { if (!mine(e)) return; e.stopImmediatePropagation(); if (type === 'keydown' && e.key === 'Enter') { e.preventDefault(); run(); } }, true);
  for (const type of ['mousedown', 'mouseup', 'pointerdown', 'pointerup']) addEventListener(type, e => { if (mine(e)) e.stopImmediatePropagation(); }, true);
  let answer = null, guideEl = null, guideText = '';
  // the guide, on the page: a new agent finds it there without knowing where to look or having to open another address
  function showGuide(on) { if (guideEl) guideEl.hidden = !on || !guideText; }
  fetch('/agent.txt').then(r => (r.ok ? r.text() : '')).then(t => { guideText = t.trim(); if (guideEl) { guideEl.querySelector('pre').textContent = guideText; showGuide(!ss.get(READ)); } }).catch(() => { /* the page still says where it is */ });
  function run() { const v = box.value.trim(); if (!v) return; box.value = ''; const r = api.do(v); answer.textContent = '> ' + v + '\n' + (/^guide\b/i.test(v) && guideText ? 'The guide is below.' : r); }
  function page() {
    const css = document.createElement('style');
    // the menus and the HUD stay as they are for the scripts, but unpainted: on a software renderer painting them under
    // this page cost over a processor core (measured 133% of one with them, 11% without)
    css.textContent = `#view{display:none!important}body>:not(#agent),body>:not(#agent) *{visibility:hidden!important;animation:none!important;transition:none!important;backdrop-filter:none!important}#agent{position:fixed;inset:0;z-index:2147483000;overflow:auto;background:#0b0d0f;color:#e8e4da;font:16px/1.45 ui-monospace,Menlo,Consolas,monospace;padding:24px;box-sizing:border-box}
      #agent h1{font-size:20px;margin:0 0 4px}#agent p{margin:0 0 14px;max-width:80ch}#agent a{color:#ffb347}#agent form{display:flex;gap:8px;max-width:720px}#agent input{flex:1;min-width:0;font:inherit;padding:10px;background:#15191c;color:inherit;border:1px solid #59606a}
      #agent button{font:inherit;padding:10px 18px;background:#ffb347;color:#0b0d0f;border:0;cursor:pointer}#agent pre{white-space:pre-wrap;margin:14px 0 0;max-width:100ch}#agent h2{font-size:16px;margin:20px 0 0;color:#ffb347}#agent #agent-guide pre{max-width:none}`;
    document.head.appendChild(css);
    const el = document.createElement('main'); el.id = 'agent';
    el.innerHTML = `<h1>Saltline: agent mode</h1><p>Type a command and press Enter. Try: <b>join dm</b>, <b>attack</b>, <b>status</b>, <b>guide</b>. The guide: <a href="/agent.txt" target="_blank">/agent.txt</a>. From JavaScript: <b>agent.do('status')</b>. Leave this mode: <a href="/?agent=0">play as a person</a>.</p>
      <form><input id="agent-command" aria-label="Command" placeholder="Command" autocomplete="off" spellcheck="false"><button type="submit">Send</button></form><pre id="agent-answer" role="status"></pre><section id="agent-guide" hidden><h2>Guide (read this first)</h2><pre></pre></section><h2>Status</h2><pre id="agent-status"></pre>`;
    document.body.appendChild(el); root = el; box = el.querySelector('input'); answer = el.querySelector('#agent-answer'); guideEl = el.querySelector('#agent-guide'); guideEl.querySelector('pre').textContent = guideText; showGuide(!ss.get(READ));
    el.querySelector('form').addEventListener('submit', e => { e.preventDefault(); run(); });
    const st = el.querySelector('#agent-status');
    setInterval(() => { const keep = log.slice(), s = api.status(); log.push(...keep); s.events = keep.slice(-8).map(e => e.s); const v = text(s); if (st.textContent !== v) st.textContent = v; }, 1000);
  }
  if (document.body) page(); else addEventListener('DOMContentLoaded', page);
})();
