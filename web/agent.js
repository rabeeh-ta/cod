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
   program that reads the page's own variables can still find everybody, as in any player's browser. In Team deathmatch its
   mates also tell it, roughly, of those they see (25 Dec 2026: the team, below). */
(() => {
  'use strict';
  // where agents may play. All on for now (owner's call, 22 Dec 2026); turn one off here to keep agents out of it
  const PLACES = { public: true, private: true, solo: true };

  const COMMANDS = {
    'join dm|tdm|solo [map] [red|blue]': 'Find a match and enter it. The page reloads if the map changes. In a room link you join by yourself.',
    'guide': 'The whole guide to playing, as this page shows it before your first order.',
    'status [full]': 'In a few lines: your health, ammo, score, position, the time left, opponents you see or saw a moment ago, what you hear, and what happened since the last status. full: everything, with the ammo piles, what you carry and how your gun is played.',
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
    'wait [seconds] [all]': 'Answers when there is something for you to decide (a message, a plan your own order keeps you out of, you arrived, your order is done or cannot be done, a new round), or after the seconds (20 if you give none). What the page sees to by itself does not wake you: with all it does. Use it instead of asking for the status over and over. In JavaScript: await agent.wait(20).',
    'when <event> <order> | off': 'A standing order, given once: each time it happens the page carries the order out at once, without you. After one that ends (goto, cover, camp) it goes on with what it did before; play and attack stay until something changes them. Events: hurt, seen (you see somebody), help (a mate calls), back (in play again after you went down), behind and ahead (by three kills or more), late (the last minute), quiet (nobody met for half a minute), start (a round begins). For example: when hurt cover; when behind play hardcore. when alone lists them, when hurt off drops one, when off all.',
    'plan attack|hold <x> <z> | <name> | nearest': 'Team deathmatch: a plan for all agents of your side. attack: they go round the place, wait for each other and go in from all sides on the same second. hold: they take spots round the place and keep it for 45 seconds.',
    'plan group|free': 'Team deathmatch. group: the agents of your side come to you and stay with you for 30 seconds. free: calls the plan off.',
    'call enemy|help [<x> <z> | <name>]': 'Team deathmatch: tell your side where an opponent is, or that you need help. You do both by yourself when you see somebody or are badly hurt.',
    'tell <name>|all push|hold|cover|flank left|flank right|fall back|regroup|carry on [<x> <z> | <name> | nearest | here]': 'Team deathmatch: an order to one team mate or to all. push and hold: that place. cover: stay near somebody and guard them (you, if you name nobody). flank: go round and in from that side. fall back: out of sight, or to a place. regroup: come to you. carry on: forget it. They start within ten seconds or not at all, answer on it or cannot, and it ends by itself after 8 to 30 seconds. tell ben cover me; tell all push nearest.',
    'say <text>': 'Team deathmatch in a private room: a message to the agents of your side, up to 200 characters. Nobody else gets it. When all of it is one of the orders above in plain words (cover me; ben, hold here; everybody fall back), they also carry it out.',
    'follow on|off': 'Whether you carry out plans and orders of your team mates. Not said: in a private room yes, in an open match no, as they are strangers there. An order you give yourself always comes first.',
    'mute <name>|off': 'You hear no more of that team mate: no messages, calls or plans. off: you hear everybody again.',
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
    miss: 6.5 * DEG, steady: 2 * DEG, settle: 1.15, // how far off it aims at first and once settled, and how fast it settles. Halfway (29 Dec, his: the aim error is "too much now") between 5, 1.4, .9 ("they are too strong", 23 Dec) and the 8, 2.7, 1.4 that came after
    near: .06, follow: .05,                         // and further off up close (metres), and the faster they cross its view (seconds of that movement): somebody running is harder to hit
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
  let order = null, rules = [], holdFire = false, follow = '', pace = '', path = null, wp = 0, planAt = 0, wpAt = 0, wpD = 1e9, ahead = 0, trip = null, finder = null, wander = null, nade = null, lastWhy = '';
  let gunTold = false;                          // its AI chose a gun: a commander's sniper is not forced on it
  let clock = 0, scanAt = 0, placeAt = 0;       // clock: seconds this page has been in play, so an order does not run out while down
  let view = null, off = 9, go = null, heading = null;                    // where to look, how far the view is from it, where to walk (world), and the way the path goes
  let target = null, trigger = { on: false, t: 0 }, step = { t: 0 }, lead = null, gaze = null, alert = null, sweep = null, glance = null, glanceAt = 0, reloadAt = 0, restock = null, ammoAt = 0;
  const contacts = new Map(), ears = new Map(), shotsHeard = new Map(), heard = [];     // contacts: who is or was in sight { name, x, y, z, t, vis, since, react }; heard: { what, x, z, t }
  const log = []; const say = s => { log.push({ t: Date.now(), s }); if (log.length > 60) log.shift(); };
  const rnd = (a, b) => a + Math.random() * (b - a), clamp = (v, a, b) => Math.max(a, Math.min(b, v)), wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

  // the order is kept for the tab, as a reload or a change of map loads the page again. A link opened anew starts afresh, but for an attack
  const keepOrder = () => ss.set(ORDER, order || holdFire || pace || follow || gunTold || rules.length ? JSON.stringify({ follow, gun: gunTold, rules: rules.map(r => ({ on: r.on, do: r.do })), order: order && { do: order.do, who: order.who, x: order.x, y: order.y, z: order.z, label: order.label, ammo: order.ammo, high: order.high, map: order.map }, hold: holdFire, pace }) : null);
  try {
    const k = JSON.parse(ss.get(ORDER) || 'null'), nav = performance.getEntriesByType('navigation')[0], anew = qs.get('agent') === '1' && !(nav && nav.type === 'reload');
    if (k) { holdFire = !!k.hold; gunTold = !!k.gun; if (k.follow === 'on' || k.follow === 'off') follow = k.follow; if (WAYS.includes(k.pace)) pace = k.pace; if (Array.isArray(k.rules)) rules = k.rules.filter(r => r && typeof r.on === 'string' && typeof r.do === 'string').slice(0, 8); if (k.order && k.order.do !== 'use' && (!anew || k.order.do === 'attack')) order = { ...k.order, at: 0 }; }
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
        contacts.set(f.key, { name: f.name, x: f.pos.x, y: f.pos.y, z: f.pos.z, t, vis: true, since: back ? c.since : t, react: back ? c.react : rnd(...SKILL.react), speak: back ? c.speak : rnd(...TALK.speak) });
        if (t - metLast > 8) { ring(`you see ${f.name}`); due('seen'); } metLast = t;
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
    g.events.on('player:hit', e => { hitAt = t(); if (e && playing() && !target) hurt = true; if (e && e.fromPos && playing() && !target) alert = { yaw: bearing(e.fromPos.x, e.fromPos.z) + rnd(-.2, .2), from: t() + rnd(.15, .3), until: t() + 1.6 }; });
    g.events.on('enemy:fire', e => { if (unseen(e) && g.player.eye.distanceTo(e.pos) < SKILL.shots) noise(machine(e.enemy), 'shots', e.pos, t()); });
    g.events.on('enemy:step', e => { if (unseen(e) && g.player.eye.distanceTo(e.pos) < SKILL.walk) noise(machine(e.enemy), 'footsteps', e.pos, t()); });
  }

  // who to fight: the one ordered if in sight, else the one already being fought, unless somebody else is far closer
  const called = (c, who) => !who || who === 'nearest' || c.name.toLowerCase().includes(who);
  function pick(t, who) {
    let any = false; for (const c of contacts.values()) if (c.vis) { any = true; break; } if (!any) return null;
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
  let stepsAt = 0, drop = 4, dropTill = 0, wanderAt = 0, nowhere = 0;      // drop: the longest it takes, in metres (longer only when there is no other way)
  /* The game's boxes filed by 1 m squares: its own test goes through all of them (tens of thousands on Maram) for every step.
     (2 m squares, the first try, took twice as long for a new way there: most of the work is the boxes looked at) */
  const SQ = 1, STEP = .42, WIDE = .32, TALL = 1.8, NONE = [], EDGE = 30;               // EDGE: metres past the map's bounds that are filed too
  let cells = null, filed = '', gi = 0, gk = 0, gw = 0, gh = 0, i0 = 0, k0 = 0, nk = 1;
  const id = (i, k, y) => ((i - i0) * nk + k - k0) * 128 + Math.max(0, Math.min(127, Math.round(y * 2) + 8));
  const at = (x, z) => { const i = Math.floor(x / SQ) - gi, k = Math.floor(z / SQ) - gk; return i >= 0 && k >= 0 && i < gw && k < gh && cells[i * gh + k] || NONE; };
  const sum = () => { const l = G().physics.boxes; let n = 0; for (const b of l) n += b.min.x + b.max.y * 3 + b.max.z * 7; return l.length + ' ' + n; };
  // files them, unless nothing has changed since: walls can be blown open, on some maps
  function file() {
    const now = sum(); if (cells && now === filed) return; filed = now; steps.clear(); const B = G().physics.bounds;
    i0 = Math.floor(B.min.x / CELL) - 40; k0 = Math.floor(B.min.z / CELL) - 40; nk = Math.ceil(B.max.z / CELL) + 41 - k0;
    gi = Math.floor((B.min.x - EDGE) / SQ); gk = Math.floor((B.min.z - EDGE) / SQ); gw = Math.floor((B.max.x + EDGE) / SQ) - gi + 1; gh = Math.floor((B.max.z + EDGE) / SQ) - gk + 1; cells = new Array(gw * gh).fill(null);
    for (const b of G().physics.boxes) {
      if (b.bulletOnly) continue; const I = Math.min(gw - 1, Math.floor((b.max.x + .4) / SQ) - gi), K = Math.min(gh - 1, Math.floor((b.max.z + .4) / SQ) - gk);
      for (let i = Math.max(0, Math.floor((b.min.x - .4) / SQ) - gi); i <= I; i++) for (let k = Math.max(0, Math.floor((b.min.z - .4) / SQ) - gk); k <= K; k++) (cells[i * gh + k] ||= []).push(b);
    }
  }
  const floorAt = (x, z, top) => { const W = G().consts.world; let y = x <= W.quayX ? W.groundY : W.seaY; for (const b of at(x, z)) if (x >= b.min.x && x <= b.max.x && z >= b.min.z && z <= b.max.z && b.max.y <= top && b.max.y > y) y = b.max.y; return y; };
  // does a body with its feet at y fit here? (touching a wall by 6 cm is let go: the game slides along it. Not between two: a gap
  // of 55 cm on Area 51, between a post and a generator, held agents for up to 40 seconds)
  const fits = (x, y, z, step, r = WIDE - .06) => { let cx = 0, cz = 0; for (const b of at(x, z)) { if (b.max.y <= y + step || b.min.y >= y + TALL) continue; const dx = x - Math.max(b.min.x, Math.min(b.max.x, x)), dz = z - Math.max(b.min.z, Math.min(b.max.z, z)), d = dx * dx + dz * dz; if (d < r * r) return false; if (d < WIDE * WIDE) { if (cx * dx + cz * dz < -.02) return false; cx = dx; cz = dz; } } return true; };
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
        const y = floorAt(X, Z, n.y + .45); if (y > n.y - drop && y > -.5) l.push({ i, k, y, c: d + Math.max(0, n.y - y - .5), id: id(i, k, y) });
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
    for (let di = -1; di <= 1; di++) for (let dk = -1; dk <= 1; dk++) { const i = I + di, k = K + dk; if (!pass(from.x, from.y, from.z, i * CELL, k * CELL, true)) continue; const y = floorAt(i * CELL, k * CELL, from.y + .45); if (y < from.y - drop) continue; const n = { i, k, y, id: id(i, k, y), g: Math.hypot(i * CELL - from.x, k * CELL - from.z) + Math.max(0, from.y - y - .5) + (bad.get('>' + id(i, k, y)) || 0), up: null }; n.f = n.g + far(n); if (!best.has(n.id)) { best.set(n.id, n.g); push(n); } }
    let near = null, nd = 1e9, count = 0, t0 = performance.now();
    while (heap.length && count < 60000) {
      const n = pop(); if (n.g > best.get(n.id)) continue; count++;
      const d = far(n); if (d < nd) { nd = d; near = n; } if (d < .6) break;
      for (const m of around(n)) { const g = n.g + m.c + (bad.size && bad.get(n.id + '>' + m.id) || 0); if (best.has(m.id) && best.get(m.id) <= g) continue; best.set(m.id, g); push({ i: m.i, k: m.k, y: m.y, jump: m.jump, id: m.id, g, f: g + far(m) * 1.1, up: n }); }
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
    if (drop > 4 && t > dropTill) { drop = 4; steps.clear(); }
    if (!cells || t - stepsAt > 60) { file(); stepsAt = t; bad.clear(); }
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
      const b = path[wp - 1], k = (b ? b.id : '') + '>' + n.id; bad.set(k, 20 + (bad.get(k) || 0)); wpAt = t; wpD = 1e9; path = null; taps.add('jump'); if (++trip.fails > 5) { trip = null; return 'no way'; } return 'going';
    }
    if (free) { heading = Math.atan2(-dx, -dz); input.sprint = true; }
    go = { x: dx, z: dz };
    return 'going';
  }

  function drive(input, dt) {
    const g = G(), P = g.player, t = g.time.t;
    if (!wire.done) wire(g);
    for (const [k, until] of held) if (t > until) held.delete(k);
    fresh(); if (teamed()) together1();
    if (!playing()) { if (up && M()?.live && !M().alive) fell(); up = false; rest(); return; }
    if (!up) { up = true; if (plan) plan.slot = plan.there = plan.goal = null; if (M()?.live) { ring('you are in play'); if (fallen) due('back'); } fallen = false; }
    clock += dt; if (!cells) { file(); stepsAt = t; }
    input.move.x = input.move.y = 0; input.fire = input.ads = input.sprint = false; input.crouch = held.has('crouch');
    view = go = heading = null; leaning = 0;
    if (t > scanAt) { scanAt = t + SKILL.look; scan(t); }
    if (P.health < TALK.help && (target || t - hitAt < 2) && t > hurtAt) { hurtAt = t + TALK.helps; ring('you are badly hurt'); due('hurt'); }
    standing(); expire(); if (teamed()) { heed(t); speak(t); if (offer) offered(); command(t); }
    const o = order, w = g.weapon, rig = w.rigs[w.current], blade = knifeOut(), S = style(), reach = Math.min(rig.def.range || 300, S.reach);
    if (M().live && surveyed !== 'all' && P.onGround || survey) { survey ||= (surveyed = 'part', overlook()); if (survey.next().done) { survey = null; surveyed = 'all'; } }
    else if (boss() && !looks && surveyed === 'all') { looking1 ||= lookouts(); if (looking1.next().done) looking1 = null; }
    if (nade && nade.own && !nade.t && [...contacts.values()].some(c => c.vis)) nade = null;      // they came back into sight: the gun is quicker
    if (nade) { leaning = nade.lean || 0; throwing(t); turn(dt); return; }
    rethink();

    const armed = o && o.do === 'attack' ? true : !holdFire && !(o && (o.do === 'stop' || o.do === 'use'));
    const foe = armed ? pick(t, o && o.who) : null;
    if (!foe && target && t - target.t > .5) target = null;
    if (foe && restock) { restock = letGo(restock); ammoAt = t + 3; }              // a fight first; the way to the ammo is taken up again after it

    // a mate who needs help comes before its own spot
    if (!foe && !o && !restock && !back && !(lead && lead.help) && teamed() && !(follows() && plan.p !== 'group') && !(job && job.a !== 'cover' && job.a !== 'group') && !(LOOK.keeps && post && post.look)) { const c = wanted(t, true); if (c) { leave(t); respond(c, t); } }

    resting(t, foe); if (back && order && order.do !== 'attack') back = null;
    if (back && healing(input, t, foe)) { /* out of sight till it is whole */ }
    else if (restock) restocking(t);
    else if (job && !(lead && lead.help) && doing(input, t, foe, S)) { /* what a mate told it to do */ }
    else if (follows() && !(lead && lead.help) && together(input, t, foe, S)) { /* the team's plan */ }
    else if (guard && !o && !(lead && lead.help) && (t < guard.until || (guard = null))) steady(input, t, foe, S, null, guard);
    else if (o ? o.do === 'camp' : waits(t, foe) && !(lead && lead.help)) steady(input, t, foe, S, o);
    else if (!o || o.do === 'attack') hunt(input, t, foe, o, S);
    else if (o.do === 'goto' || o.do === 'cover') {
      if (o.stay) { if (o.do === 'cover') input.crouch = true; else if (!sweep && t > glanceAt) { glanceAt = t + rnd(3, 5); sweep = { t, yaw: P.yaw }; } } else {
        const r = walk(input, o.x, o.z, !foe, o.y);
        if (r === 'no way') { const s = o.do === 'cover' ? 'could not get to cover' : `could not get to ${o.label}`; say(s); over(s); }
        else if (r !== 'going') {
          if (!o.told) { const s = o.do === 'cover' ? 'in cover' : r === 'there' ? `arrived at ${o.label}` : `got as close to ${o.label} as one can: ${r1(P.pos.x)} ${r1(P.pos.z)}`; say(s); if (!o.rule) ring(s, true); }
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
    if (boss()) blades(t, foe, blade);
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
  const LOOK = { keeps: true, marks: 90, tries: 260, few: 5, keep: 40, near: 9, far: 62, walk: 80, all: 40, view: 30, least: .5, rest: [10, 16], lately: 45, again: 20, stay: 7, most: 30, out: [3.5, 6], back: [.6, 1] };      // places looked at from each edge, edges tried, how many it must see, how many are kept; metres; what the view as a whole and one of where it happens are worth; seconds
  const POST = { hold: [10, 18], most: 26, again: 60, apart: 15, out: [1.5, 2.1], back: [.5, .75], wait: [.9, 1.8], high: 2.4 };   // seconds and metres. out and back: a peek, and the time behind the corner between two
  const LOB = { near: 10, far: 26, off: 2, every: [11, 18], steady: .65, mid: .5, hardcore: .4 };      // a frag at somebody who just went out of sight: from how near (its blast reaches 7.5 m) to how far, how far off, how often, and how likely
  let up = false, metLast = -99;                 // in play a frame ago; when it last saw somebody
  let mood = null, post = null, posts = [], survey = null, surveyed = '', peeking = null, leaning = 0, hurt = false, lobAt = 0, misses = 0, roam = 0, metAt = 0, blast = null;       // blast: where its own frag is about to go off
  const held4 = new Map();                       // spots held lately, and when it left them
  const paceNow = () => {
    if (!M() || !M().live) return 'hardcore'; if (boss()) return down1() ? 'hardcore' : LEAD.way; if (pace) return pace;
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
    if (pace || boss() || order || job || follows() || target || peeking || restock || post && post.since || !M().live) return; const now = paceNow(), me = myRow(), downs = Math.max(0, (me.d | 0) - mood.d), kills = Math.max(0, (me.k | 0) - mood.k);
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
    const g = G(), P = g.player.pos, seen = new Set(), line = [], squares = new Map(), floor = new Set(), sq = (x, z) => (Math.floor(x / 3) + 500) * 1000 + Math.floor(z / 3) + 500;
    const ys = (g.level.enemySpawns || []).filter(s => s && s.pos && s.type === 'ground').map(s => s.pos.y).sort((a, b) => a - b), base = ys.length ? ys[ys.length >> 1] : P.y;
    const I = Math.round(P.x / CELL), K = Math.round(P.z / CELL); let t0 = performance.now(); const late = () => performance.now() - t0 > 3;
    for (let di = -1; di <= 1; di++) for (let dk = -1; dk <= 1; dk++) { const i = I + di, k = K + dk; if (!pass(P.x, P.y, P.z, i * CELL, k * CELL, true)) continue; const y = floorAt(i * CELL, k * CELL, P.y + .45), n = { i, k, y, id: id(i, k, y) }; if (y > P.y - 4 && !seen.has(n.id)) { seen.add(n.id); line.push(n); } }
    for (let h = 0; h < line.length && line.length < 120000; h++) {
      const n = line[h], l = around(n, false), x = n.i * CELL, z = n.k * CELL; if (n.y >= base + POST.high) tops.push(n); const key = sq(x, z) * 64 + Math.round(n.y / 2) + 8; floor.add(sq(x, z));
      for (const m of l) if (!seen.has(m.id)) { seen.add(m.id); line.push(m); }
      let s = squares.get(key); if (!s) squares.set(key, s = { any: n, walls: [], n: 0 });
      if (l.length > 2 && l.length < 7) { s.n++; if (s.walls.length < 3) s.walls.push(n); else if (Math.random() < 3 / s.n) s.walls[Math.floor(Math.random() * 3)] = n; }
      if (late()) { yield; t0 = performance.now(); }
    }
    const all = [...squares.values()]; grounds = all.map(s => s.any); for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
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
  /* Lookouts, for a commander: the edges of roofs and upper floors that look down on the most of the map. The spots above are of
     no use for that: on Maram they stand in the middle of the roofs, behind the parapets, and the best of 152 high ones saw 3%
     of the places where somebody went down. Worked out once, the first time this page commands, a few milliseconds a frame */
  let tops = [], grounds = [], looks = null, looking1 = null, scenes = [];      // scenes: where somebody was seen lately, by itself or a mate
  function* lookouts() {
    const g = G(), B = g.physics.bounds, seen = new Set(), l = [], out = []; let t0 = performance.now(); const late = () => performance.now() - t0 > 3, mix = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    const marks = mix(grounds.slice()).slice(0, LOOK.marks).map(n => V(n.i * CELL, n.y + 1.2, n.k * CELL));
    for (const n of mix(tops.slice())) {
      const x = n.i * CELL, z = n.k * CELL, key = `${Math.floor(x / 2)} ${Math.floor(z / 2)} ${Math.round(n.y)}`; if (seen.has(key) || x < B.min.x + 2 || x > B.max.x - 2 || z < B.min.z + 2 || z > B.max.z - 2) continue;
      if (DIRS.some(([i, k]) => floorAt(x + i * 1.3, z + k * 1.3, n.y + .45) < n.y - 1.5) && fits(x, n.y, z, .08)) { seen.add(key); l.push(n); if (l.length >= LOOK.tries) break; } if (late()) { yield; t0 = performance.now(); }
    }
    for (const n of l) {
      const x = n.i * CELL, z = n.k * CELL, e = V(x, n.y + 1.6, z); let c = 0, sx = 0, sz = 0;
      for (const m of marks) { const d = Math.hypot(m.x - x, m.z - z); if (d > LOOK.near && d < LOOK.far && g.physics.lineOfSight(e, m)) { c++; sx += (m.x - x) / d; sz += (m.z - z) / d; } if (late()) { yield; t0 = performance.now(); } }
      if (c >= LOOK.few) out.push({ x, y: n.y, z, yaw: Math.atan2(-sx, -sz), side: 0, len: 40, high: true, open: 8, key: 'look ' + n.id, sees: c / marks.length });
    }
    looks = out.sort((a, b) => b.sees - a.sees).slice(0, LOOK.keep);
  }
  // the next one: with a view of where it happens if there is one near enough, else the one that sees most
  function lookout(t) {
    const P = G().player.pos, F = front(t), l = []; scenes = scenes.filter(s => t - s.t < LOOK.lately); const to = [...scenes.slice(-9), ...(F.calm ? [] : [F])].map(s => V(s.x, floorAt(s.x, s.z, P.y + 2) + 1.2, s.z));
    for (const p of looks) { const d = Math.hypot(p.x - P.x, p.z - P.z); if (d > LOOK.walk || t - (held4.get(p.key) ?? -99) < LOOK.again) continue; l.push({ p, s: p.sees * LOOK.all - d / 6 + rnd(0, 2) }); }
    // of the best dozen: how many of the places where somebody was met lately can be seen from there
    l.sort((a, b) => b.s - a.s).splice(12); if (to.length) for (const q of l) q.s += LOOK.view * (q.n = to.filter(m => { const f = Math.hypot(m.x - q.p.x, m.z - q.p.z); return f > 8 && f < 70 && G().physics.lineOfSight(V(q.p.x, q.p.y + 1.6, q.p.z), m); }).length / to.length);
    const q = l.sort((a, b) => b.s - a.s)[0], best = q && (to.length ? q.n >= LOOK.least : q.p.sees >= .12) && q.p; return best && { ...best, from: t, since: 0, look: true };
  }
  // the next spot: one that suits the gun, not too open, not far, and not where it has just been
  function choose(t, high, near) {
    if (boss() && !near && !order && looks && looks.length) { const p = lookout(t); if (p) return p; }
    const S = style(), P = G().player.pos, far = high ? 110 : !order && paceNow() === 'mid' ? MID.near : 60, view = boss() && !near && front(t), l = []; let best = null, top = -1e9;
    for (const p of posts) {
      if (high && !p.high) continue; const d = near ? Math.hypot(p.x - near.x, p.z - near.z) : Math.hypot(p.x - P.x, p.z - P.z); if (d > (near ? 20 : far) || (!near && !high && held4.size && d < POST.apart) || t - (held4.get(p.key) ?? -99) < (near ? 12 : POST.again) || taken(p.x, p.z, near ? 5 : TALK.apart)) continue;
      const long = Math.min(S.far, 45), short = Math.max(S.near, 4), fit = p.len < short ? -8 : p.len > long * 2.5 ? -3 : 4;
      const score = fit + (p.side ? 5 : 0) + (p.high ? (S.watch ? 7 : 4) : 0) - Math.min(p.open, 8) * .6 - d / 9 + rnd(0, 6); if (view) { const f = Math.hypot(p.x - view.x, p.z - view.z); if (d <= LEAD.walk) l.push({ p, s: score + (p.high ? LEAD.high : 0) + (f > S.near && f < LEAD.far ? LEAD.reach : 0) }); } if (score > top) { top = score; best = p; }
    }
    if (view && l.length) { l.sort((a, b) => b.s - a.s); const to = V(view.x, floorAt(view.x, view.z, P.y + 4) + 1.2, view.z); for (const q of l.slice(0, 8)) if (G().physics.lineOfSight(V(q.p.x, q.p.y + 1.55, q.p.z), to)) { q.s += LEAD.view; q.sees = true; } const [q] = l.slice(0, 8).sort((a, b) => b.s - a.s); if (!view.calm && !q.sees) { roam = t + 1.5; return null; } best = q.p; }
    return best && { ...best, from: t, since: 0 };
  }
  function leave(t, why) {
    if (!post) return; held4.set(post.key, t); post = null; leaning = 0; path = trip = finder = null; if (paceNow() === 'mid') roam = t + rnd(...MID.hunt);
    if (order && order.do === 'camp') { say(why); over(why); }
  }
  // one frame of it. o: the order camp, else nothing
  function steady(input, t, foe, S, o, near) {   // near: the place a plan holds
    const g = G(), P = g.player, mid = !o && !near && paceNow() === 'mid';
    if (hurt) { hurt = false; if (post && post.since) leave(t, 'hit from another side: left the spot'); return; }
    // somebody in sight: from its spot it fights from there; on the way, or once they are on top of it, as in the open, but it does not run after them
    const here = post && post.since;
    const stab = foe && foe.dist < 6 && knifeOut(); if (foe && (foe.dist <= S.reach || stab) && (!here || foe.dist < Math.max(5, S.near * .6))) { if (here) leave(t, 'somebody came too close: left the spot'); hunt(input, t, foe, null, stab ? S : { ...S, far: 1e9 }); return; }      // (with the knife it does go up to one so near: from a few steps off it can do nothing)
    if (!foe && !(o && o.do === 'camp')) { supplies(t); if (lead && lead.what === 'ammo' && !here) { hunt(input, t, null, null, S); return; } } else if (!foe) supplies(t, true);
    if (!post) {
      if (!o && !near && t < roam) { hunt(input, t, foe, null, S); return; }
      post = o && o.here ? { x: P.pos.x, y: P.pos.y, z: P.pos.z, yaw: o.yaw ?? P.yaw, side: corner(P.pos.x, P.eye.y, P.pos.z, o.yaw ?? P.yaw).side, len: 0, key: 'here', from: t, since: 0 } : choose(t, o && o.high, near);
      if (!post && near) { const n = 1 + allies().filter(R => R.alive && bot(R) && R.peer < M().peer).length, s = room(near.x + Math.cos(n * 2.4) * 5, near.z + Math.sin(n * 2.4) * 5) || near; post = { x: s.x, z: s.z, yaw: Math.atan2(-(s.x - near.x), -(s.z - near.z)), side: 0, len: 0, key: 'plan', from: t, since: 0 }; }      // no good spot there: all round it, facing out
      if (post && !(o && o.here) && teamed()) tell({ k: 'spot', x: r1(post.x), z: r1(post.z) });
      path = trip = finder = null;
      if (!post) { if (o && (surveyed === 'all' || clock - o.at > 40)) { const s = o.high ? 'found no high place it can get to' : 'found no good spot to camp'; say(s); over(s); } else { if (mid) roam = t + 6; hunt(input, t, foe, null, S); } return; }
    }
    if (!post.since) {
      const r = walk(input, post.x, post.z, !foe, post.y), here1 = Math.hypot(post.x - P.pos.x, post.z - P.pos.z) < 1.2 && (post.y === undefined || Math.abs(post.y - P.pos.y) < 1);
      if (!P.onGround) return;                 // (dropping onto it)
      if (here1 && r !== 'going') { misses = 0; Object.assign(post, { since: t, until: t + rnd(...(mid ? MID : POST).hold), out: false, turn: t + .5 }); path = trip = finder = null; if (o) say(`camping at ${r1(post.x)} ${r1(post.z)}`); }
      else if (t - post.from > 45 || (r !== 'going' && (post.tries = (post.tries || 0) + 1) > 2)) { if (++misses > 2) { misses = 0; roam = t + 8; } leave(t, 'could not get to a spot to camp'); }      // (three in a row: it goes about for a while first)
      else if (r !== 'going') path = trip = finder = null;
      return;
    }
    let last = null; for (const c of contacts.values()) if (t - c.t < 6 && (!last || c.t > last.t)) last = c;
    if (post.look) { if (t - post.since > LOOK.most || t - Math.max(post.since, last ? last.t : 0) > LOOK.stay) { const dull = !(metLast > post.since); leave(t, 'nothing more to see from here'); if (dull) roam = t + rnd(...LOOK.rest); return; } }
    else if (t > post.until && (mid || !(last && t - last.t < 4)) || t - post.since > (mid ? MID : POST).most) { leave(t, 'camped long enough: moving on'); return; }
    if (!o && !near && !post.look && boss() && t - post.since > LEAD.quiet && !(last && t - last.t < 5)) { leave(t, 'nothing to see from here'); return; }
    // out to look (or to shoot), and back: round the corner if there is one, else up from a crouch
    if (t > post.turn) { post.out = !post.out; post.turn = t + rnd(...(post.look ? (post.out ? LOOK.out : LOOK.back) : post.out ? POST.out : last ? POST.back : POST.wait)); }
    if (post.side) leaning = post.out ? post.side : 0; else input.crouch = !post.out;
    heading = last && Math.abs(wrap(bearing(last.x, last.z) - post.yaw)) < 1.2 ? bearing(last.x, last.z) : post.yaw; if (post.look && !last) { if (t > (post.eye || 0)) { post.eye = t + rnd(1.5, 2.5); const F = front(t); post.to = F.calm ? post.yaw + rnd(-.7, .7) : bearing(F.x, F.z) + rnd(-.15, .15); } heading = post.to; } else if (post.look) heading = bearing(last.x, last.z); if (post.side || last || post.look) glanceAt = t + 2;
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
    if (t < lobAt || !contacts.size || !M().live || knifeOut() || ![...contacts.values()].some(c => !c.vis && t - c.t >= .5 && t - c.t <= 4) || !fragsLeft()) return; const g = G(), P = g.player.pos; if ([...contacts.values()].some(c => c.vis)) return;
    for (const c of contacts.values()) {
      const age = t - c.t; if (age < .5 || age > 4) continue; c.lob ??= Math.random() < LOB[paceNow()] ? { x: c.x + (Math.random() + Math.random() - 1) * LOB.off * 1.5, z: c.z + (Math.random() + Math.random() - 1) * LOB.off * 1.5 } : null; if (!c.lob) continue;
      const D = Math.hypot(c.lob.x - P.x, c.lob.z - P.z); if (D < LOB.near || D > LOB.far || mates().some(m => Math.hypot(m.x - c.lob.x, m.z - c.lob.z) < 9)) continue;
      const y = floorAt(c.lob.x, c.lob.z, c.y + 1), to = { x: c.lob.x, y, z: c.lob.z }, s = arc(to.x, y, to.z); if (s.err > 1.5 || !safe(to, s.pitch)) continue;
      nade = { ...to, pitch: s.pitch, t: 0, own: true, lean: leaning }; lobAt = t + rnd(...LOB.every); return;
    }
  }
  /* With nobody in sight it does not walk into the next fight half dead: out of sight of those it knows of it waits till the
     game has healed it (some seconds after the last hit), and somebody who comes is fought from there */
  let back = null, restAt = 0, hurtAt = 0;
  // the nearest place, no further than this, that none of them sees
  function shelter(from, far) {
    const g = G(), P = g.player.pos;
    for (let r = 2; r <= far; r += 2) for (let a = 0; a < 16; a++) {
      const x = P.x + Math.cos(a * .3927) * r, z = P.z + Math.sin(a * .3927) * r, y = floorAt(x, z, P.y + 1.5); if (Math.abs(y - P.y) > 1.2 || !pass(x, y, z, x, z, true)) continue;
      if (from.every(s => !g.physics.lineOfSight(V(s.x, s.y + 1.6, s.z), V(x, y + 1, z)))) return { x, y, z, r };
    }
    return null;
  }
  function resting(t, foe) {
    const P = G().player; if (!PLAYS.heal || !teamed() || back || foe || P.health >= HEAL.under || order && order.do !== 'attack' || t < restAt || follows() && plan.p === 'attack') return; restAt = t + 1;
    const from = [...contacts.values()].filter(c => t - c.t < 6).concat([...calls.values()].filter(c => !c.help && t - c.t < 5).map(c => ({ x: c.x, y: P.pos.y, z: c.z }))), open = from.some(s => G().physics.lineOfSight(V(s.x, s.y + 1.6, s.z), V(P.pos.x, P.pos.y + 1, P.pos.z))), s = open ? shelter(from, HEAL.far) : { x: P.pos.x, y: P.pos.y, z: P.pos.z, r: 0 }; if (!s) return;
    const H = P.tuning || {}; path = trip = finder = null; back = { ...s, there: !open, until: t + s.r / 4 + (H.regenDelay || 5) + (100 - P.health) / (H.regenRate || 20) + 2 };
  }
  function healing(input, t, foe) {
    if (G().player.health >= HEAL.whole || t > back.until || foe) { back = path = trip = finder = null; return false; }
    supplies(t, true); if (!back.there) { if (walk(input, back.x, back.z, true, back.y) !== 'going') { back.there = true; path = trip = finder = null; } return true; }
    let last = null; for (const c of contacts.values()) if (!last || c.t > last.t) last = c; if (last) { heading = bearing(last.x, last.z); glanceAt = t + 2; } input.crouch = true; return true;
  }
  // down, between rounds or on the menus: what was known is forgotten and every key let go
  function rest() {
    path = trip = finder = target = lead = gaze = alert = sweep = view = post = peeking = blast = back = guard = null; leaning = 0; hurt = false; restAt = hurtAt = 0; contacts.clear(); heard.length = 0; ears.clear();
    if (nade && nade.t) key('keyup', nade.code); nade = null; if (restock) restock = letGo(restock);
  }
  // orders that have had their time
  function expire() {
    const o = order; if (!o) return; const age = clock - (o.stay ?? o.at);
    if (o.map && o.map !== maps().id) { newOrder(null); return; }                                              // (kept from another map)
    if (o.do === 'use' ? age > 5.3 : o.do === 'goto' || o.do === 'cover' ? age > (o.stay !== undefined ? STAY : TRIP) : false) { if (o.stay === undefined && o.do !== 'use') say(`gave up on ${o.label || 'cover'} after ${TRIP} seconds`); over(); say(order ? `back to: ${order.do}${order.label || order.who ? ' ' + (order.label || order.who) : ''}` : 'no order: on patrol'); return; }
    if (o.do === 'attack' && o.who !== 'nearest') { for (const c of contacts.values()) if (c.vis && called(c, o.who)) o.at = clock; if (age > LOST) { say(`lost ${o.who}: hunting anybody`); newOrder({ do: 'attack', who: 'nearest' }); } }
  }
  // with nobody in sight: a new magazine, and the way to more rounds when they run low
  function supplies(t, stay) {
    const g = G(), slot = g.weapon.rigs[g.weapon.current].slot;
    if (!knifeOut() && t > reloadAt && (slot.ammo < slot.magSize * .4 || PLAYS.load && teamed() && slot.ammo < slot.magSize * .7 && t - metLast > 1.2) && slot.reserve > 0) { reloadAt = t + 4; taps.add('reload'); }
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
    // a mate saw somebody: worth more than a noise, less than what it saw itself
    if (teamed() && (!o || o.who === 'nearest') && (!lead || lead.what === 'shots' || lead.what === 'footsteps')) { const c = wanted(t); if (c) respond(c, t); }
    if (lead && PLAYS.danger && !lead.minded && lead.what !== 'ammo' && !(job && job.a === 'push')) mind(t);
    if (lead) {
      // a gun for afar: with the place in clear view from a good way off, it stops there and watches it
      if (S.watch && lead.what !== 'ammo') {
        const d = Math.hypot(lead.x - P.pos.x, lead.z - P.pos.z);
        if (!lead.watch && d > S.near && d < S.far && t > (lead.look || 0)) { lead.look = t + .25; const y = lead.y ?? floorAt(lead.x, lead.z, P.pos.y + 2); if (g.physics.lineOfSight(P.eye, V(lead.x, y + 1.2, lead.z))) lead.watch = t + S.watch; }
        if (lead.watch) { heading = bearing(lead.x, lead.z); if (t > lead.watch) { if (lead.k) contacts.delete(lead.k); lead = null; wander = null; } return; }
      }
      if (walk(input, lead.x, lead.z, true, lead.y) !== 'going') { if (lead.then) { lead = { ...lead, ...lead.then, then: null }; return; } if (lead.k) contacts.delete(lead.k); if (lead.what === 'ammo') restock = { t: 0 }; else sweep = { t, yaw: P.yaw }; lead = null; }
      return;
    }
    if (t > placeAt) { placeAt = t + 1; places(); }
    if (!wander && t > wanderAt) { wander = beside() || somewhere(); if (wander) wander.t = t; if (wander && teamed()) tell({ k: 'go', x: r1(wander.x), z: r1(wander.z) }); }
    if (wander && walk(input, wander.x, wander.z, true, wander.y) !== 'going') {
      // over at once, and again: there is no way from here, as on a ledge every way off is a longer drop. Then it takes one
      if (t - wander.t < .6) { wanderAt = t + .4; if (++nowhere > 3) { nowhere = 0; drop = 12; dropTill = t + 10; steps.clear(); say('no way from here but a long drop: taking it'); } } else nowhere = 0; wander = null; sweep = { t, yaw: P.yaw };
    }
  }
  // at an ammo pile the reload key is held till its ring is full (web/guns.js: 1.2 s)
  const code = (id, def) => (window.__SALTLINE_KB ? window.__SALTLINE_KB.code(id) : def);
  function letGo(r) { if (r && r.t) key('keyup', r.code); return null; }
  function restocking(t) {
    const r = restock; if (!r.t) { r.t = t; r.code = code('reload', 'KeyR'); key('keydown', r.code); } else if (t - r.t > 1.8) { restock = letGo(r); say('at the ammo pile: restocked if it was not empty'); if (order && order.ammo) over(); }
  }
  // a place to search next: of the places players come into the map, the nearest not looked at lately. All those in clear sight count as looked at
  const looked = new Map();
  function places() {
    const g = G(), P = g.player.pos; const l = (g.level.enemySpawns || []).filter(s => s && s.pos && s.type === 'ground').map((s, i) => ({ i, x: s.pos.x, y: s.pos.y, z: s.pos.z, d: Math.hypot(s.pos.x - P.x, s.pos.z - P.z) }));
    for (const s of l) { const p = V(s.x, s.y + 1.2, s.z); if (s.d < 3 || (s.d < 40 && inView(p) && g.physics.lineOfSight(g.player.eye, p))) looked.set(s.i, g.time.t); }
    for (const R of allies()) if (R.alive) for (const s of l) if (Math.hypot(s.x - R.pos.x, s.z - R.pos.z) < 12) looked.set(s.i, g.time.t);      // a mate is there: no need to look
    return l;
  }
  function somewhere(any) {
    const g = G(), l = places();
    if (l.length) { const t = g.time.t, open = l.filter(s => s.d > 8), free = any ? open : open.filter(s => !taken(s.x, s.z, 12)), far = free.length ? free : open, s = any ? far[Math.floor(Math.random() * far.length)] : far.sort((a, b) => (a.d - b.d) + 100 * ((t - (looked.get(a.i) ?? -90) > 45 ? 0 : 1) - (t - (looked.get(b.i) ?? -90) > 45 ? 0 : 1)))[0]; if (s) { looked.set(s.i, t); return { x: s.x, y: s.y, z: s.z }; } }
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
    else if (t - n.t > .25) { key('keyup', n.code); blast = { x: n.x, z: n.z, until: t + 3.6 }; nade = null; say('threw a grenade'); tell({ k: 'frag', x: r1(n.x), z: r1(n.z) }); }
  }
  function arc(x, y, z) {
    const e = G().player.eye, D = Math.hypot(x - e.x, z - e.z); let best = 0, err = 1e9;
    for (let p = -1.2; p <= 1.2; p += .02) {
      const vx = Math.cos(p) * 19, vy = Math.sin(p) * 19 + 5, tt = D / vx, h = e.y + vy * tt - 10 * tt * tt, d = Math.abs(h - y);
      if (d < err) { err = d; best = p; }
    }
    return { pitch: best, err, D };
  }

  /* ---------------------------------------------------------------- the team (Team deathmatch; his, 25 Dec 2026: agents on a
     side talk to each other). An AI reads its messages seconds apart and the page plays every frame, so there are two layers.
     The page calls out by itself what a player would say into a mic: somebody seen, help, a frag, where it goes and where it
     holds; and the pages of its team mates act on it at once: the two nearest come, the second from the side, and nobody
     searches or holds where a mate already is. Over that the AI makes plans (plan attack, hold, group: every agent of the side
     carries them out, an attack from all sides on the same second) and writes words (say).
     It all goes through the room, which passes it on to this side only (src/worker.js, team talk).
     It gives nobody away more than a mate's voice would: said only of who the caller sees or just saw, a moment after, a
     few metres off, and good for some seconds. It never goes into contacts, which are what this agent saw itself */
  const TALK = {
    speak: [.5, .9], heed: [.3, .6],                // seconds from the first shot it could fire to having said so; and from hearing it to acting on it
    off: 2.5, again: 5, gap: .8, fresh: 8,          // metres a place is off; seconds until the same one is called again, between two calls, and that a call is worth acting on
    help: 40, helps: 12,                            // under this health it calls for help, and no more often than this
    come: 60, two: 2,                               // from how far mates come, and how many
    claim: 25, apart: 9,                            // seconds a place a mate goes to counts as taken, and metres round it
  };
  /* Stronger by its head, not by its aim (his, 25 Dec 2026: "stronger, but less load on the agent"; SKILL is his to
     set). In 728 fights of agents on Maram the health and the rounds each came in with decided most: 56% won at full
     health, 35% at three quarters, 30% at half; 34% with under ten rounds in the rifle. So with nobody in sight it heals and
     reloads before the next fight. Against the same agents without it, on starts not used to choose it: 48 rounds won and 14
     lost three a side (1.15 kills to 1), 20 and 7 five a side (1.06 to 1). Only in Team deathmatch, where a death is a point for the others: in
     Deathmatch only one's own kills count, and the waiting cost more of them than it saved. Turn one off here to have them easier.
     29 Dec 2026: jobs (roles) and a commander (lead), on the real collision of four maps, against the agents of that morning, on
     starts not used to choose anything: five a side 105 rounds won and 81 lost (Area 51 30 to 16, Maram 31 to 16, Colosseum 28
     to 20, but Alpine 16 to 29), four a side, where nobody commands, 103 to 79. With three the jobs won nothing. The commander
     without the jobs: even. Jobs that also set the way to play (all hunting) were no better, and an agent nobody told how to
     play is to choose for itself (his, 24 Dec). Against agents that all just hunt, on Maram, it was even (45 to 49).
     What counted: a commander that sits on
     a roof with no view of the fight loses, so it asks what a roof overlooks (LOOK), and comes down when it showed nobody.
     look: mates turn towards a call if they could see the place. danger (off): not alone to where two mates just went down;
     going round, waiting there and holding in front of it won nothing either. Nor did ducking away to reload, or keeping
     the gun on the called place on the way there.
     Tried on the same bench (scripts/team-bench.mjs) and left out, as they won nothing: falling back in the middle of a fight,
     a captain that calls plans by itself, going about in twos, the first to come waiting for the second, all on one target,
     and the last stretch at a walk with the gun up. Running for cover with the back turned lost */
  const PLAYS = { heal: true, load: true, danger: false, roles: true, lead: true, look: true };
  const HEAL = { under: 75, whole: 95, far: 14 };      // health: under this it heals, till it is this whole; metres to a place out of sight
  const PLAN = { attack: 25, hold: 45, group: 30 }; // seconds a plan is followed (an attack: from its start)
  const calls = new Map(), claims = new Map(), spoken = new Map(), muted = new Set(), words = [], waiting = new Set();     // calls: opponents mates told of { name, x, z, t, by, from, help, done }; claims: what a mate is up to { k, x, z, t }; words: { from, s, at, read }
  /* Standing orders (his, 25 Dec 2026: less for the agent to do): the AI says once what to do when, and the page does it at once,
     each time, instead of waking the AI to be told. Only its own AI can give them: nothing a team mate sends gets here */
  const WHEN = { hurt: 'badly hurt', seen: 'you see somebody', help: 'a mate calls for help', back: 'back in play after you went down', behind: 'three kills behind or more', ahead: 'three kills ahead or more', late: 'the last minute of the round', quiet: 'nobody met for half a minute', start: 'a round begins' };
  const MAY = ['attack', 'goto', 'look', 'play', 'camp', 'peek', 'cover', 'grenade', 'reload', 'gun', 'hold', 'plan', 'call', 'tell', 'follow', 'stop'], RULES = 8, AGAIN = 10;      // orders that may stand; how many; and seconds before the same one is carried out again
  const level = {}; let queue = [], levelAt = 0;
  function due(on) { if (order && order.do === 'stop') return; for (const r of rules) if (r.on === on && !(clock - r.t < AGAIN)) { r.t = clock; queue.push(r); } }
  function standing() {
    if (clock > levelAt) {
      levelAt = clock + 1; if (rules.length) { const left = (ROUND - Date.now() % CYCLE) / 1000, by = behind(myRow()), now = { behind: by >= 3, ahead: by <= -3, late: left > 0 && left < 60, quiet: clock - metAt > 30 }; for (const k in now) { if (now[k] && !level[k]) due(k); level[k] = now[k]; } }
    }
    for (const r of queue.splice(0)) { const was = order, base = was && (was.rule ? was.after : was), said = String(one(r.do)).split('\n')[0]; if (order && order !== was) { order.rule = true; if (base) order.after = { ...base, after: null }; } say(`when ${r.on}: ${said}`); }
  }
  // an order has run its course: on with what it did before a standing order came in between, else the AI hears of it
  function over(why) { const o = order, a = o && o.after; newOrder(a || null); if (!a && !(o && (o.told || o.rule))) ring(why || 'your order is done', true); }
  let fallen = false, roundWas = null, inbox = [], plan = null, helpAt = 0, callAt = 0, hitAt = -9, heardFrom = null, was = '';
  const teamed = () => { const m = M(); return !!(m && m.live && m.mode === 'tdm' && (m.team === 0 || m.team === 1)); };
  // (asked for many times in a frame, so it is made once for each)
  let side = NONE, sideAt = -1; const allies = () => { const t = G().time.t; if (t !== sideAt) { sideAt = t; const m = M(); side = teamed() ? [...m.players()].filter(R => R.pr && !R.away && R.tm === m.team) : NONE; } return side; };
  const bot = R => String(R.name || '').endsWith(TAG);                    // people hear nothing of this, so nothing is left to them
  const line = () => window.__net && window.__net.room && window.__net.room();
  const roomNow = () => { const r = line(); return r && r.serverNow ? r.serverNow() : Date.now(); };
  // (where it goes and holds: once a second at most. One that could not get off a ledge chose a new place every frame and said so
  // each time, 8,000 times in nine minutes on Area 51: the room closes a line that talks that much)
  const saidAt = {}; const tell = d => { const r = teamed() && line(); if (!(r && r.team)) return false; if (d.k === 'go' || d.k === 'spot') { const t = performance.now(); if (t - (saidAt[d.k] ?? -1e9) < 1000) return false; saidAt[d.k] = t; } return !!r.team(d); };
  const about = v => r1(v + (Math.random() + Math.random() - 1) * TALK.off);
  const plain = s => [...String(s ?? '').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, 200).join('');
  // wakes whoever waits (the order wait)
  // big: something for the AI to decide. The rest the page sees to by itself, and it wakes only a wait that asked for all
  const ring = (why, big) => { for (const f of [...waiting]) if (big || f.all) f(why); };
  // is a place a mate's already: they stand there, or said they go there
  const taken = (x, z, far = TALK.apart) => allies().some(R => { if (!R.alive) return false; const c = claims.get(R.peer); return Math.hypot(R.pos.x - x, R.pos.z - z) < far || c && G().time.t - c.t < TALK.claim && Math.hypot(c.x - x, c.z - z) < far; });

  // what comes from the room: { from, now, d }. Calls are acted on a moment later (heed); words and plans are for the AI too
  function hearTeam(m) {
    const d = m.d, mine = m.from === M()?.peer; if (!teamed()) return;
    const R = mine ? null : allies().find(R => R.peer === m.from); if (!mine && (!R || muted.has(R.peer))) return;
    if (d.k === 'plan') { planned(d, m.from, mine ? 'you' : R.name); return; }
    if (mine) return; if (d.k === 'me') { if (!crew.has(m.from)) { toldAt = Math.min(toldAt, roomNow() / 1000 - 11.5); if (!chief) fullAt = 0; } crew.set(m.from, { ...d, at: roomNow() }); return; } if (d.k === 'do') { ordered(d, m.from, R.name); return; }
    if (d.k === 're') { if (d.to === M().peer) say(`${R.name}: ${d.ok ? 'on it' : 'cannot, busy'} (${ORDERS[d.a] || d.a})`); return; }
    if (d.k === 'text') { const s = plain(d.s); if (!s) return; words.push({ from: R.name, s, at: Date.now(), read: false }); if (words.length > 8) words.shift(); ring(`a message from ${R.name}`, true); return; }
    if (Number.isFinite(d.x) && Number.isFinite(d.z)) { const t = G().time.t; inbox.push({ d, from: m.from, by: R.name, t, due: t + rnd(...TALK.heed) }); if (inbox.length > 40) inbox.shift(); }
  }
  function heed(t) {
    if (!inbox.length) return; const now = inbox.filter(i => i.due <= t); if (!now.length) return; inbox = inbox.filter(i => i.due > t); const P = G().player;
    for (const { d, from, by, t: at } of now) {
      if (d.k === 'go' || d.k === 'spot') claims.set(from, { k: d.k, x: d.x, z: d.z, t: at });
      else if (d.k === 'frag') { if (Math.hypot(d.x - P.pos.x, d.z - P.pos.z) < 11 && (!blast || t > blast.until - 1)) blast = { x: d.x, z: d.z, until: at + 3.6 }; }
      else if (t - at < TALK.fresh) {
        const help = d.k === 'help', R = d.who && [...M().players()].find(R => R.peer === d.who && R.tm !== M().team), k = help ? 'help ' + from : R ? d.who : 'by ' + from;
        if (boss()) scenes.push({ x: d.x, z: d.z, t: at }); calls.set(k, { name: help ? by : R ? R.name : 'somebody', x: d.x, z: d.z, t: at, by, from, help, lost: d.k === 'lost', done: false });
        if (lead && lead.call === k && !help) { const s = room(d.x, d.z); calls.get(k).done = true; if (s) lead = lead.then ? { ...lead, then: s, t: at } : { ...lead, ...s, t: at }; }      // it is on its way there: the place is newer
        if (help) { say(`${by} calls for help at ${d.x} ${d.z}`); ring(`${by} calls for help`); due('help'); }
        else if (!target && !gaze && Math.hypot(d.x - P.pos.x, d.z - P.pos.z) < TALK.come && (post && post.since || PLAYS.look && !restock && G().physics.lineOfSight(P.eye, V(d.x, floorAt(d.x, d.z, P.pos.y + 2) + 1.3, d.z)))) alert = { yaw: bearing(d.x, d.z), from: t, until: t + 1.6 };      // from its spot it looks that way
      }
    }
  }
  // what it says by itself
  function speak(t) {
    const P = G().player;
    for (const [k, c] of contacts) {
      if (!c.vis || t < callAt || t - c.since < c.react + c.speak || t - (spoken.get(k) ?? -99) < TALK.again) continue;
      const known = calls.get(k); if (known && t - known.t < 2.5 && Math.hypot(known.x - c.x, known.z - c.z) < 8) continue;      // a mate has just said it
      spoken.set(k, t); callAt = t + TALK.gap; if (boss()) scenes.push({ x: c.x, z: c.z, t }); tell({ k: 'see', x: about(c.x), z: about(c.z), who: k });
    }
    if (P.health < TALK.help && (target || t - hitAt < 2) && t > helpAt) { helpAt = t + TALK.helps; tell({ k: 'help', x: r1(P.pos.x), z: r1(P.pos.z) }); }
  }
  // it went down: where the one was that it saw last
  function fell() {
    let last = null, who = ''; const t = G().time.t; for (const [k, c] of contacts) if (t - c.t < 4 && (!last || c.t > last.t)) { last = c; who = k; }
    if (last) tell({ k: 'lost', x: about(last.x), z: about(last.z), who }); if (plan && plan.p === 'attack' && roomNow() > plan.at) plan = null; ring('you went down'); fallen = true; endJob(); const P = G().player.pos; downs.push({ x: P.x, z: P.z, t, peer: M().peer }); if (boss() && post && post.since && post.high) { const q = post, by = p => Math.hypot(p.x - q.x, p.z - q.z) < 9 && Math.abs(p.y - q.y) < 2; roofs.push({ x: q.x, y: q.y, z: q.z }); if (roofs.filter(by).length > 1) for (const p of [...posts, ...(looks || [])]) if (by(p)) held4.set(p.key, t + 60); }
  }
  /* The call this agent is to answer, if any. Every page reckons the same from the same positions, so nothing need be
     agreed: the two agents nearest to the place go, but for the one who called and those in a fight of their own */
  const fighting = (peer, t) => [...calls.values()].some(c => c.from === peer && !c.lost && t - c.t < 3);
  function wanted(t, help) {
    let best = null, top = -1e9; const P = G().player.pos, me = M().peer;
    for (const [k, c] of calls) {
      if (t - c.t > TALK.fresh) { calls.delete(k); continue; } if (c.done || help && !c.help) continue;
      const d = Math.hypot(c.x - P.x, c.z - P.z); if (d > TALK.come) continue;
      const first = allies().filter(R => { if (!R.alive || !bot(R) || R.peer === c.from || fighting(R.peer, t)) return false; const e = Math.hypot(c.x - R.pos.x, c.z - R.pos.z); return e < d - .5 || Math.abs(e - d) <= .5 && R.peer < me; });
      if (first.length >= TALK.two + (role === 'cover' ? 1 : 0)) continue; const score = (c.help ? 40 : 0) - d - (t - c.t) * 2; if (score > top) { top = score; best = { ...c, k, mate: first[0] }; }
    }
    return best;
  }
  function respond(c, t) {
    const call = calls.get(c.k), P = G().player.pos; if (call) call.done = true;
    const at = c.help && [...calls.values()].find(x => !x.help && x.from === c.from && t - x.t < TALK.fresh) || c, s = room(at.x, at.z); if (!s) return;      // help: at the one they fight, if they said where
    let via = null;                                // the second to come goes round, on the side away from the first
    if ((c.mate || role === 'flank') && !style().watch) { const a = Math.atan2(P.z - s.z, P.x - s.x), b = c.mate ? Math.atan2(c.mate.pos.z - s.z, c.mate.pos.x - s.x) : a + (Math.random() < .5 ? .1 : -.1); via = aside(s, wrap(a - b) < 0 ? -1 : 1, 14); }
    lead = { ...(via || s), t: c.t, what: 'called', by: c.by, help: !!c.help, call: c.k, then: via ? s : null }; tell({ k: 'go', x: r1(s.x), z: r1(s.z) });
  }

  /* A plan. The caller's page sends the place, the side the team comes from and how long the way there takes; the room stamps
     the start; and each page works out its own part from where everybody stands. An order from its own AI comes first */
  // In an open match the mates are strangers: there a plan of theirs moves nobody who has not said follow on
  const obeys = () => follow === 'on' || follow !== 'off' && place() === 'private', willing = () => plan.from === M().peer || obeys();
  const idle = () => !order || order.do === 'attack' && order.who === 'nearest';      // no order of its own that a mate's would break
  const follows = () => !!plan && teamed() && willing() && idle();
  const planText = (p = plan) => (p.p === 'group' ? `group on ${p.by === 'you' ? 'you' : p.by}` : `${p.p} ${p.x} ${p.z}`);
  function planned(d, from, by) {
    if (d.p === 'free') { if (plan) { endPlan(); say(`${by} called the plan off`); ring('the plan is off'); } return; }
    if (!Object.hasOwn(PLAN, d.p)) return; endPlan();
    endJob(); offer = null; plan = { p: d.p, x: d.x, z: d.z, a: d.a || 0, at: d.at, end: d.at + PLAN[d.p] * 1000, by, from, map: maps().id };
    say(`plan by ${by}: ${planText()}${d.p === 'attack' ? `, all together in ${Math.max(0, Math.round((d.at - roomNow()) / 1000))} s` : ''}${follows() ? '' : ' (you do not follow it: ' + (willing() ? 'you have an order of your own)' : follow === 'off' ? 'follow is off)' : 'an open match: say follow on to take part)')}`); if (by !== 'you') ring(`a plan by ${by}`, willing() && !follows());
    if (follows()) { path = trip = finder = lead = wander = post = null; leaning = 0; }
  }
  function endPlan(why) { if (!plan) return; const own = follows(); plan = null; if (own) { path = trip = finder = wander = post = null; leaning = 0; } if (why) say(why); }
  // its place in an attack: the agents of the side stand round the target on the side they come from, in the order they already stand
  function slot() {
    const P = G().player.pos, me = M().peer, l = [{ peer: me, x: P.x, z: P.z }, ...allies().filter(R => R.alive && bot(R)).map(R => ({ peer: R.peer, x: R.pos.x, z: R.pos.z }))];
    for (const q of l) q.o = wrap(Math.atan2(q.z - plan.z, q.x - plan.x) - plan.a); l.sort((p, q) => p.o - q.o || (p.peer < q.peer ? -1 : 1));
    const n = l.length, i = l.findIndex(q => q.peer === me), wide = (n < 2 ? 0 : n === 2 ? 110 : n === 3 ? 140 : 200) * DEG, a = plan.a + (n < 2 ? 0 : (i / (n - 1) - .5) * wide), S = style(), r = S.watch ? 32 : S.reach < 20 ? 13 : 18;
    return { ...(room(plan.x + Math.cos(a) * r, plan.z + Math.sin(a) * r) || { x: P.x, z: P.z }), a };
  }
  // one frame of it; false when there is nothing to do for it now, and the agent plays as it always does
  function together(input, t, foe, S) {
    const now = roomNow(), P = G().player; if (now > plan.end || plan.map !== maps().id) { endPlan('the plan has run its time'); return false; }
    if (plan.p === 'hold') { steady(input, t, foe, S, null, plan); return true; }
    if (plan.p === 'group') {
      if (plan.from === M().peer) return false; const R = allies().find(R => R.peer === plan.from); if (!R || !R.alive) { endPlan(`${plan.by} is down: the plan is over`); return false; }
      if (foe) { hunt(input, t, foe, null, S); return true; } supplies(t, true);
      if (Math.hypot(R.pos.x - P.pos.x, R.pos.z - P.pos.z) > (plan.near ? 9 : 5)) { plan.near = false; walk(input, R.pos.x, R.pos.z, true, R.pos.y); } else { plan.near = true; path = null; if (!sweep && t > glanceAt) { glanceAt = t + rnd(2, 4); sweep = { t, yaw: P.yaw }; } }
      return true;
    }
    if (foe) { hunt(input, t, foe, null, S); return true; } supplies(t, true);
    plan.slot ||= slot();
    if (now < plan.at || S.watch) {               // round to its side, and there it waits for the start. A sniper stays and covers the others
      if (!plan.there) { if (walk(input, plan.slot.x, plan.slot.z, true) !== 'going') { plan.there = true; path = trip = finder = null; } } else { heading = bearing(plan.x, plan.z); glanceAt = t + 2; input.crouch = true; }
      return true;
    }
    plan.goal ||= room(plan.x + Math.cos(plan.slot.a) * 2, plan.z + Math.sin(plan.slot.a) * 2) || { x: plan.x, z: plan.z };
    if (walk(input, plan.goal.x, plan.goal.z, true) !== 'going') { sweep = { t, yaw: P.yaw }; endPlan('reached the place of the attack'); }
    return true;
  }
  // sends a plan: the place, the side they come from (the middle of where they stand, seen from it) and the time the furthest of them needs. Gives that time, or -1 if it did not go out
  function callPlan(p, at) {
    if (p === 'group' || p === 'free') return tell({ k: 'plan', p, w: 0 }) ? 0 : -1;
    const l = [G().player, ...allies().filter(R => R.alive && bot(R))].map(q => ({ x: q.pos.x - at.x, z: q.pos.z - at.z })), ax = l.reduce((s, q) => s + q.x / (Math.hypot(q.x, q.z) || 1), 0), az = l.reduce((s, q) => s + q.z / (Math.hypot(q.x, q.z) || 1), 0), w = p === 'attack' ? Math.round(clamp(Math.max(...l.map(q => Math.hypot(q.x, q.z))) / 4 + 2, 4, 20)) : 0;
    return tell({ k: 'plan', p, x: r1(at.x), z: r1(at.z), a: Math.atan2(az, ax), w }) ? w : -1;
  }
  /* ---------------------------------------------------------------- orders to team mates (his, 29 Dec 2026: what one says has
     to change what the others do). The sender's page turns words into one of a few orders (phrase); the room checks each and
     passes it on (kind do); the mate's page starts it within a moment, or not at all, and answers (re). Free words are still
     never carried out by who reads them. A mate's order lives in job, apart from order, which is this agent's own: it is not
     kept over a reload, and healing and help go on beside it. An order of its own comes first; a mate's then waits a little */
  const ORDERS = { push: 'push', hold: 'hold', cover: 'cover', flank: 'flank', fall: 'fall back', group: 'regroup', free: 'carry on' };
  const LAST = { push: 25, hold: 25, cover: 25, flank: 30, fall: 8, group: 20 }, START = 10;      // seconds each goes on, and how long one waits to be started
  let job = null, offer = null;
  const jobText = j => (j.a === 'cover' ? `cover ${j.whose}` : j.a === 'group' ? `regroup${j.x === undefined ? ` on ${j.by}` : ` at ${j.x} ${j.z}`}` : j.a === 'flank' ? `flank ${j.s ? (j.s > 0 ? 'left ' : 'right ') : ''}to ${j.x} ${j.z}` : ORDERS[j.a] + (j.x === undefined ? '' : ` ${j.x} ${j.z}`));
  function endJob(why) { if (!job) return; job = null; path = trip = finder = lead = wander = post = null; leaning = 0; if (why) say(why); }
  function ordered(d, from, by) {
    const me = M().peer, o = d.l.find(l => l.to === me) || d.l.find(l => !l.to); if (!o || d.c && (plan || from !== chief)) return; const answer = ok => { if (!d.c) tell({ k: 're', to: from, a: o.a, ok }); };
    if (!obeys()) { say(`${by} asks you to ${ORDERS[o.a]}: you do not follow (${follow === 'off' ? 'follow is off' : 'an open match: say follow on to take part'})`); answer(0); return; }
    if (o.a === 'free') { offer = null; if (job) endJob(`${by}: carry on`); return; }
    const R = o.a === 'cover' && (o.who === me ? null : allies().find(R => R.peer === o.who)); if (o.a === 'cover' && !R) return;
    const j = { a: o.a, by, from, c: d.c, till: roomNow() + START * 1000, ...(o.at ? { x: o.at[0], z: o.at[1] } : {}), ...(R ? { who: o.who, whose: R.name } : {}), ...(o.s ? { s: o.s } : {}) };
    if (idle()) take(j); else { offer = j; answer(0); if (!d.c) { say(`${by} asks you to ${jobText(j)}: you have an order of your own`); ring(`${by} asks you to ${jobText(j)}`, true); } }
  }
  function take(j) {
    offer = null; const end = roomNow() + LAST[j.a] * 1000;
    if (job && job.a === j.a && job.from === j.from && job.who === j.who && (j.x === undefined || Math.hypot(j.x - job.x, j.z - job.z) < 6)) { job.end = end; return; }      // the same again: it goes on
    endJob(); path = trip = finder = lead = wander = post = null; leaning = 0; job = { ...j, end, map: maps().id }; if (!j.c) tell({ k: 're', to: j.from, a: j.a, ok: 1 }); if (!j.c) say(`${j.by}: ${jobText(j)}`); ring(`${j.by} tells you to ${jobText(j)}`);
  }
  function offered() { if (roomNow() > offer.till) offer = null; else if (idle()) take(offer); }
  // the way round to a place, by the side: 1 left, -1 right as one goes there. Null when it is too near for that
  function aside(s, side, far) { const P = G().player.pos, a = Math.atan2(P.z - s.z, P.x - s.x), r = Math.min(far, Math.hypot(P.x - s.x, P.z - s.z) * .6); return r > 6 ? room(s.x + Math.cos(a + 1.2 * side) * r, s.z + Math.sin(a + 1.2 * side) * r) : null; }
  // beside a mate: up to him when he is far or out of sight, else watching his way and his back in turns
  function near1(input, R, t, far) {
    const P = G().player, d = Math.hypot(R.pos.x - P.pos.x, R.pos.z - P.pos.z), see = d < 3 || t < (job.seen || 0) || (job.look || 0) > t || G().physics.lineOfSight(P.eye, V(R.pos.x, R.pos.y + 1.4, R.pos.z));
    if (see && !((job.look || 0) > t)) { job.look = t + .4; job.seen = t + 1.5; }
    if (d > (job.near ? far + 4 : far) || !see) { job.near = false; walk(input, R.pos.x, R.pos.z, true, R.pos.y); return; }
    job.near = true; path = null; if (t > (job.turn || 0)) { job.turn = t + rnd(1.5, 3); job.back = !job.back; } heading = R.yaw + (job.back ? 2.4 : 0); glanceAt = t + 2; if (d < 2.5) { const x = P.pos.x - R.pos.x, z = P.pos.z - R.pos.z; if (clear(x, z, 1)) go = { x, z }; }
  }
  // one frame of it; false when it is over
  function doing(input, t, foe, S) {
    const j = job, P = G().player.pos; if (roomNow() > j.end || j.map !== maps().id || !idle()) { endJob(j.c ? '' : `done: ${jobText(j)}`); return false; }
    if (j.a === 'hold') { steady(input, t, foe, S, null, j); return true; }
    if (j.a === 'fall') {                       // with somebody in sight it backs away with the gun on them, never with its back turned
      if (foe) { hunt(input, t, foe, null, { ...S, near: 30, far: 1e9 }); return true; } supplies(t, true);
      if (!j.to) { const from = [...contacts.values()].filter(c => t - c.t < 6).concat([...calls.values()].filter(c => !c.help).map(c => ({ x: c.x, y: P.y, z: c.z }))); j.to = j.x !== undefined ? { x: j.x, z: j.z } : from.length && shelter(from, 24) || { x: P.x, y: P.y, z: P.z }; }
      if (!j.there) { if (walk(input, j.to.x, j.to.z, true, j.to.y) !== 'going') { j.there = true; path = trip = finder = null; sweep = { t, yaw: G().player.yaw }; } } else input.crouch = true; return true;
    }
    if (foe) { hunt(input, t, foe, null, S); return true; }
    if (j.a === 'cover' || j.a === 'group' && j.x === undefined) {
      const R = allies().find(R => R.peer === (j.who || j.from)); if (!R || !R.alive) { endJob(j.c ? '' : `${j.whose || j.by} is down`); return false; }
      supplies(t, true); const c = j.a === 'cover' && [...calls.values()].find(c => c.from === j.who && !c.done && t - c.t < TALK.fresh); if (c && !lead) respond({ ...c, k: [...calls].find(([, x]) => x === c)[0] }, t); if (lead) { hunt(input, t, null, null, S); return true; } near1(input, R, t, j.a === 'cover' ? 9 : 5); return true;
    }
    // push, flank and regroup at a place: hunt goes there as to any place somebody was seen, and after what it sees on the way
    if (Math.hypot(j.x - P.x, j.z - P.z) < 3 || j.sent > 3) { sweep ||= { t, yaw: G().player.yaw }; endJob(j.c ? '' : `at ${j.x} ${j.z}`); return false; }
    if (!lead) { const s = room(j.x, j.z) || { x: j.x, z: j.z }, via = j.a === 'flank' && !j.sent && aside(s, j.s || (M().peer < j.from ? 1 : -1), 18); j.sent = (j.sent || 0) + 1; lead = { ...(via || s), t, what: 'called', by: j.by, minded: true, then: via ? s : null }; tell({ k: 'go', x: r1(s.x), z: r1(s.z) }); }
    hunt(input, t, null, null, S); return true;
  }

  /* Where mates went down (his, 29 Dec 2026: they die in the same place one after the other). Each page counts it for itself
     from what it sees of its own side, so nothing is sent and nothing is known of the opponents. Two in one place within a
     short time make it a hot one. The commander sends nobody straight in there. With PLAYS.danger on, nobody goes in alone
     either, but holds in front of it for some seconds */
  const DANGER = { downs: 2, near: 10, within: 15, keep: 20, alone: 14, wait: 10 };      // how many, within how many metres and seconds; how long it stays hot; a mate this near is company; seconds
  let downs = [], hots = [], hotAt = 0, guard = null; const aliveWas = new Map(), roofs = [];      // roofs: where this one went down as the commander
  function fallenMates(t) {
    for (const R of allies()) { if (aliveWas.get(R.peer) && !R.alive) downs.push({ x: R.pos.x, z: R.pos.z, t, peer: R.peer }); aliveWas.set(R.peer, R.alive); }
    if (t < hotAt) return; hotAt = t + .3; downs = downs.filter(d => t - d.t < 45); hots = [];
    for (const d of downs.slice().reverse()) { if (t - d.t > DANGER.keep || hots.some(h => Math.hypot(h.x - d.x, h.z - d.z) < DANGER.near)) continue; const l = downs.filter(e => d.t - e.t < DANGER.within && e.t <= d.t && Math.hypot(e.x - d.x, e.z - d.z) < DANGER.near); if (l.length >= DANGER.downs) hots.push({ x: l.reduce((s, e) => s + e.x, 0) / l.length, z: l.reduce((s, e) => s + e.z, 0) / l.length, t: d.t }); }
  }
  const hot = (x, z) => hots.find(h => Math.hypot(h.x - x, h.z - z) < DANGER.near + 2);
  function mind(t) {
    const l = lead; l.minded = true; if (!hot(l.x, l.z)) return; const P = G().player.pos, d = Math.hypot(l.x - P.x, l.z - P.z); if (d < 9 || allies().some(R => R.alive && Math.hypot(R.pos.x - P.x, R.pos.z - P.z) < DANGER.alone)) return;
    const k = Math.min(d, 20) / d; guard = { x: l.x + (P.x - l.x) * k, z: l.z + (P.z - l.z) * k, until: t + DANGER.wait, ...room(l.x + (P.x - l.x) * k, l.z + (P.z - l.z) * k) }; lead = null; path = trip = finder = null; say('two of your side went down there: not in alone');
  }

  /* What each agent is about: its gun, whether it was told how to play, whether it takes orders and has one of its own. Said
     when it changes, and now and then. From that every page works out the same split of the jobs, and who commands */
  const crew = new Map(), PACES = { hardcore: 1, mid: 2, steady: 3 }; let told1 = '', toldAt = 0, hello = 0, chief = '', mine1 = false, fullAt = 0, thinAt = 0, role = '', splitAt = '', crewAt = 0;
  const self = () => ({ g: G().weapon.current, p: PACES[pace] || 0, f: obeys() ? 1 : 0, b: idle() ? 0 : 1, l: mine1 ? 1 : 0 });
  const boss = () => mine1 && chief === M().peer && teamed(), agents = () => allies().filter(bot);
  function together1() {
    const t = G().time.t; fallenMates(t); if (t < crewAt) return; crewAt = t + .2; const now = roomNow() / 1000; elect(now); split(now); const s = self(), k = JSON.stringify(s); if (now - toldAt > (k !== told1 ? 1 : agents().some(R => !crew.has(R.peer)) && hello < 6 ? 2.5 : 12) && agents().length && tell({ k: 'me', ...s })) { told1 = k; toldAt = now; hello++; }
  }
  /* The jobs of a side: who goes in, who comes from the side, who stays with them, who keeps back. By the gun first, then by
     how it was told to play; who went down twice lately changes over. Worked out anew every so often, by the room's clock,
     so that all pages do it at the same moment. The job says where it goes, not how it plays: that it still chooses for itself, or its owner did. From
     four agents on: with three a side it won nothing */
  const ROLE = { from: 4, every: 15, text: { push: 'push', flank: 'come from the side', cover: 'cover those who push', back: 'watch from afar' }, side: 14 };
  const SPLIT = [[], [], ['push', 'cover'], ['push', 'flank', 'cover'], ['push', 'push', 'flank', 'back'], ['push', 'push', 'flank', 'cover', 'back']], LIKES = { sniper: { back: 6, cover: 2 }, shotgun: { push: 4, flank: 3 }, rifle: { flank: 1, cover: 1, push: 1 } }, KEEN = [{}, { push: 3, flank: 2 }, {}, { back: 4, cover: 1 }];
  function split(now) {
    const l = [{ peer: M().peer, ...self() }, ...agents().map(R => ({ peer: R.peer, ...(crew.get(R.peer) || {}) }))].filter(q => q.peer !== chief).sort((a, b) => (a.peer < b.peer ? -1 : 1)), n = l.length, key = `${Math.floor(now / ROLE.every)} ${n} ${chief}`;
    if (key === splitAt) return; splitAt = key; const was = role; role = ''; if (PLAYS.roles && agents().length + 1 >= ROLE.from && n > 1 && !boss()) {
      const jobs = [...(SPLIT[n] || [...SPLIT[5], ...Array(n - 5).fill('push')])].map(j => (j === 'back' && !l.some(q => q.g === 'sniper') ? 'cover' : j)), t = G().time.t, fell2 = q => downs.filter(d => d.peer === q.peer && t - d.t < 40).length > 1;
      const fit = (q, j) => ((LIKES[q.g] || {})[j] || 0) + (KEEN[q.p || 0][j] || 0) + (fell2(q) ? { push: -4, flank: -1, cover: 2, back: 2 }[j] : 0);
      // the best match of an agent and a job first, then the best of those left
      while (jobs.length && l.length) { let top = -99, a = 0, b = 0; for (let i = 0; i < l.length; i++) for (let k = 0; k < jobs.length; k++) { const f = fit(l[i], jobs[k]); if (f > top) { top = f; a = i; b = k; } } const [q] = l.splice(a, 1), [j] = jobs.splice(b, 1); if (q.peer === M().peer) role = j; }
    }
    if (role !== was) { if (role) say(`your job in the team: ${ROLE.text[role]}`); }
  }
  // who covers goes about near one who pushes, a little to the side, not behind him
  function beside() {
    if (role !== 'cover') return null; const P = G().player.pos, l = agents().filter(R => R.alive && R.peer !== chief).sort((a, b) => Math.hypot(a.pos.x - P.x, a.pos.z - P.z) - Math.hypot(b.pos.x - P.x, b.pos.z - P.z)); if (!l.length) return null;
    const R = l[0], a = R.yaw + (Math.random() < .5 ? 1.6 : -1.6), s = room(R.pos.x - Math.sin(a) * ROLE.side, R.pos.z - Math.cos(a) * ROLE.side); return s && Math.hypot(s.x - P.x, s.z - P.z) > 5 ? s : null;
  }

  /* The commander (his, 29 Dec 2026): in a side of five agents or more one of them commands. "This guy would mostly probably be
     on top of a building sniping enemies mainly, but it doesn't mean he can't kill in other ways too." It plays steady with the
     sniper from high spots that look over where it happens, and gives the others their jobs, by the same orders as anybody. It
     knows what it sees and what mates call out, no more. All pages agree on who: whoever claims it (l) and is first by id;
     with nobody claiming, the one that fits best does so first. Down or gone, it says nothing and the side splits by itself */
  const LEAD = { way: 'steady', quiet: 6, walk: 45, size: 5, grace: 6, high: 5, reach: 4, far: 60, view: 6, every: 9, gap: 4.5, moved: 10, from: 60, quick: 8, rally: 14 };      // agents it takes; seconds one may be missing; what a high spot, one at the right distance and one with a view are worth; seconds between orders; metres
  let ordersAt = 0, sentAt = -99, sentTo = null, rallyAt = -99;
  const able = q => q.f && q.p !== 1 && q.p !== 2, down1 = () => { const left = (ROUND - Date.now() % CYCLE) / 1000; return left > 0 && left < 60 && behind(myRow()) > 0; };
  function elect(now) {
    const l = agents(), me = M().peer; if (l.length + 1 >= LEAD.size) thinAt = now; else fullAt = 0;
    if (!PLAYS.lead || now - thinAt > LEAD.grace) { if (chief) { if (mine1) say('you command no more: too few agents'); chief = ''; mine1 = false; } return; }
    if (mine1 && !able(self())) mine1 = false; const c = l.filter(R => { const q = crew.get(R.peer); return q && q.l && now - q.at / 1000 < 30; }).map(R => R.peer); if (mine1) c.push(me); c.sort();
    if (c.length) { if (chief !== c[0]) { chief = c[0]; if (mine1 && chief !== me) mine1 = false; const R = l.find(R => R.peer === chief); if (R) say(`${R.name} commands your side`); } fullAt = now; return; }
    chief = ''; fullAt ||= now; const q = [{ peer: me, ...self() }, ...l.filter(R => crew.has(R.peer)).map(R => ({ peer: R.peer, ...crew.get(R.peer) }))].filter(able).sort((a, b) => (b.g === 'sniper') - (a.g === 'sniper') || (b.p === 3) - (a.p === 3) || (a.peer < b.peer ? -1 : 1)), i = q.findIndex(q => q.peer === me);
    if (i < 0 || now - fullAt < (l.every(R => crew.has(R.peer)) ? 1.5 : 14) + i * 4) return; mine1 = true; chief = me; toldAt = 0; job = offer = null; say('you command your side: the page gives the others their jobs. To change them: tell <name>|all push, hold, cover, flank, fall back or regroup');
    if (G().weapon.current !== 'sniper' && !gunTold && !carrying().includes('sniper')) { try { window.__SALTLINE_GUNS.pick('sniper'); say('you get a sniper in your next life'); } catch { /* it commands with the gun it has */ } }
  }
  // where it happens: the opponents it knows of, those near each other and near its mates first; else the middle of its mates
  function known(t) { return [...[...contacts.values()].filter(c => t - c.t < 4), ...[...calls.values()].filter(c => !c.help && t - c.t < TALK.fresh)].map(c => ({ x: c.x, z: c.z })); }
  function front(t) {
    const l = known(t), m = agents().filter(R => R.alive).map(R => R.pos); if (l.length) { const w = p => l.filter(q => Math.hypot(p.x - q.x, p.z - q.z) < 12).length * 12 - (m.length ? Math.min(...m.map(q => Math.hypot(p.x - q.x, p.z - q.z))) : 0); return l.reduce((a, b) => (w(b) > w(a) ? b : a)); }
    return m.length ? { x: m.reduce((s, q) => s + q.x, 0) / m.length, z: m.reduce((s, q) => s + q.z, 0) / m.length, calm: true } : { x: G().player.pos.x, z: G().player.pos.z, calm: true };
  }
  function command(t) {
    if (!boss() || t < ordersAt) return; ordersAt = t + .5; if (plan && follows()) return;
    const l = agents().filter(R => { const q = crew.get(R.peer); return R.alive && q && q.f && !q.b && !muted.has(R.peer); }); if (!l.length) return; const give = l => { if (l.length && tell({ k: 'do', c: 1, l })) { sentAt = t; return true; } return false; }, far = (R, p) => Math.hypot(R.pos.x - p.x, R.pos.z - p.z);
    // two went down in a short time: those who are left near there come back together instead of going in one by one
    const h = hots.find(h => t - h.t < LEAD.quick), near = h ? l.filter(R => far(R, h) < 30) : [];
    if (h && near.length && near.length < 3 && t - rallyAt > LEAD.rally) {
      const m = agents().filter(R => R.alive && far(R, h) >= 14), c = m.length ? { x: m.reduce((s, R) => s + R.pos.x, 0) / m.length, z: m.reduce((s, R) => s + R.pos.z, 0) / m.length } : null, s = c && room(c.x, c.z);
      if (give(near.map(R => ({ to: R.peer, a: 'fall', ...(s && far(R, s) < 40 ? { at: [r1(s.x), r1(s.z)] } : {}) })))) { rallyAt = t; sentTo = null; } return;
    }
    const F = front(t); if (F.calm || t - sentAt < LEAD.gap || sentTo && t - sentAt < LEAD.every && Math.hypot(F.x - sentTo.x, F.z - sentTo.z) < LEAD.moved) return;
    const go4 = l.filter(R => far(R, F) < LEAD.from && !(t - rallyAt < 6 && h && near.includes(R))).sort((a, b) => far(a, F) - far(b, F)).slice(0, 4), at = [about(F.x), about(F.z)]; if (!go4.length) return;
    // a place where a push has just failed is not pushed the same way again: from both sides, and one holds in front of it
    const long = R => crew.get(R.peer).g === 'sniper'; go4.sort((a, b) => long(a) - long(b));      // (another sniper goes last: it holds or covers)
    const jobs = hot(F.x, F.z) ? [{ a: 'flank', s: 1 }, { a: 'flank', s: -1 }, { a: 'hold' }, { a: 'cover' }] : [{ a: 'push' }, { a: 'flank', s: Math.random() < .5 ? 1 : -1 }, { a: 'push' }, { a: 'cover' }];
    if (give(go4.map((R, i) => { const j = jobs[i]; if (j.a === 'cover') return { to: R.peer, a: 'cover', who: go4[0].peer }; if (j.a === 'hold' || long(R)) { const d = far(R, F) || 1, s = room(F.x + (R.pos.x - F.x) / d * (long(R) ? 30 : 18), F.z + (R.pos.z - F.z) / d * (long(R) ? 30 : 18)); return { to: R.peer, a: 'hold', at: s ? [r1(s.x), r1(s.z)] : at }; } return { to: R.peer, ...j, at }; }))) sentTo = { x: F.x, z: F.z };
  }
  // somebody right on top of it while the sniper is not ready: the knife, and the gun again after
  let knifed = 0;
  function blades(t, foe, blade) {
    if (!bagOn()) return; const have = carrying(), i = have.indexOf('knife'), g = have.findIndex(x => x !== 'knife');
    if (!blade && foe && foe.dist < 2.4 && i >= 0 && t > knifed && (t - (trigger.shot ?? -9) < 1.2 || G().weapon.rigs[G().weapon.current].slot.ammo < 1)) { knifed = t + 2.5; window.__SALTLINE_BAG.key(i); }
    else if (blade && knifed && t > knifed - 1.5 && (!foe || foe.dist > 4 || t > knifed + 3) && g >= 0) { knifed = t + .8; window.__SALTLINE_BAG.key(g); }
  }
  // what a line of words tells mates to do, if all of it does: { to, a, x, z, who, s }. Anything else is talk, so "don't push" stays words
  function phrase(line) {
    let s = String(line).toLowerCase().replace(/[.!?]+\s*$/, '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim(), to = '', m; const l = agents(), plain1 = R => R.name.replace(TAG, '').toLowerCase();
    const who = w => l.find(R => plain1(R) === w) || l.find(R => plain1(R).startsWith(w) && w.length > 1), all = /^(all|everyone|everybody|team|guys)[ :]+/.exec(s); if (all) s = s.slice(all[0].length); else { const R = l.filter(R => s.startsWith(plain1(R)) && /^[ :]/.test(s.slice(plain1(R).length))).sort((a, b) => b.name.length - a.name.length)[0] || who((/^([^ :]+)[ :]/.exec(s) || [])[1] || '\n'); if (R) { to = R.peer; s = s.slice(s.startsWith(plain1(R)) ? plain1(R).length : s.search(/[ :]/)).replace(/^[ :]+/, ''); } }
    s = s.replace(/^please /, '').replace(/ please$/, ''); const at = p => { p = (p || '').trim(); if (!p || p === 'nearest' || p === 'them' || p === 'him' || p === 'her') { const c = known(G().time.t)[0] && front(G().time.t); return c ? { x: about(c.x), z: about(c.z) } : null; } if (p === 'here' || p === 'me' || p === 'my place') return { x: G().player.pos.x, z: G().player.pos.z }; const [a, b] = p.split(' '), f = find(b === undefined || Number.isFinite(+a) ? a : p, b); return f && !f.off ? (Number.isFinite(+a) ? f : { x: about(f.x), z: about(f.z) }) : null; };
    const put = (a, p, more) => { const x = p === undefined ? {} : at(p); return x ? { to, a, ...x, ...more } : { to, a, lost: true }; };
    if ((m = /^(?:cover|protect|guard)(?: (.+))?$/.exec(s))) { const w = (m[1] || 'me').trim(), R = w === 'me' ? null : who(w); return w === 'me' || R ? { to, a: 'cover', who: R ? R.peer : M().peer } : /^\S+$/.test(w) ? { to, a: 'cover', lost: true } : null; }
    const P = '((?:-?[\\d.]+ -?[\\d.]+)|here|me|nearest|them|him|her|\\S+)', on = '(?: (?:to|at|on|the))?';
    if ((m = new RegExp(`^(?:push|attack|rush|go in)${on}(?: ${P})?$`).exec(s))) return put('push', m[1] || ''); if ((m = new RegExp(`^(?:hold|defend|stay)${on}(?: ${P})?$`).exec(s))) return put('hold', m[1] || 'here');
    if ((m = new RegExp(`^flank(?: (left|right))?${on}(?: ${P})?$`).exec(s))) return put('flank', m[2] || '', m[1] ? { s: m[1] === 'left' ? 1 : -1 } : {}); if ((m = new RegExp(`^(?:fall back|fallback|retreat|back off)${on}(?: ${P})?$`).exec(s))) return put('fall', m[1]);
    if (/^(?:regroup|group up|group|gather|come to me|on me|to me)$/.test(s)) return { to, a: 'group' }; if ((m = new RegExp(`^(?:regroup|group up|gather)${on} ${P}$`).exec(s))) return put('group', m[1]); if (/^(?:carry on|as you were|free)$/.test(s)) return { to, a: 'free' }; return null;
  }
  // sends it. Gives back what to tell the AI, '' if it was no order
  function giveOrder(line) {
    const o = phrase(line); if (!o) return ''; if (o.lost) return o.a === 'cover' ? 'No team mate by that name.' : 'You know of no opponent now, or not of that one. Give a place: <x> <z>'; if (o.a === 'cover' && o.to === o.who) return 'Nobody covers themselves.'; if (!budget('order', 4, 2)) return 'Too many orders at once: wait a few seconds.';
    const R = o.to && agents().find(R => R.peer === o.to), n = agents().length; if (!n) return 'There is no other agent on your side, and people do not see it.'; const l = { a: o.a, ...(o.to ? { to: o.to } : {}), ...(o.x === undefined ? {} : { at: [r1(o.x), r1(o.z)] }), ...(o.who ? { who: o.who } : {}), ...(o.s ? { s: o.s } : {}) };
    return tell({ k: 'do', l: [l] }) ? `Told ${R ? R.name : n === 1 ? 'your team mate' : `all ${n} of your side`}: ${jobText({ ...o, x: l.at && l.at[0], z: l.at && l.at[1], by: 'you', whose: o.who === M().peer ? 'you' : (agents().find(R => R.peer === o.who) || {}).name })}. The answers come under events.` : LOST_LINE;
  }
  // a new round, another side or a match left: what was said is of no more use
  function fresh() { const m = M(), rd = m && m.live ? m.round : null; if (rd !== roundWas) { if (rd !== null) { due('start'); if (roundWas !== null) ring('a new round', true); } roundWas = rd; } const k = teamed() ? `${m.round} ${m.team} ${maps().id}` : ''; if (k === was) return; was = k; inbox = []; calls.clear(); claims.clear(); spoken.clear(); plan = job = offer = null; downs = []; hots = []; aliveWas.clear(); splitAt = ''; role = ''; helpAt = callAt = 0; if (!k) words.length = 0; }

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
    const c = near([...calls.values()].filter(c => !c.help && G().time.t - c.t < TALK.fresh && called(c, a))); if (c) return { x: c.x, z: c.z, label: c.name };      // a mate told of them
    const mate = mates().find(m => m.name.toLowerCase().includes(a)); return mate ? { x: mate.x, z: mate.z, label: mate.name } : null;
  }
  const ammoSpots = () => ((window.__SALTLINE_GUNS && window.__SALTLINE_GUNS.ammo) || []).map(s => { const p = s.pos || s; return { x: r1(p.x), z: r1(p.z), there: !s.pile || s.pile.visible !== false }; });
  const nearAmmo = () => { const P = G().player.pos; return ammoSpots().filter(s => s.there).sort((p, q) => Math.hypot(p.x - P.x, p.z - P.z) - Math.hypot(q.x - P.x, q.z - P.z))[0]; };
  const mates = () => { const m = M(); return m && m.live && m.mode === 'tdm' ? [...m.players()].filter(R => R.pr && R.tm === m.team).map(R => ({ name: R.name, x: r1(R.pos.x), z: r1(R.pos.z), alive: R.alive, health: R.hp, ...upTo(R) })) : []; };
  const upTo = R => { const t = G().time.t, c = claims.get(R.peer); return !R.alive ? {} : fighting(R.peer, t) ? { doing: 'fighting' } : c && t - c.t < TALK.claim ? { doing: `${c.k === 'go' ? 'going to' : 'holding'} ${c.x} ${c.z}` } : {}; };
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
      const best = shelter(from, 24);
      if (!best) return 'No cover found within 24 m.'; newOrder({ do: 'cover', x: best.x, y: best.y, z: best.z }); return `Taking cover ${best.r} m away.`;
    },
    play(how = '') {
      how = String(how).toLowerCase(); how = { slow: 'steady', hard: 'hardcore', mixed: 'mid', middle: 'mid', medium: 'mid', balanced: 'mid', auto: 'own', random: 'own', any: 'own' }[how] || how;
      if (how !== 'own' && !Object.hasOwn(PACE, how)) return `Say: play hardcore (${PACE.hardcore}), play mid (${PACE.mid}), play steady (${PACE.steady}) or play own (a random one, and you change it by yourself as the match goes).`;
      pace = how === 'own' ? '' : how; mood = null; roam = 0; if (order && order.do === 'attack') newOrder(null); else keepOrder(); post = path = trip = finder = null;
      if (!pace) return `You play as you see fit: a way picked at random, and you change it by yourself as the match goes.${M() && M().live ? ` Now: ${paceNow()}.` : ''}`; return `You play ${how}: ${PACE[how]}.${place() === 'solo' ? ' Against machines you always hunt.' : ''}`;
    },
    camp(where = '') {
      const no = inGame(); if (no) return no; if (!M().live) return 'Camping is for matches against players.'; where = String(where).toLowerCase(); newOrder({ do: 'camp', high: where === 'high' || where === 'roof', here: where === 'here', yaw: gaze ? gaze.yaw : undefined });      // (look, then camp here in one line: it faces what it was told to look at)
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
      gunTold = true; keepOrder();
      const have = carrying(), all = [...new Set([...have, ...window.__SALTLINE_GUNS.list.map(g => g.id || g)])];
      if (!all.includes(id)) return `Guns: ${all.join(', ')}. You carry: ${have.join(', ')}.`;
      if (!no && have.includes(id)) { if (bagOn()) window.__SALTLINE_BAG.key(have.indexOf(id)); else w.switchTo(id); return `Switching to the ${id}. How it is played: ${styleOf(id).text}.`; }
      if (id === 'knife' || id === 'pistol') return `You do not carry a ${id}.`;
      window.__SALTLINE_GUNS.pick(id); return `You get the ${id} in your next life. How it is played: ${styleOf(id).text}.`;
    },
    use() { const no = inGame(); if (no) return no; newOrder({ do: 'use' }); taps.add('interact'); held.set('interact', G().time.t + 5); return 'Holding use for five seconds.'; },
    hold(v = 'on') { holdFire = v === true || v === 'on'; keepOrder(); return holdFire ? 'Holding fire unless told to attack.' : 'Firing at opponents in sight.'; },
    name(...n) { const c = clean(n.join(' ')); if (!c) return 'Say: name <your name>'; ss.set(NAME, c); return `You are ${c}${TAG} from the next page load (join does one).`; },
    // Gives back text, short, as an AI reads every word of it. A wait takes the place of the one before: that one's caller has gone
    wait(...a) {
      const all = a.some(x => /^all$/i.test(x)), s = clamp(+a.find(x => +x > 0) || 20, 1, 300), from = performance.now(), unread = words.find(w => !w.read);
      for (const f of [...waiting]) f(null);
      return new Promise(done => {
        let id = 0; const f = why => { waiting.delete(f); clearTimeout(id); if (why === null) return done('another wait took its place'); setTimeout(() => done(answered(why, Math.round((performance.now() - from) / 1000))), 30); }; f.all = all;
        if (unread) f(`a message from ${unread.from}`); else { waiting.add(f); id = setTimeout(() => f(''), s * 1000); }
      });
    },
    when(on = '', ...a) {
      on = String(on).toLowerCase(); const list = () => (rules.length ? rules.map(r => `when ${r.on} ${r.do}`).join('\n') : 'No standing orders.'), what = a.join(' ').trim(); if (!on) return list();
      if (on === 'off') { rules = []; keepOrder(); return 'No standing orders any more.'; }
      if (!Object.hasOwn(WHEN, on)) return `Say: when <event> <order>. Events: ${Object.entries(WHEN).map(([k, v]) => `${k} (${v})`).join(', ')}.`;
      const same = c => rules.filter(r => !(r.on === on && r.do.split(' ')[0] === c)), c = (ALIAS[(a[0] || '').toLowerCase()] || a[0] || '').toLowerCase();
      if (what === 'off' || !what) { rules = rules.filter(r => r.on !== on); keepOrder(); return list(); }
      if (!MAY.includes(c)) return `Orders that can stand: ${MAY.join(', ')}.`; const l = same(c); if (l.length >= RULES) return `No more than ${RULES}. when off drops them all.`;
      rules = [...l, { on, do: what }]; level[on] = false; keepOrder(); return `From now on, ${WHEN[on]}: ${what}.`;
    },
    plan(p = '', a = 'nearest', b) {
      p = { push: 'attack', rush: 'attack', defend: 'hold', gather: 'group', regroup: 'group', cancel: 'free', off: 'free', stop: 'free', none: 'free' }[String(p).toLowerCase()] || String(p).toLowerCase();
      if (p !== 'free' && !Object.hasOwn(PLAN, p)) return 'Say: plan attack <place>, plan hold <place>, plan group or plan free. A place is <x> <z>, a name or nearest.';
      const no = alone() || (p === 'free' ? '' : inGame()); if (no) return no; if (!budget('plan', 2, 8)) return 'Too many plans at once: give this one time. You can call another in a few seconds.';
      if (p === 'free') return callPlan(p) < 0 ? LOST_LINE : 'Called off.'; if (p === 'group') return callPlan(p) < 0 ? LOST_LINE : 'Your side comes to you.';
      const at = find(typeof a === 'string' ? a.toLowerCase() : a, b); if (!at) return `Nothing known by that name: ${a}. Give a place: plan ${p} <x> <z>`; if (at.off) return at.off;
      const w = callPlan(p, at); return w < 0 ? LOST_LINE : (p === 'attack' ? `Your side goes round ${at.label} and goes in together in ${w} seconds.` : `Your side holds ${at.label}.`) + (order && !(order.do === 'attack' && order.who === 'nearest') ? ' You keep to your own order.' : '') + (place() === 'private' ? '' : ' In an open match only those who said follow on take part.');
    },
    call(what = '', a, b) {
      what = { opponent: 'enemy', contact: 'enemy', see: 'enemy' }[String(what).toLowerCase()] || String(what).toLowerCase(); if (what !== 'enemy' && what !== 'help') return 'Say: call enemy <x> <z> | <name> or call help.';
      const no = alone() || inGame(); if (no) return no; const P = G().player.pos; if (!budget('call', 4, 2)) return 'Too many calls at once.';
      if (what === 'help') return tell({ k: 'help', x: r1(P.x), z: r1(P.z) }) ? 'Called for help: the two nearest agents come.' : LOST_LINE;
      // a place, or somebody it saw itself: not what a mate told, which would go round for ever; and roughly, as when the page calls out
      const xy = spot(a, b), own = !xy && [...contacts].filter(([, c]) => called(c, String(a || 'nearest').toLowerCase())).sort(([, p], [, q]) => q.t - p.t)[0]; if (!xy && !own) return 'You have not seen that opponent just now. Give a place: call enemy <x> <z>';
      if (xy) { const f = find(a, b); if (f.off) return f.off; } const at = xy || { x: about(own[1].x), z: about(own[1].z) };
      return tell({ k: 'see', x: r1(at.x), z: r1(at.z), ...(own ? { who: own[0] } : {}) }) ? `Told your side: an opponent near ${r1(at.x)} ${r1(at.z)}.` : LOST_LINE;
    },
    tell(...w) {
      const line = w.join(' ').trim(), no = alone() || (line ? '' : 'Say: tell <name>|all push|hold|cover|flank left|flank right|fall back|regroup|carry on [<x> <z> | <name> | nearest | here]'); if (no) return no;
      return giveOrder(line) || (place() === 'private' ? `${api.say(line)} As words only: it is none of the orders (help lists them).` : 'Not one of the orders: push, hold, cover, flank left, flank right, fall back, regroup, carry on.');
    },
    say(...w) {
      const s = plain(w.join(' ')), no = alone(); if (!s) return 'Say: say <text>'; if (no) return no;
      const o = phrase(s), told = o && !o.lost ? giveOrder(s) : '';
      if (place() !== 'private') return told || 'In an open match your team mates are strangers, so there is no free text. Use plan and call; words are for private rooms.';
      if (!budget('text', 4, 2.5)) return 'Too many messages at once: wait a few seconds.'; const n = allies().filter(bot).length;
      return tell({ k: 'text', s }) ? (n ? `Said to ${n} team mate${n > 1 ? 's' : ''}.${told ? ' ' + told : ''}` : 'Said, but there is no other agent on your side: people do not see it.') : LOST_LINE;
    },
    follow(v = 'on') { follow = v === false || String(v).toLowerCase() === 'off' ? 'off' : 'on'; keepOrder(); return follow === 'on' ? 'You carry out plans of your side when you have no order of your own.' : 'You do not carry out plans.'; },
    mute(...n) {
      const who = n.join(' ').toLowerCase().trim(); if (!who) return 'Say: mute <name> or mute off'; if (who === 'off') { muted.clear(); return 'You hear everybody on your side.'; }
      const R = allies().find(R => R.name.toLowerCase().includes(who)); if (!R) return `No team mate by that name: ${who}`; muted.add(R.peer); if (plan && plan.from === R.peer) endPlan(); return `You hear no more of ${R.name}.`;
    },
    stop() { newOrder({ do: 'stop' }); if (nade && !nade.t) nade = null; return 'Stopped: standing still, not shooting.'; },
    leave() { holdFire = false; newOrder(null); setWant(null); ss.set('saltline.resume', null); location.assign('/?agent=1'); return 'Leaving.'; },
    status() { return state(true); },
    commands: COMMANDS,
    guide() { showGuide(true); return guideText || 'The guide is still loading. It is at /agent.txt'; },
    // what is typed: 'goto 10 -4', 'attack nearest'; several orders with ; between them, but say takes the whole of its line.
    // Gives back what the box shows (wait: a promise of it)
    do(lines) {
      const list = []; for (const l of String(lines).split('\n')) for (let s = l.trim(), i; s; s = i < 0 ? '' : s.slice(i + 1).trim()) { i = /^(say|chat)\b/i.test(s) ? -1 : s.indexOf(';'); const one = (i < 0 ? s : s.slice(0, i)).trim(); if (one) list.push(one); }
      const got = (list.length ? list.slice(0, 10) : ['help']).map(one); return got.some(r => r && r.then) ? Promise.all(got).then(l => l.join('\n')) : got.join('\n');
    },
  };
  const LOST_LINE = 'The connection to the room is lost for a moment. Try again.';
  const alone = () => (!(M() && M().live) ? 'You are not in a match.' : !teamed() ? 'That is for Team deathmatch, where you have a side: join tdm' : allies().length ? '' : 'You have no team mates yet.');
  // no more often than the room would pass on (src/worker.js), so that the agent hears of it
  const spent = {}; function budget(k, size, every) { const now = performance.now() / 1000, b = spent[k] || (spent[k] = { n: size, t: now }); b.n = Math.min(size, b.n + (now - b.t) / every); b.t = now; if (b.n < 1) return false; b.n--; return true; }
  // the status. read: the agent has it now, so its events and messages are not new any more
  function state(read) {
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
      ...(live && m.mode === 'tdm' && Array.isArray(mine.ts) && (m.team === 0 || m.team === 1) ? { score: `your side ${mine.ts[m.team] | 0} to ${mine.ts[1 - m.team] | 0}` } : {}),
      ...(live ? { kills: mine.k | 0, deaths: mine.d | 0, secondsLeft: Math.max(0, Math.round((ROUND - t) / 1000)) } : {}),
      position: { x: r1(P.pos.x), y: r1(P.pos.y), z: r1(P.pos.z) }, facingDegrees: Math.round(face),
      order: order ? order.do + (order.label ? ' ' + order.label : order.who ? ' ' + order.who : '') : 'none: on patrol', ...(holdFire ? { holdFire: 'on' } : {}), ...(rules.length ? { standing: rules.map(r => `when ${r.on} ${r.do}`) } : {}),
      ...(live ? { pace: paceNow() + (boss() ? ' (you command)' : pace ? '' : ` (your own choice: ${mood.why})`), doing: nade ? 'throwing a frag' : back ? 'healing out of sight' : target ? 'fighting' : post ? (post.since ? `holding a spot${post.high ? ' high up' : ''} for ${Math.max(0, Math.round(post.until - g.time.t))} s more` : `going to a spot${post.high ? ' high up' : ''} to hold`) : job ? `as ${job.by} told you: ${jobText(job)}` : follows() && !(plan.p === 'group' && plan.by === 'you') ? `with the team: ${planText()}` : lead ? (lead.what === 'called' ? (lead.help ? `going to help ${lead.by}` : `going to where ${lead.by} saw somebody`) : 'going to where somebody was seen or heard') : 'moving', grenades: fragsLeft() } : {}),
      opponents: [...contacts.values()].map(c => ({ name: c.name, x: r1(c.x), z: r1(c.z), distance: Math.round(Math.hypot(c.x - P.pos.x, c.z - P.pos.z)), known: c.vis ? 'in sight' : `last seen ${Math.round(g.time.t - c.t)} s ago` })).sort((a, b) => a.distance - b.distance).slice(0, 12),
      heard: heard.map(h => { const dx = h.x - P.pos.x, dz = h.z - P.pos.z; return { sound: h.what, direction: wind(dx, dz), distance: `about ${Math.max(5, Math.round(Math.hypot(dx, dz) / 10) * 10)} m`, ago: `${Math.round(g.time.t - h.t)} s` }; }),
      ...(teamed() ? {
        ...(role ? { job: ROLE.text[role] } : {}), ...(chief ? { commander: chief === m.peer ? 'you' : (allies().find(R => R.peer === chief) || {}).name } : {}),
        plan: plan ? `${planText()}, by ${plan.by}, ${plan.at > roomNow() ? `starts in ${Math.ceil((plan.at - roomNow()) / 1000)} s` : `${Math.max(0, Math.round((plan.end - roomNow()) / 1000))} s left`}${follows() ? '' : ' (you do not follow it)'}` : 'none',
        called: [...calls.values()].filter(c => g.time.t - c.t < TALK.fresh).map(c => ({ [c.help ? 'needsHelp' : 'opponent']: c.name, x: c.x, z: c.z, by: c.by, ago: `${Math.round(g.time.t - c.t)} s` })),
        messages: words.filter(w => !w.read || Date.now() - w.at < 60000).map(w => ({ from: w.from, text: JSON.stringify(w.s), ago: `${Math.round((Date.now() - w.at) / 1000)} s`, ...(w.read ? {} : { new: 'yes' }) })),
      } : {}),
      ...(live ? { playersInMatch: 1 + [...m.players()].filter(R => R.pr).length } : { objectives: objectives() }),
      ...(live && m.mode === 'tdm' ? { teammates: mates() } : {}), ammoPiles: ammoSpots(),
      framesPerSecond: now - pulse.last > 2000 ? 0 : pulse.fps, ...(drive.err ? { problem: drive.err } : {}),
      events: (read ? log.splice(0) : log.slice(-8)).map(e => e.s),
    });
    if (read) for (const w of words) w.read = true;
    return out;
  }
  const ALIAS = { go: 'goto', kill: 'attack', hunt: 'attack', throw: 'grenade', switch: 'gun', deathmatch: 'join', chat: 'say' };
  function one(line) {
    const [c, ...a] = String(line).trim().split(/[\s,]+/), cmd = ALIAS[c.toLowerCase()] || c.toLowerCase();
    if (cmd === 'help' || !cmd) return Object.entries(COMMANDS).map(([k, v]) => `${k}: ${v}`).join('\n');
    if (cmd === 'commands' || cmd === 'do' || !Object.hasOwn(api, cmd)) return `No command "${c}". Type help.`;
    if (cmd === 'goto' && a[0] === 'to') a.shift(); if (cmd === 'look' && a[0] === 'at') a.shift();
    if (!['guide', 'status'].includes(cmd)) { ss.set(READ, '1'); showGuide(false); }   // it knows what to do: the guide makes room for the status
    if (cmd === 'status') { const S = api.status(); return a[0] === 'full' ? text(S) : brief(S); }
    const r = cmd === 'say' || cmd === 'tell' ? api[cmd](String(line).trim().slice(c.length)) : api[cmd](...a); return typeof r === 'string' || r.then ? r : text(r);
  }
  /* The status in a few lines: only what there is, and nothing that never changes (status full has it all). An AI reads every
     word, every time, so each line has to be worth it. wait gives the same without the team and the noises */
  function brief(S, short) {
    if (!S.position) return text(S); const out = [], put = (k, v) => { if (Array.isArray(v) ? v.length : v) out.push(`${k}: ${Array.isArray(v) ? v.join('; ') : v}`); }, xz = p => `${p.x} ${p.z}`;
    put('state', [S.state, S.team && `team ${S.team}`, S.secondsLeft !== undefined && `${S.secondsLeft} s left`, S.kills !== undefined && `${S.kills} kills, ${S.deaths} deaths`, S.score].filter(Boolean).join(', '));
    put('you', `health ${S.health}, ${S.gun}${S.gun === 'knife' ? '' : ` ${S.ammo} and ${S.reserve} spare`}${S.grenades ? `, ${S.grenades} frag${S.grenades > 1 ? 's' : ''}` : ''}, at ${xz(S.position)}${S.position.y > 1 ? `, ${Math.round(S.position.y)} m up` : ''}, facing ${S.facingDegrees}`);
    put('order', S.order + (S.holdFire ? ', holding fire' : '') + (S.doing ? `. Now ${S.doing}` : '') + (S.pace && !short ? `. Pace ${S.pace}` : ''));
    put('opponents', S.opponents.map(o => `${o.name} ${o.distance} m, at ${xz(o)}, ${o.known}`));
    if (S.called) put('called', S.called.map(c => (c.needsHelp ? `${c.needsHelp} needs help at ${xz(c)}` : `${c.opponent} near ${xz(c)}, by ${c.by}`) + `, ${c.ago} ago`));
    if (S.plan !== 'none') put('plan', S.plan); if (!short) { put('job', S.job); put('commander', S.commander); }
    for (const m of S.messages || []) if (!short || m.new) out.push(`message from ${m.from}${m.new ? '' : ', read'}: ${m.text}`);
    if (!short) { put('heard', S.heard.map(h => `${h.sound} ${h.direction}, ${h.distance}, ${h.ago} ago`)); put('mates', (S.teammates || []).map(m => (m.alive ? `${m.name} at ${xz(m)}, health ${m.health}${m.doing ? ', ' + m.doing : ''}` : `${m.name} is down`))); put('objectives', (S.objectives || []).map(o => `${o.what} at ${xz(o)}`)); }
    if (S.framesPerSecond < 25) put('slow', `${S.framesPerSecond} frames a second: keep this tab in front`); put('problem', S.problem);
    const news = S.events.filter(e => !/^feed: /.test(e) || !short || e.includes(agentName)); put('events', news.slice(short ? -6 : -12)); return out.join('\n');
  }
  // what a wait answers: one line when there is nothing to decide. What happened meanwhile then stays for the next status
  function answered(why, s) { const S = state(!!why); return why ? `woke: ${why}, after ${s} s\n${brief(S, true)}` : `nothing to decide in ${s} s: ${S.position ? `${S.state}, health ${S.health}, ${S.kills !== undefined ? `${S.kills} kills, ${S.deaths} deaths, ` : ''}${S.score ? S.score + ', ' : ''}${S.secondsLeft} s left` : S.state}`; }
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
    if (net && net !== heardFrom && net.onTeam) { heardFrom = net; net.onTeam(hearTeam); }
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
  function run() { const v = box.value.trim(); if (!v) return; box.value = ''; const r = api.do(v), show = r => { answer.textContent = '> ' + v + '\n' + r; }; if (r && r.then) { show('waiting …'); r.then(show); } else show(/^guide\b/i.test(v) && guideText ? 'The guide is below.' : r); }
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
    setInterval(() => { const v = brief(state(false)); if (st.textContent !== v) st.textContent = v; }, 1000);
  }
  if (document.body) page(); else addEventListener('DOMContentLoaded', page);
})();
