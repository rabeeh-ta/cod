/* The real game's state for the third-person soldier, one object per frame (CONTRACT.md, "gamestate.js").
 *
 *   import { makeGameState } from '/beta/gamestate.js';
 *   const gs = makeGameState(G);          // once, any time after G exists (systems may come later)
 *   const s = gs.read();                  // once per game frame, before drawing (after the game's updates)
 *
 * read() returns the same object every frame, updated in place; its Vector3s are reused. Only `events` is a fresh list
 * each frame (two arrays taken in turn): use it during the frame, do not keep it. Everything is in the game's own units
 * (metres, seconds, radians) and world space. Where every field comes from, and what the game cannot give, is in
 * gamestate-notes.md next to this file.
 *
 * Nothing here changes the game: it listens on G.events and reads G.player, G.weapon, window.__mp (the match layer's
 * frag, knife and lean) and window.__SALTLINE_VAULT. No allocation per frame except event objects when events happen.
 */
export function makeGameState(G) {
  const V3 = G.THREE.Vector3;
  const EYE = 1.68, CROUCH_EYE = 1.05, EYE_RATE = 11;     // zi.eye, zi.crouchEye, Nt.eyeRate in the game
  const SWAP_T = 0.28 + 0.32;                            // the weapon module's oa.holster + oa.draw
  const KNIFE_DRAW = 0.2, KNIFE_SWING = 0.3;             // knife.draw rises dt*5; KNIFE.swing
  const THROW_T = 0.4, PUTBACK_T = 0.25;                 // frag.rearm after a throw (or a burst in the hand) / a put-back
  const STRIDE = { walk: 1.55, sprint: 2.1, crouch: 1.05 };   // Nt.stride: metres per step (one foot), used if G.player.tuning has none
  const EMPTY = Object.freeze([]);

  const s = {
    t: 0, dt: 0,
    alive: true, health: 100,
    pos: new V3(), vel: new V3(),
    yaw: 0, pitch: 0,
    forward: new V3(0, 0, -1),
    grounded: true, crouch: 0, crouching: false, sprinting: false, ads: 0,
    lean: { k: 0, x: 0, y: 0 },
    gun: null, weaponState: 'idle',
    reload: null, swap: null, nade: null, vault: null,
    events: EMPTY,
    // added (not in the contract's list)
    frame: 0, state: '', enabled: true, inMatch: false,
    updated: false,                 // false on a frame the player and weapon did not update (paused, title): hold the pose
    speed: 0,                       // horizontal speed, m/s (G.player.speed)
    local: { f: 0, s: 0 },          // horizontal velocity in the body's frame: f forward along yaw, s to the right, m/s
    move: { x: 0, y: 0 },           // the move input this frame (-1..1): x right, y forward
    eyeH: EYE,                      // eye height above the feet as the game eases it (1.68 standing .. 1.05 crouched)
    vaulting: false,
    slotGun: null,                  // G.weapon.current: the gun in the hands' slot, even while the knife or a frag is out
    slash: null,                    // knife swing under way: { t, T }
    hol: 0,                         // how far the gun is lowered, 0..1: the weapon's own S.hol (swaps, redraws, the vault's dip)
    stride: 0,                      // the game's step phase: +1 per step (a 'step' event at each whole number), as player:step counts
    strideLen: STRIDE.walk,         // metres per step at the current gait (walk 1.55, sprint 2.1, crouch 1.05)
    tune: null,                     // G.player.tuning: walk 3.8, sprint 6.4, crouch 1.9, ads 2.4, ...
  };
  const reloadO = { gun: null, t: 0, T: 0, empty: false };
  const swapO = { from: null, to: null, t: 0, T: 0 };
  const nadeO = { phase: 'cook', t: 0, T: 0 };
  const slashO = { t: 0, T: KNIFE_SWING };
  const vaultO = { t: 0, T: 0, kind: 'over', top: 0, depth: 0, from: new V3(), to: new V3(), yaw: 0,
    h: 0, climb: false, hA: 0.2, hB: 0.85, dip: 0, off: 0, handL: new V3(), handR: new V3(), seq: 0 };

  // events: filled by the game's emits between two reads, handed out by read()
  let pend = [], spare = [], lastFrame = -1;
  // nobody read for more than two frames (the rig stopped calling read()): what waits is stale, start again from now
  const push = e => { if (G.time && G.time.frame - lastFrame > 2) pend.length = 0; if (pend.length < 64) pend.push(e); };

  // what is remembered between frames
  let crouchK = 0, prevAlive = true, prevKnife = false, prevKseq = -1, first = true;
  let cookRef = null, cookT = 0, lastCookT = 9;
  let reloadRef = null, reloadGun = null, swapReal = false, holsterSeen = null;
  let vaultNew = false, vaultOn = false;
  let mpx = null;                                          // window.__mp: the match layer (frag, knife, lean, mp)

  /* ---------------------------------------------------------------- the game's own events */
  const offs = [];
  const on = (name, fn) => { try { offs.push(G.events.on(name, fn)); } catch (e) { console.warn('[gamestate] no ' + name + ': ' + e); } };
  on('weapon:fire', e => push({ type: 'fire', gun: e && e.weapon || null, ads: e ? +e.ads || 0 : 0 }));
  on('weapon:reload', e => {
    if (!e) return;
    if (e.phase === 'start') {
      const R = G.weapon && G.weapon.debug && G.weapon.debug.S && G.weapon.debug.S.reload;
      push({ type: 'reload', gun: e.weapon || null, T: R ? R.T : 0, empty: !!e.empty });
    } else if (e.phase === 'done') { push({ type: 'reloadEnd', gun: e.weapon || null, done: true }); reloadRef = null; }
  });
  on('weapon:switch', e => { if (e && e.phase === 'holster') holsterSeen = e; });
  on('player:jump', () => {
    const P = G.player;
    if (P && P.vaulting) { vaultNew = true; startVault(P); } else push({ type: 'jump' });
  });
  on('player:land', e => push({ type: 'land', speed: e ? +e.speed || 0 : 0 }));
  on('player:step', e => push({ type: 'step', sprint: !!(e && e.sprint), surface: e && e.surface || null }));
  on('player:hit', e => {
    const P = G.player; let dir = null;
    if (e && e.fromPos && P) { dir = new V3(e.fromPos.x - P.pos.x, 0, e.fromPos.z - P.pos.z); const l = dir.length(); if (l > 1e-4) dir.multiplyScalar(1 / l); else dir = null; }
    push({ type: 'hit', dir, amount: e ? +e.amount || 0 : 0, from: e && e.fromPos ? new V3(e.fromPos.x, e.fromPos.y, e.fromPos.z) : null });
  });

  /* ---------------------------------------------------------------- a vault: read once, when it starts */
  // web/vault.js keeps its plan private; it hands out wire() (hands, duration, climb, hand moments), last() (height,
  // over or onto, the side offset) and test(), which plans the same vault again from the same spot without moving
  // anything: that gives where it ends and the way it goes. The depth of the top is measured here, as vault.js does.
  function startVault(P) {
    const V = window.__SALTLINE_VAULT, o = vaultO;
    o.t = 0; o.from.set(P.pos.x, P.pos.y, P.pos.z); o.yaw = P.yaw; o.to.copy(o.from); o.depth = null; o.dip = 0;
    if (!V) return;
    try {
      const w = V.wire && V.wire(), info = V.last && V.last();
      if (info) { o.h = info.h; o.climb = !!info.climb; o.kind = info.mantle ? 'onto' : 'over'; o.off = info.off || 0; o.T = info.dur; }
      o.top = o.from.y + o.h;
      if (w) { o.seq = w[0]; o.handL.set(w[1], w[2], w[3]); o.handR.set(w[4], w[2], w[5]); o.T = w[6] || o.T; o.climb = w[7] === 1; o.hA = w[8]; o.hB = w[9]; }
      // the same choice start() made: same spot, same yaw, same speed (vault.js: forward speed, else P.speed)
      const fwd = -Math.sin(P.yaw) * P.vel.x - Math.cos(P.yaw) * P.vel.z;
      const r = V.test ? V.test(G, P.pos.x, P.pos.y, P.pos.z, P.yaw, Math.max(fwd, 0) || P.speed || 0) : null;
      if (r && typeof r === 'object') {
        o.yaw = r.yaw; o.dip = r.dip || 0;
        if (r.end) o.to.set(r.end.x, r.end.y, r.end.z);
      }
      if (w) o.depth = depthOf(o);
    } catch (e) { console.warn('[gamestate] vault: ' + e); }
  }
  // how deep the top is along the vault: from its front edge (the hands are 10 cm past it) to where its top ends,
  // the same probe vault.js uses (a 6 cm circle just under the top). null: deeper than 1.6 m (vault.js climbs onto it)
  function depthOf(o) {
    const boxes = G.physics && G.physics.boxes; if (!boxes) return null;
    const dx = -Math.sin(o.yaw), dz = -Math.cos(o.yaw), sx = Math.cos(o.yaw), sz = -Math.sin(o.yaw);
    const x0 = o.from.x + sx * o.off, z0 = o.from.z + sz * o.off;
    const mx = (o.handL.x + o.handR.x) / 2 - x0, mz = (o.handL.z + o.handR.z) / 2 - z0;
    const front = mx * dx + mz * dz - 0.1, y0 = o.top - 0.12, y1 = o.top - 0.01;
    // only the boxes along the probe
    const ax = x0 + dx * front, az = z0 + dz * front, bx = x0 + dx * (front + 1.6), bz = z0 + dz * (front + 1.6);
    const lx = Math.min(ax, bx) - 0.1, hx = Math.max(ax, bx) + 0.1, lz = Math.min(az, bz) - 0.1, hz = Math.max(az, bz) + 0.1;
    const near = [];
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.bulletOnly || b.max.y <= y0 || b.min.y >= y1 || b.max.x < lx || b.min.x > hx || b.max.z < lz || b.min.z > hz) continue;
      near.push(b);
    }
    for (let d = front + 0.08; d <= front + 1.6; d += 0.04) {
      const x = x0 + dx * d, z = z0 + dz * d;
      let hit = false;
      for (let i = 0; i < near.length && !hit; i++) {
        const b = near[i], cx = Math.max(b.min.x, Math.min(b.max.x, x)), cz = Math.max(b.min.z, Math.min(b.max.z, z));
        if ((x - cx) * (x - cx) + (z - cz) * (z - cz) < 0.0036) hit = true;
      }
      if (!hit) return Math.max(0, d - front);
    }
    return null;
  }

  /* ---------------------------------------------------------------- read(), once a frame */
  function read() {
    const P = G.player, W = G.weapon, tm = G.time;
    if (!P || !tm) { s.events = EMPTY; return s; }
    if (tm.frame === lastFrame) { s.events = EMPTY; return s; }        // read twice in one frame: nothing new
    lastFrame = tm.frame;
    if (!mpx && window.__mp) mpx = window.__mp;
    if (first) {   // the first read takes the game as it is: no swap, death or cook from before
      first = false; prevAlive = !!P.alive; prevKnife = !!(mpx && mpx.knife && mpx.knife.on); cookRef = mpx && mpx.frag ? mpx.frag.cook : null;
      crouchK = P.crouching ? 1 : 0; pend.length = 0;
    }
    const gs = G.game ? G.game.state : '', ran = gs !== 'paused' && gs !== 'title';   // did the player and weapon update this frame
    const dt = ran ? tm.dt : 0;
    s.t = tm.t; s.dt = tm.dt; s.frame = tm.frame; s.state = gs; s.updated = ran;

    // body
    const M = window.__SALTLINE_MATCH, live = !!(M && M.live);
    const alive = !!P.alive && !(live && !M.alive);                     // in a match a downed player stays P.alive at 1 health
    s.inMatch = live; s.enabled = P.enabled !== false;
    s.health = P.health;
    s.pos.copy(P.pos); s.vel.copy(P.vel);
    s.yaw = P.yaw; s.pitch = P.pitch; s.forward.copy(P.forward);
    s.grounded = !!P.onGround; s.crouching = !!P.crouching; s.sprinting = !!P.sprinting; s.ads = +P.ads || 0;
    s.vaulting = !!P.vaulting; s.speed = P.speed || 0; s.tune = P.tuning || null;
    const sy = Math.sin(P.yaw), cy = Math.cos(P.yaw);
    s.local.f = -sy * P.vel.x - cy * P.vel.z; s.local.s = cy * P.vel.x - sy * P.vel.z;
    const mv = G.input && G.input.move; s.move.x = mv ? mv.x : 0; s.move.y = mv ? mv.y : 0;
    // the eye eases to the crouched height by Nt.eyeRate, as the game's own eye does (Q() in the player module)
    if (alive && dt > 0) crouchK = (P.crouching ? 1 : 0) + (crouchK - (P.crouching ? 1 : 0)) * Math.exp(-EYE_RATE * dt);
    else if (!alive) crouchK = 0;
    s.crouch = crouchK; s.eyeH = EYE - (EYE - CROUCH_EYE) * crouchK;
    // the step phase, kept as the game keeps its own (f in the player module): speed x dt / stride length while on the
    // ground above 0.5 m/s, eased to the nearest whole step when standing still. A vault freezes it (the game's movement
    // returns early then). Each whole number crossed is one of the game's player:step events
    const sl = (P.tuning && P.tuning.stride) || STRIDE;
    s.strideLen = P.crouching ? sl.crouch : P.sprinting ? sl.sprint : sl.walk;
    if (alive && dt > 0 && P.onGround && !P.vaulting) {
      if (s.speed > 0.5) s.stride += s.speed * dt / s.strideLen;
      else { const r = Math.round(s.stride); s.stride = r + (s.stride - r) * Math.exp(-8 * dt); }
    }

    // peek: the match layer's lean (gun hooks 18): v eased -1..1, off = metres the eye really moved (a wall stops it)
    const ln = mpx && mpx.lean;
    s.lean.k = ln ? ln.v : 0; s.lean.x = ln ? ln.off : 0; s.lean.y = ln ? 0.2 * Math.abs(ln.v) : 0;

    // weapons
    const fr = mpx && mpx.frag, kn = mpx && mpx.knife;
    const slot = W ? W.current || null : null;
    const cook = fr ? fr.cook : null, rearm = fr ? fr.rearm : 0;
    s.slotGun = slot; s.weaponState = W ? W.state : null;
    s.hol = W && W.debug && W.debug.S ? +W.debug.S.hol || 0 : 0;
    const knifeOn = !!(kn && kn.on);
    s.gun = !alive ? null : (cook || rearm > 0) ? 'frag' : knifeOn ? 'knife' : slot;

    // reload: the weapon's own reload object (S.reload: t, T, empty, rig)
    const R = W && W.debug && W.debug.S ? W.debug.S.reload : null;
    if (R) {
      reloadO.gun = R.rig ? R.rig.id : slot; reloadO.t = R.t; reloadO.T = R.T; reloadO.empty = !!R.empty; s.reload = reloadO;
      reloadRef = R; reloadGun = reloadO.gun;
    } else {
      if (reloadRef) push({ type: 'reloadEnd', gun: reloadGun, done: false });   // cut short (a swap, a vault, going down)
      reloadRef = null; s.reload = null;
    }

    // swap: a real one (the weapon's holster and draw; also the bag's two-of-a-kind redraw) lasts while weapon.pending
    // is set. With the match layer the sidearm is retired: 2 starts a pistol swap that the same frame turns into the
    // knife, so a holster whose swap is already gone is not a swap. The knife comes and goes by knife.on (its draw is
    // 0.2 s; the gun comes back at once in the first-person view)
    const pending = W ? W.pending : null;
    if (!alive || alive !== prevAlive) {   // down, or the frame of going down or coming back: no swap (a respawn resets the hands)
      s.swap = null; swapReal = false;
    } else if (holsterSeen && pending) {
      swapO.from = holsterSeen.from; swapO.to = pending; swapO.t = 0; swapO.T = SWAP_T; s.swap = swapO; swapReal = true;
      push({ type: 'swap', from: swapO.from, to: swapO.to, T: SWAP_T });
    } else if (knifeOn !== prevKnife && kn) {
      swapO.from = knifeOn ? slot : 'knife'; swapO.to = knifeOn ? 'knife' : slot; swapO.t = 0; swapO.T = KNIFE_DRAW; s.swap = swapO; swapReal = false;
      push({ type: 'swap', from: swapO.from, to: swapO.to, T: KNIFE_DRAW });
    } else if (s.swap) {
      swapO.t += dt;
      if (swapReal) { if (pending) swapO.to = pending; else s.swap = null; }
      else if (swapO.t >= swapO.T) s.swap = null;
    }
    holsterSeen = null; prevKnife = knifeOn;

    // frag (the match layer's frag: cook { t: fuse left }, rearm counting down after it leaves the hand)
    if (cook) {
      if (cook !== cookRef) {   // the pin just came out; one stepFrags may already have run on it (it sets aimWas)
        cookRef = cook; cookT = cook.t + (cook.aimWas !== undefined ? tm.dt : 0);
        push({ type: 'cook', T: cookT });
      }
      nadeO.phase = 'cook'; nadeO.t = Math.max(0, cookT - cook.t); nadeO.T = cookT; s.nade = nadeO; lastCookT = cook.t;
    } else {
      if (cookRef) {            // out of the hand: thrown, put back (aim, pause, focus lost), dropped (going down) or burst in the hand
        cookRef = null;
        if (rearm > PUTBACK_T + 0.02) {
          nadeO.phase = 'throw'; nadeO.T = THROW_T;
          push({ type: 'throw', drop: !alive || P.enabled === false, inHand: lastCookT <= tm.dt + 0.02 });
        } else { nadeO.phase = 'cancel'; nadeO.T = PUTBACK_T; push({ type: 'uncook' }); }
      }
      if (rearm > 0 && s.nade) { nadeO.t = Math.max(0, nadeO.T - rearm); }
      else s.nade = null;
    }

    // knife: a swing starts when knife.seq goes up; knife.t counts its 0.3 s down
    if (kn) {
      if (prevKseq >= 0 && kn.seq !== prevKseq) push({ type: 'knife' });
      prevKseq = kn.seq;
      if (kn.on && kn.t > 0) { slashO.t = KNIFE_SWING - kn.t; s.slash = slashO; } else s.slash = null;
    }

    // vault: started by the jump event above; t runs while vault.js says it is active
    const V = window.__SALTLINE_VAULT, active = !!(V && V.active && V.active());
    if (vaultNew) {
      vaultNew = false; vaultOn = true; s.vault = vaultO;
      push({ type: 'vault', t: 0, T: vaultO.T, kind: vaultO.kind, top: vaultO.top, depth: vaultO.depth, from: vaultO.from.clone(), to: vaultO.to.clone(), yaw: vaultO.yaw, h: vaultO.h, climb: vaultO.climb });
    } else if (vaultOn) {
      if (active) vaultO.t += dt;
      else { vaultOn = false; s.vault = null; const l = V && V.last && V.last(); push({ type: 'vaultEnd', how: l ? l.end : '' }); }
    }

    // going down and coming back
    if (alive !== prevAlive) {
      if (!alive) {
        let headshot = null, gun = null;
        const dl = live && mpx && mpx.mp && mpx.mp.dl;              // the match layer's deaths: [seq, killer, cause, hs]
        if (dl && dl.length) { const d = dl[dl.length - 1]; gun = d[2] || null; headshot = !!d[3]; }
        push({ type: 'die', headshot, gun });
        s.reload = null; s.swap = null; s.nade = null; s.slash = null; reloadRef = null; cookRef = null;
      } else push({ type: 'respawn' });
      prevAlive = alive;
    }
    s.alive = alive;

    // hand out this frame's events; the next frame's go into the other list
    const out = pend; pend = spare; pend.length = 0; spare = out;
    s.events = out;
    return s;
  }

  function dispose() { for (const f of offs) try { f(); } catch { /* gone */ } offs.length = 0; }
  return { read, dispose, state: s };
}
