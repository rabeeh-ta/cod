// Lying down (prone) in the real game, which has none (Irfan, 11 Dec 2026: "introduce prone too"). rig.js installs it once the
// soldier is made: installProne(G, B, R). Nothing in the game is edited and the player is never moved for the movement: the
// game's own crouch does it, with prone numbers.
//
//   C               (12 Dec, his plan of 9 Dec; Ctrl and the touch and controller crouch are the same input)
//                     tap            crouch, and he stays crouched; tap again to stand
//                     held 0.35 s    lie down (from standing he crouches at once and goes on down)
//                     lying          tap: up to a crouch
//   Space           stands him up from a crouch (and jumps, the game's own rule) and from lying
//   Shift           a fresh press stands him up from a crouch and sprints
//   Z               also lies down and gets up (the first key prone had, 11 Dec)
//   no room         lying needs room for a 1.8 m body (the playground's proneRoom); getting up needs head room as the game's
//                   own crouch test, else he gets up only to a crouch, else stays down
//   The game's Settings > Crouch (Hold, Mixed, Toggle; web/net.js) is gone here: the row is hidden and its mode is not used,
//   since C is now one rule. tpp/input-fix.js (a C tapped mid-sprint) is not loaded any more: this file does that too.
//
// How, each frame:
//   the input (G.input.update, outermost, after net.js): the crouch the game sees is this file's own (C as above). While down the crouch is held for the game (the
//     game then sprints never and its capsule is its crouch height), sideways is halved, the look is kept within 43 degrees of
//     the body (the playground's rule), and during the two transitions nothing moves, fires or aims. pressed('jump') is false
//     while down (no jump and no vault: web/vault.js starts only from the game's jump); the game's lean question
//     (window.__SALTLINE_PEEK) answers 0, so Q and E do not lean him (E still cuts a relay: it is held down('interact')).
//   the game's numbers (G.player.tuning, the game's live Nt): crouch speed 0.8 m/s and crouch height 0.55 m while down
//   the player update (G.player.update, after it): the eye height is the body's own through the transitions and 0.42 m lying
//     (the game eased it to its crouch eye); the camera goes with it. The lying body is kept out of walls (the playground's
//     prone collide, with four circles fitted to the body: rig-body PRONE_BODY) and off rising ground and drops (rig-body
//     proneGround: the rubble heaps are ground, not boxes). Z, Space and C wait while a grenade is drawn back or thrown.
//   the bots' shots (G.combat.enemyShot): the game's hounds aim at 1 m over the feet and hit a 1.9 m standing cylinder in any
//     stance. Lying, they aim at the middle of the lying body (keeping their own spread), and a shot hits only the lying body.
export function installProne(G, B, R) {
  const T = G.THREE, P = G.player, Nt = P.tuning, I = G.input;
  const CFG = { eye: 0.42, speed: 0.8, height: 0.55, side: 0.5, yawLim: 0.75, holdMs: 350,   // holdMs: C held this long lies him down (his 0.35 s, the playground's HOLD_PRONE)
    hitA: [-0.8, 0.17], hitB: [0.65, 0.28], hitR: 0.24 };   // the lying body for the bots' shots: feet and head (along the body, up) and its radius
  const ORIG = { crouch: Nt.crouch, crouchHeight: Nt.crouchHeight };
  const CROUCH_EYE = 1.05, STAND_EYE = 1.68, RADIUS = 0.32;
  const BODY = B.PRONE_BODY, STEP = B.PRONE_STEP;
  const S = { state: 'off', t: 0, T: 0, to: null, eye: 0, hand: 0, zq: false, cr: false, cAt: 0, cUsed: false, cFrom: 'stand', wasC: false, wasS: false,   // cr: crouched by C (kept until the next tap, Space or a fresh Shift); cAt: when the press now held began; cUsed: that press has done its part
    yaw: 0, last: new T.Vector3(), why: '', log: [], shots: { stand: { n: 0, hit: 0 }, prone: { n: 0, hit: 0 } } };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const approach = (v, to, rate, dt) => to + (v - to) * Math.exp(-rate * dt), ease = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  const rigOn = () => !!(R && R.mode === 'tp' && R.ready && !R.freeze);
  const dur = c => { try { return B.lib.get(c.clip).dur; } catch { return 2; } };
  const say = m => { S.log.push(Math.round(performance.now()) + ' ' + m); if (S.log.length > 40) S.log.shift(); };

  /* ---- a line on screen when he can't (no room) */
  const note = (() => {
    let el = null, timer = 0;
    return text => {
      if (!el) { el = document.createElement('div'); el.style.cssText = 'position:fixed;left:50%;bottom:24%;transform:translateX(-50%);font:600 15px/1.2 system-ui,sans-serif;letter-spacing:.02em;color:#fff;text-shadow:0 1px 3px #000,0 0 8px rgba(0,0,0,.6);pointer-events:none;opacity:0;transition:opacity .2s;z-index:60'; document.body.appendChild(el); }
      el.textContent = text; el.style.opacity = '1'; clearTimeout(timer); timer = setTimeout(() => { el.style.opacity = '0'; }, 1300);
    };
  })();

  /* ---- Settings > Crouch (Hold, Mixed, Toggle: net.js) is not offered here: C is one rule now. The row stays in the page (net.js
     puts it back if it is taken out) and is hidden; its stored choice is left alone and not used. */
  const hideRow = document.createElement('style'); hideRow.textContent = '#crouch-row{display:none!important}'; document.head.appendChild(hideRow);

  /* ---- Z, read when pressed (the game's input has no Z) */
  const onKey = e => {
    if (e.code !== 'KeyZ' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const a = document.activeElement; if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)) return;
    if (G.game && G.game.state === 'playing') S.zq = true;
  };
  window.addEventListener('keydown', onKey, true);

  /* ---- room: for the body to lie here (the playground's), and over the head to get up (the game's own crouch test, F()) */
  function headRoom(h) {
    const r = RADIUS * 0.9, lo = P.pos.y + CFG.height - 0.05, hi = P.pos.y + h;
    for (const b of G.physics.boxes) {
      if (b.bulletOnly || P.pos.x + r < b.min.x || P.pos.x - r > b.max.x || P.pos.z + r < b.min.z || P.pos.z - r > b.max.z) continue;
      if (b.min.y < hi && b.max.y > lo) return false;
    }
    return true;
  }
  let nearAt = null, nearList = [];
  function near() {
    if (nearAt && Math.hypot(P.pos.x - nearAt.x, P.pos.z - nearAt.z) < 0.5) return nearList;
    nearAt = P.pos.clone(); nearList = [];
    for (const b of G.physics.boxes) if (!b.bulletOnly && b.max.x > P.pos.x - 3 && b.min.x < P.pos.x + 3 && b.max.z > P.pos.z - 3 && b.min.z < P.pos.z + 3) nearList.push(b);
    return nearList;
  }

  // how deep the rifle (a circle 1.1 m out along a look, 0.2 m round) sits in the boxes
  function gunDeep(yaw) {
    const cx = P.pos.x - Math.sin(yaw) * 1.1, cz = P.pos.z - Math.cos(yaw) * 1.1, r = 0.2; let worst = 0;
    for (const b of near()) {
      if (b.max.y <= P.pos.y + STEP || P.pos.y + 0.5 <= b.min.y) continue;
      const px = (b.max.x - b.min.x) / 2 + r - Math.abs(cx - (b.min.x + b.max.x) / 2), pz = (b.max.z - b.min.z) / 2 + r - Math.abs(cz - (b.min.z + b.max.z) / 2);
      if (px > 0 && pz > 0) worst = Math.max(worst, Math.min(px, pz));
    }
    return worst;
  }

  /* ---- going down and getting up */
  function down() {
    const V = window.__SALTLINE_VAULT;
    if (!P.onGround || P.vaulting || (V && V.active && V.active())) { S.why = 'not on the ground'; return false; }
    if (B.st.cooking || B.st.throwing) { S.why = 'mid-throw'; return false; }   // a grenade drawn back or being thrown: throw first
    const yaw = rigOn() ? B.st.bodyYaw : P.yaw, deep = Math.max(B.proneRoom(P.pos, yaw), B.proneGround(P.pos, yaw) > 0.02 ? 1 : 0);
    if (deep > 0.15) { S.why = 'no room (' + deep.toFixed(2) + ' m into a box)'; note('No room to lie down here'); say('refused down: ' + S.why); return false; }
    const fromStand = !P.crouching;
    if (rigOn()) { const m = B.goProne(); if (m) { S.why = m; note('No room to lie down here'); return false; } }
    S.state = 'down'; S.t = 0; S.T = (fromStand ? 0.06 : 0) + dur(B.DOWN) / B.DOWN.speed; S.yaw = yaw;
    S.eye = S.eye0 = P.eye.y - P.pos.y; S.hand = 0; S.why = ''; S.good = null; S.gb = 0;
    Nt.crouch = CFG.speed; Nt.crouchHeight = CFG.height;
    say('down from ' + (fromStand ? 'stand' : 'crouch')); return true;
  }
  function up(to) {
    if (B.st.cooking || B.st.throwing) { S.why = 'mid-throw'; return false; }   // the prone throw plays out first
    let target = to;
    if (target === 'stand' && !headRoom(Nt.standHeight)) target = 'crouch';
    if (target === 'crouch' && !headRoom(ORIG.crouchHeight)) { S.why = 'no head room'; note(to === 'stand' ? 'No room to get up' : 'No room to crouch'); say('refused up (' + to + ')'); return false; }
    S.state = 'up'; S.to = target; S.asked = to; S.t = 0; S.T = dur(B.UP) * B.UP.end / B.UP.speed; S.why = target !== to ? 'only room to crouch' : '';
    Nt.crouch = ORIG.crouch; Nt.crouchHeight = ORIG.crouchHeight;
    if (rigOn()) B.proneTo(target);
    say('up to ' + target + (target !== to ? ' (asked ' + to + ')' : '')); return true;
  }
  function finishUp() {
    S.state = 'off';
    S.cr = S.to === 'crouch' && S.asked === 'crouch';   // up to a crouch by C: he stays crouched (asked to stand with room only to crouch: the game keeps him down itself until he is out from under it)
    if (!rigOn()) { B.st.proneMode = false; B.st.busy = null; B.st.stance = S.to; }   // the body not driven (mode 'off'): it must not stay lying
    say('up done (' + S.to + ')');
  }
  function end(why) {
    if (S.state === 'off') return;
    S.state = 'off'; S.cr = false; S.cAt = 0; S.hand = 0;
    Nt.crouch = ORIG.crouch; Nt.crouchHeight = ORIG.crouchHeight;
    if (!rigOn() && P.alive) { B.st.proneMode = false; B.st.busy = null; B.st.stance = 'stand'; }   // (dead, the body keeps lying for its prone death)
    say('ended: ' + why);
  }

  /* ---- the input */
  const BUSY = new Set(['jump', 'reload', 'melee', 'swap', 'weapon1', 'weapon2', 'interact']);
  let origUpdate = null, origPressed = null, origDown = null, mineUpdate = null, t0 = performance.now(), timer = 0, on = true;
  function inputStep(inp) {
    const now = performance.now();
    const playing = G.game && G.game.state === 'playing' && P.alive && P.enabled !== false;
    const c = !!origDown.call(inp, 'crouch'), j = !!origPressed.call(inp, 'jump'), sh = !!inp.sprint;
    const cEdge = c && !S.wasC, cUp = !c && S.wasC, sEdge = sh && !S.wasS, z = S.zq; S.zq = false;
    if (!P.alive || P.enabled === false) { S.cr = false; S.cAt = 0; S.cUsed = true; }   // down, or switched off by the game: he comes back standing (a pause keeps what he had)
    else if (playing) {
      if (S.state === 'off') {
        if (cEdge) { S.cFrom = S.cr ? 'crouch' : 'stand'; S.cAt = now; S.cUsed = false; S.cr = true; }          // down at once, as the game's own crouch
        if (z) { if (down()) { S.cr = true; S.cUsed = true; } }
        else if (c && S.cAt && !S.cUsed && now - S.cAt >= CFG.holdMs) { S.cUsed = true; down(); }               // held: lie down (no room: he stays crouched)
        else if (cUp && S.cAt && !S.cUsed && S.cFrom === 'crouch') S.cr = false;                                 // a tap while crouched: stand
        if (S.state === 'off' && S.cr && !cEdge && (j || sEdge)) { S.cr = false; S.cUsed = true; }               // Space (the game jumps) or a fresh Shift: up
      } else if (S.state === 'prone') {
        if (z || j) { if (cEdge) { S.cAt = now; S.cUsed = true; } up('stand'); }
        else if (cEdge) { S.cAt = now; S.cUsed = true; up('crouch'); }
      } else if (cEdge) { S.cAt = now; S.cUsed = true; }                                                         // lying down or getting up: a press then does nothing, however long it is held
      if (cUp) S.cAt = 0;
    } else if (cUp || !c) S.cAt = 0;                                                                             // (paused: a press does not carry over)
    if (S.state !== 'off') {
      inp.crouch = true; inp.sprint = false;
      if (S.state === 'prone') inp.move.x *= CFG.side;
      else { inp.move.x = 0; inp.move.y = 0; inp.fire = false; inp.ads = false; }
      // the look stays within yawLim of the lying body (the playground's prone rule): the body turns to follow it
      const by = rigOn() ? B.st.bodyYaw : S.yaw, ls = P.lookScale || 1, cur = wrap(P.yaw - by);
      let want = clamp(cur - inp.look.dx * ls, -CFG.yawLim, CFG.yawLim);
      // and the rifle, held along the look, is not swung into a wall beside him: a look that would put it deeper in is not taken
      if (want !== cur && S.state === 'prone' && gunDeep(by + want) > Math.max(0.02, gunDeep(by + cur))) want = cur;
      inp.look.dx = (cur - want) / ls;
    } else if (playing || G.game && G.game.state === 'paused') inp.crouch = S.cr;   // the game's crouch is C's own state here (net.js's Hold, Mixed and Toggle are not used)
    S.wasC = c; S.wasS = sh;
  }
  function wrapInput() {
    if (!I || typeof I.update !== 'function') return false;
    if (!I.__crouchMode && performance.now() - t0 < 4000) return false;   // outermost: after net.js's crouch and peek wrapper (it marks the input __crouchMode), or 4 s without it
    origUpdate = I.update; origPressed = I.pressed; origDown = I.down;
    mineUpdate = function () { const r = origUpdate.apply(this, arguments); if (on) try { inputStep(this); } catch (e) { if (!mineUpdate.err) { mineUpdate.err = 1; console.error('[tpp prone] input: ' + (e && e.stack || e)); } } return r; };
    I.update = mineUpdate;
    I.pressed = function (n) { if (on && S.state !== 'off' && (n === 'jump' || (S.state !== 'prone' && BUSY.has(n)))) return false; return origPressed.call(this, n); };
    return true;
  }
  // no lean while down: the game asks window.__SALTLINE_PEEK (net.js) for the lean each frame (gun hook 21); while down the
  // answer is 0. (Hiding E itself would also stop the relay cut, which holds E: down('interact'))
  let peekWrapped = null;
  (function wrapPeek() {
    if (!on) return;
    const f = window.__SALTLINE_PEEK;
    if (typeof f === 'function' && f !== peekWrapped) { peekWrapped = function (g) { return on && S.state !== 'off' ? 0 : f.apply(this, arguments); }; window.__SALTLINE_PEEK = peekWrapped; S.peekOrig = f; }
    setTimeout(wrapPeek, 1000);   // net.js may set it again
  })();
  (function poll() { if (on && !wrapInput()) timer = setTimeout(poll, 100); })();

  /* ---- after the game's player update: the eye, the lying body's collision, the transitions' ends */
  const origPlayer = P.update;
  P.update = function (dt) {
    const r = origPlayer.apply(this, arguments);
    if (on) try { playerStep(dt || 0); } catch (e) { if (!P.update.err) { P.update.err = 1; console.error('[tpp prone] player: ' + (e && e.stack || e)); } }
    return r;
  };
  function moveEye(dx, dy, dz) { P.eye.x += dx; P.eye.y += dy; P.eye.z += dz; G.camera.position.x += dx; G.camera.position.y += dy; G.camera.position.z += dz; }
  function playerStep(dt) {
    const jumped = S.last.distanceTo(P.pos) > 2.5; S.last.copy(P.pos);
    if (!P.alive) { end('down (dead)'); return; }
    if (jumped && S.state !== 'off') end('moved by the game');
    if (S.state === 'off') {
      if (Math.abs(S.hand) > 0.002) { moveEye(0, S.hand, 0); S.hand = approach(S.hand, 0, 10, dt); } else S.hand = 0;
      return;
    }
    S.t += dt;
    if (rigOn()) {
      S.yaw = B.st.bodyYaw;
      if (S.state === 'prone' && !B.st.proneMode) { B.st.proneMode = true; B.st.stance = 'prone'; B.st.busy = null; }   // the body was reset while down: lie it down again
    } else if (S.state === 'prone' && P.speed > 0.25) {
      const ny = S.yaw + wrap(P.yaw - S.yaw) * (1 - Math.exp(-3 * dt));
      if (B.proneRoom(P.pos, ny) <= Math.max(0.02, B.proneRoom(P.pos, S.yaw))) S.yaw = ny;
    }
    if (S.state === 'down' && (rigOn() ? (B.st.stance === 'prone' && !B.st.busy) || S.t > S.T + 0.4 : S.t >= S.T)) { S.state = 'prone'; say('prone'); }
    if (S.state === 'up' && (rigOn() ? !B.st.proneMode || S.t > S.T + 0.4 : S.t >= S.T)) finishUp();
    if (S.state === 'down' || S.state === 'prone') collide();
    // the eye: the body's own through the transitions (its head goes down and comes up with the clip), CFG.eye lying
    let want;
    if (S.state === 'prone') want = CFG.eye;
    else if (S.state === 'down') want = rigOn() && B.st.eyeLast != null ? clamp(B.st.eyeLast, CFG.eye, STAND_EYE) : S.eye0 + (CFG.eye - S.eye0) * ease(S.t / S.T);
    else want = rigOn() && B.st.eyeLast != null ? clamp(B.st.eyeLast, CFG.eye, CROUCH_EYE) : CFG.eye + (CROUCH_EYE - CFG.eye) * ease(S.t / S.T);
    S.eye = approach(S.eye, want, 14, dt);
    const dy = P.pos.y + S.eye - P.eye.y; moveEye(0, dy, 0);
    if (S.state === 'off') S.hand = dy;   // just got up: the game's own eye takes over, the difference eased out
  }
  // the playground's prone collide: each circle along the lying body pushed out of the boxes by its overlap, the game's
  // velocity into the box stopped. Boxes over 0.5 m up (a table) are lain under, a box a tread high (STEP) lain over.
  function collide() {
    const f = [-Math.sin(S.yaw), -Math.cos(S.yaw)], p = P.pos, x0 = p.x, z0 = p.z, list = near();
    for (let it = 0; it < 3; it++) for (const [o, r] of BODY) {
      const cx = p.x + f[0] * o, cz = p.z + f[1] * o;
      for (const b of list) {
        if (b.max.y <= p.y + STEP || p.y + 0.5 <= b.min.y) continue;
        const bx = (b.min.x + b.max.x) / 2, bz = (b.min.z + b.max.z) / 2, dx = cx - bx, dz = cz - bz;
        const px = (b.max.x - b.min.x) / 2 + r - Math.abs(dx), pz = (b.max.z - b.min.z) / 2 + r - Math.abs(dz);
        if (px > 0 && pz > 0) { if (px < pz) { p.x += Math.sign(dx) * px; P.vel.x = 0; } else { p.z += Math.sign(dz) * pz; P.vel.z = 0; } }
      }
    }
    // the ground under the body (rubble heaps are ground, not boxes): a step that puts any of it higher over a tread, or out
    // over a drop, than where it was is not taken (back to the last place that was as good)
    const gb = B.proneGround(p, S.yaw);
    if (S.good && gb > Math.max(0.02, S.gb) + 1e-4) { p.x = S.good.x; p.z = S.good.z; P.vel.x = 0; P.vel.z = 0; S.groundStops = (S.groundStops || 0) + 1; }
    else { S.good = { x: p.x, z: p.z }; S.gb = gb; }
    if (p.x !== x0 || p.z !== z0) { moveEye(p.x - x0, 0, p.z - z0); S.pushed = (S.pushed || 0) + Math.hypot(p.x - x0, p.z - z0); }
  }

  /* ---- the bots' shots */
  const C = G.combat, origShot = C.enemyShot, vA = new T.Vector3(), vB = new T.Vector3(), aim0 = new T.Vector3(), aim1 = new T.Vector3();
  const lying = () => S.state === 'prone' || (S.state !== 'off' && S.eye < 0.8);
  function bodyEnds() {
    const f = [-Math.sin(S.yaw), -Math.cos(S.yaw)];
    vA.set(P.pos.x + f[0] * CFG.hitA[0], P.pos.y + CFG.hitA[1], P.pos.z + f[1] * CFG.hitA[0]);
    vB.set(P.pos.x + f[0] * CFG.hitB[0], P.pos.y + CFG.hitB[1], P.pos.z + f[1] * CFG.hitB[0]);
  }
  // the nearest the shot (from o along unit d, up to len) comes to the segment a-b: is it within r
  function rayHitsCapsule(o, d, len, a, b, r) {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z, wx = o.x - a.x, wy = o.y - a.y, wz = o.z - a.z;
    const A = 1, Bd = d.x * ux + d.y * uy + d.z * uz, Cc = ux * ux + uy * uy + uz * uz, D = d.x * wx + d.y * wy + d.z * wz, E = ux * wx + uy * wy + uz * wz;
    const den = A * Cc - Bd * Bd; let s = den > 1e-9 ? (Bd * E - Cc * D) / den : 0, t;
    s = clamp(s, 0, len); t = clamp((E + s * Bd) / Cc, 0, 1); s = clamp(Bd * t - D, 0, len);
    const px = o.x + d.x * s - (a.x + ux * t), py = o.y + d.y * s - (a.y + uy * t), pz = o.z + d.z * s - (a.z + uz * t);
    return px * px + py * py + pz * pz < r * r;
  }
  if (C && typeof origShot === 'function') {
    C.enemyShot = function (from, dir, opts) {
      if (!on || !P.alive || !lying()) { const hit = origShot.apply(this, arguments); S.shots.stand.n++; if (hit) S.shots.stand.hit++; return hit; }
      const o = opts || {}, damage = o.damage ?? 6, range = o.range ?? 200;
      bodyEnds();
      // (for the numbers: would the game's own standing cylinder have taken this shot as it was aimed)
      { const a0 = G.physics.raycast(from, dir, range), l0 = a0 ? a0.dist : range; aim0.set(P.pos.x, P.pos.y + 1, P.pos.z).sub(from); const f0 = aim0.dot(dir);
        if (f0 > 0 && f0 < l0) { const px = from.x + dir.x * f0, py = from.y + dir.y * f0, pz = from.z + dir.z * f0; if (Math.hypot(px - P.pos.x, pz - P.pos.z) < 0.38 && Math.abs(py - (P.pos.y + 0.95)) < 0.95) S.shots.prone.standingWouldHit = (S.shots.prone.standingWouldHit || 0) + 1; } }
      // aimed at 1 m over his feet with the bot's spread: the same spread round the middle of the lying body
      aim0.set(P.pos.x, P.pos.y + 1, P.pos.z).sub(from).normalize();
      aim1.copy(vA).lerp(vB, 0.5).sub(from).normalize().add(dir).sub(aim0).normalize();
      dir.copy(aim1);   // the caller draws its tracer along this same vector
      const a = G.physics.raycast(from, dir, range), l = a ? a.dist : range;
      S.shots.prone.n++;
      if (rayHitsCapsule(from, dir, l, vA, vB, CFG.hitR)) { S.shots.prone.hit++; P.damage(damage, from); return true; }
      if (a) G.events.emit('impact', { point: a.point, normal: a.normal, dist: a.dist, surface: a.surface, enemy: null, dir, from: 'enemy', box: a.box });
      return false;
    };
  }

  const api = {
    get state() { return S.state; }, S, CFG, get why() { return S.why; },
    headRoom, room: () => B.proneRoom(P.pos, rigOn() ? B.st.bodyYaw : P.yaw),
    uninstall() {
      on = false; clearTimeout(timer); end('uninstalled'); window.removeEventListener('keydown', onKey, true); hideRow.remove();
      if (mineUpdate && I.update === mineUpdate) { I.update = origUpdate; I.pressed = origPressed; }
      if (peekWrapped && window.__SALTLINE_PEEK === peekWrapped) window.__SALTLINE_PEEK = S.peekOrig;
      if (C && C.enemyShot !== origShot) C.enemyShot = origShot;
      if (P.update !== origPlayer) P.update = origPlayer;
    },
  };
  window.__TPP_PRONE = api;
  return api;
}
