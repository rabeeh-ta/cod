/* Every other player in a Beta match, drawn as the new soldier (Irfan, 16 Dec 2026: "the new characters should also be in
   beta mode"; a Beta player only ever meets Beta players, so every page in the room has this). rig.js makes it and calls
   frame(dt) once a drawing, before the game draws.

   Each player is a body of their own (rig-body.js, the same pose code as your own), driven from what the game already
   knows about them (their place, aim, stance, sprint, aim down the sights, peek, gun, shots, the knife, deaths, the vault
   from vt) and one key of the Beta build's own in their presence: pn, lying down (scripts/gun-hooks.mjs 25, sent by
   wire() below). The game's own figure for them is hidden while their body is drawn.

   Hits land on what is drawn: G.enemies.raycast is wrapped so that a player with a body is hit on that body (the head, a
   sphere between the Head and HeadTop_End bones; the trunk from the hips to the neck; each leg), and the game's own
   standing or crouching capsule is used only for a player whose body is not ready, or whose pose is older than 0.6 s
   (between poses a body is carried along with its player). The rest of a hit (damage, the hit going out, fair play) is the game's.

   Cost (60 fps first): making a body takes about 60 ms here, so up to 9 are made while the page is on the menus, one per
   idle moment, and kept. In a match the bodies are posed within a budget of about 2 ms a frame: the nearest one in view
   every frame (on Low graphics half the budget), the others in turn (each gets the time it missed), and a player behind you only follows their place. On
   a slower machine each pose costs more, so fewer are posed a frame and the far ones move at a lower rate; the frame
   itself stays where it was.                                                                                            */
import { makeBody } from './rig-body.js';
import { makeHelmet } from './rig-helmet.js';

const TEAMS = ['#ff4b3e', '#3f8cff'];
const WANT = window.__saltlineMaps && window.__saltlineMaps.watch ? 10 : 9, BUDGET_MS = 2, STALE = 0.6;

export function makeRemotes(T, G) {
  const V3 = () => new T.Vector3();
  const M = () => window.__SALTLINE_MATCH;
  const pool = [], live = new Map();   // live: R (the game's own record of a player) -> E (their body and its state)
  let making = false, frameN = 0, credit = 0, liveSince = 0, wasLive = false;
  const frustum = new T.Frustum(), pv = new T.Matrix4(), sph = new T.Sphere(V3(), 1.2);

  /* ---- the bodies, made ahead while nothing is being played */
  function fill() {
    if (making || pool.length + live.size >= WANT) return;
    // never in the middle of play (each is a long task): on the menus, in the first seconds of a match (it is still loading
    // in, and a reload straight back into one finds none made), or while you are down
    const m = M(); if (m && m.on) { let dead = false; try { dead = !G.player.alive; } catch { /* as alive */ } if (!(dead || performance.now() - liveSince < 5000)) return; }
    making = true;
    const idle = window.requestIdleCallback || (f => setTimeout(f, 60));
    idle(async () => {
      try {
        const box = { R: null };
        const B = await makeBody(T, G);
        B.setVisible(false);
        const helmet = makeHelmet(T, B, () => helmetOf(box.R));
        pool.push({ B, box, helmet });
      } catch (e) { console.warn('[beta] another soldier: ' + (e && e.message || e)); }
      making = false;
    }, { timeout: 2000 });
  }
  function helmetOf(R) {
    if (!R) return null; const m = M();
    if (m && m.mode === 'tdm' && (R.tm === 0 || R.tm === 1)) return TEAMS[R.tm];
    return typeof R.c === 'string' && /^#[0-9a-f]{6}$/i.test(R.c) ? R.c.toLowerCase() : null;
  }

  /* ---- one player's state, in the shape the body is driven from (rig-state.js / gamestate.js) */
  function newEntry(slot, R) {
    slot.box.R = R;
    return Object.assign(slot, { R, acc: 0, tickAt: -1, posed: false, prev: R.pos.clone(), vel: V3(), wasAlive: !!R.alive, wasAir: !!R.air,
      shSeq: R.shSeq, slashT: 0, evq: [], ms: 0, at: R.pos.clone(), bodyAt: V3(), gun: 'rifle', slot: 'rifle', vSeq: undefined, v: null, pn: 0, t: 0,
      s: { t: 0, dt: 0, alive: true, health: 100, pos: V3(), vel: V3(), yaw: 0, pitch: 0, forward: V3(0, 0, -1), grounded: true, crouch: 0,
        crouching: false, sprinting: false, ads: 0, lean: { k: 0, x: 0, y: 0 }, gun: 'rifle', slotGun: 'rifle', ammo: 99, weaponState: 'idle',
        reload: null, swap: null, nade: null, vault: null, events: [], frame: 0, state: 'playing', enabled: true, inMatch: true, updated: true,
        speed: 0, local: { f: 0, s: 0 }, move: { x: 0, y: 0 }, eyeH: 1.68, vaulting: false, slash: null, hol: 0, stride: 0, strideLen: 1.55, tune: null } });
  }
  const GUN = w => (w === 2 ? 'knife' : w === 3 ? 'shotgun' : w === 4 ? 'sniper' : 'rifle');
  function read(E, dt) {
    const R = E.R, s = E.s, ev = [];
    s.dt = dt; s.t += dt; E.t += dt;
    const alive = !!R.alive;
    if (alive && !E.wasAlive) ev.push({ type: 'respawn' });
    if (!alive && E.wasAlive) ev.push({ type: 'die' });
    E.wasAlive = alive; s.alive = alive;
    // where and how fast: the game's own smoothed place for them
    s.pos.copy(R.pos);
    if (dt > 0) { const k = 1 - Math.exp(-12 * dt); E.vel.x += ((R.pos.x - E.prev.x) / dt - E.vel.x) * k; E.vel.z += ((R.pos.z - E.prev.z) / dt - E.vel.z) * k; E.vel.y = (R.pos.y - E.prev.y) / dt; }
    if (E.vel.lengthSq() > 400) E.vel.set(0, 0, 0);
    s.vel.copy(E.vel); E.prev.copy(R.pos);
    s.yaw = R.yaw || 0; s.pitch = R.pitch || 0; s.forward.set(-Math.sin(s.yaw), 0, -Math.cos(s.yaw));
    const air = !!R.air;
    if (air && !E.wasAir && s.vel.y > 0.5) ev.push({ type: 'jump' });
    E.wasAir = air; s.grounded = !air;
    E.pn = R.pr && R.pr.pn === 1 ? 1 : 0;
    s.crouching = !!R.crouch; s.sprinting = !!R.sprint && !E.pn; s.ads = R.ads ? 1 : 0; s.crouch = R.crouchT || 0;
    const lx = Number.isFinite(R.loS) ? R.loS : 0; s.lean.x = Math.abs(lx) > 0.03 ? lx : 0; s.lean.k = Math.max(-1, Math.min(1, s.lean.x / 0.5)); s.lean.y = 0.4 * Math.abs(s.lean.x);
    // the gun in the hands, and the one in the slot while the knife is out
    const g = GUN(R.w); if (g !== 'knife') E.slot = g; s.gun = g; s.slotGun = E.slot;
    if (R.shSeq !== E.shSeq) { if (E.shSeq !== undefined && alive) ev.push({ type: g === 'knife' ? 'knife' : 'fire' }); E.shSeq = R.shSeq; }
    if ((R.slashT || 0) > E.slashT + 0.05 && alive) ev.push({ type: 'knife' });
    E.slashT = R.slashT || 0;
    s.speed = Math.hypot(s.vel.x, s.vel.z);
    s.local.f = s.vel.x * s.forward.x + s.vel.z * s.forward.z; s.local.s = s.vel.x * -s.forward.z + s.vel.z * s.forward.x;
    try { s.tune = G.player.tuning || null; } catch { s.tune = null; }
    // the vault, from their vt (web/vault.js wire(): seq, left hand x y z, right hand x z, T, climb, hA, hB), as
    // rig-state.js readVault builds it for your own; a vault that began before this page met them is not shown
    const vt = R.pr && R.pr.vt;
    if (Array.isArray(vt) && vt.length >= 8) {
      if (E.vSeq === undefined) E.vSeq = vt[0];
      else if (vt[0] !== E.vSeq && alive) { E.vSeq = vt[0]; E.v = { seq: vt[0], from: E.prev.clone().sub(s.vel.clone().multiplyScalar(dt)), speed: s.speed, t: 0 }; ev.push({ type: 'vault', seq: vt[0] }); }
    }
    if (E.v) {
      const v = E.v, Tt = +vt[6] || 0.6; v.t += dt;
      if (!Array.isArray(vt) || v.t > Tt) E.v = null;
      else {
        const sx = vt[4] - vt[1], sz = vt[5] - vt[3], yaw = Math.atan2(-sz, sx), top = vt[2] - 0.03, fx = -Math.sin(yaw), fz = -Math.cos(yaw), mx = (vt[1] + vt[4]) / 2, mz = (vt[3] + vt[5]) / 2;
        const climb = vt[7] === 1;
        Object.assign(v, { dist: (mx - v.from.x) * fx + (mz - v.from.z) * fz - 0.1, T: Tt, kind: climb ? 'onto' : 'over', top, h: top - v.from.y, mantle: climb, climb, yaw,
          hA: +vt[8] || 0.2, hB: +vt[9] || 0.85, off: 0, depth: null, to: null });
      }
    }
    s.vault = E.v; s.vaulting = !!E.v;
    if (ev.length) { for (const e of ev) if (E.evq.length < 16) E.evq.push(e); }
    return s;
  }

  /* ---- lying down and getting up, as they did (the body's own clips) */
  function prone(E) {
    const st = E.B.st;
    if (!E.R.alive || st.dead) return;
    if (E.pn && !st.proneMode) { if (E.B.goProne()) { /* (no room by this page's measure: lie down all the same, as they did) */ st.busy = 'down'; st.proneMode = true; E.B.play(E.B.DOWN.clip, { full: true, speed: E.B.DOWN.speed, fadeIn: 0.18, fadeOut: 0.25, tag: 'stance', onEnd: () => { st.stance = 'prone'; st.busy = null; } }); } }
    else if (!E.pn && st.proneMode && st.stance === 'prone' && !st.busy) E.B.proneTo(E.R.crouch ? 'crouch' : 'stand');
  }

  /* ---- each drawing */
  function inMatch() { const m = M(); return !!(m && m.on); }   // (played or watched)
  function release(E) { E.B.setVisible(false); E.box.R = null; if (E.R.av && E.R.av.group) E.R.av.group.visible = true; live.delete(E.R); pool.push({ B: E.B, box: E.box, helmet: E.helmet }); }
  const prof = { read: 0, pose: 0, posed: 0, n: 0 };
  function frame(dt) {
    frameN++; const tf = performance.now();
    const nowLive = inMatch(); if (nowLive && !wasLive) liveSince = performance.now(); wasLive = nowLive;
    fill();
    if (!inMatch()) { for (const E of [...live.values()]) release(E); return; }
    const players = new Set(); try { for (const R of M().players()) players.add(R); } catch { /* none */ }
    for (const E of [...live.values()]) if (!players.has(E.R)) release(E);
    for (const R of players) if (!live.has(R) && pool.length) { const slot = pool.shift(); live.set(R, newEntry(slot, R)); }
    if (!live.size) return;
    const cam = G.camera; pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); frustum.setFromProjectionMatrix(pv);
    const order = [];
    for (const E of live.values()) {
      read(E, dt);   // (cheap: their state, every frame; what happened waits in evq for the body's next turn)
      E.acc += dt;
      sph.center.set(E.R.pos.x, E.R.pos.y + 0.9, E.R.pos.z);
      E.seen = frustum.intersectsSphere(sph); E.d = cam.position.distanceTo(sph.center);
      order.push(E);
      // between two poses the body is carried along with them (a pose may be a few frames old on a slow machine)
      if (E.posed) { const dx = E.R.pos.x - E.at.x, dy = E.R.pos.y - E.at.y, dz = E.R.pos.z - E.at.z; E.B.body.position.set(E.bodyAt.x + dx, E.bodyAt.y + dy, E.bodyAt.z + dz); E.B.gunRoot.position.set(dx, dy, dz); }
      // their body instead of the game's figure (the game shows that figure again every update: it is hidden for each drawing)
      const show = E.posed && !E.err;
      E.B.setVisible(show && E.seen);
      if (E.R.av && E.R.av.group) E.R.av.group.visible = !show;
    }
    // shadows: only on High and Ultra, and only within 25 m (each soldier is 28 pieces, each drawn again for its shadow)
    const q = (G.quality && G.quality.name) || '', hi = q === 'high' || q === 'ultra';
    for (const E of order) { const want = hi && E.d < 25; if (E.shadow !== want) { E.shadow = want; E.B.body.traverse(o => { if (o.isMesh) o.castShadow = want; }); E.B.gunRoot.traverse(o => { if (o.isMesh) o.castShadow = want; }); } }
    // posed on a steady allowance of time a frame (2 ms; 1 ms on Low), whoever is most overdue first: the time since their
    // last pose, weighted up close (10 m: 2x; 3 m: 5x) and in view; a body never posed goes first. On a slow machine a pose
    // costs more, so each is posed less often, and the frame keeps its time
    const budget = q === 'low' ? BUDGET_MS / 2 : BUDGET_MS;
    credit = Math.min(credit + budget, budget * 3);
    for (const E of order) E.score = !E.posed ? 1e9 : E.acc * (1 + 10 / Math.max(1, E.d || 0)) * (E.seen ? 1 : 0.15) + (E.evq.some(e => e.type === 'die' || e.type === 'vault') ? 1 : 0);
    order.sort((a, b) => b.score - a.score);
    const t0 = performance.now();
    for (const E of order) {
      if (credit <= 0) break;
      if (!E.seen && E.posed && E.acc < 0.5 && !E.evq.some(e => e.type === 'die' || e.type === 'vault')) continue;   // behind you: posed only now and then, so a turn finds it near right
      const t1 = performance.now(), step = Math.min(0.1, E.acc);
      try { E.B.gunRoot.position.set(0, 0, 0); E.s.events = E.evq; E.B.drive(E.s, step); prone(E); E.B.tick(step); E.acc = 0; E.evq = []; E.tickAt = E.t; E.posed = true; E.at.copy(E.R.pos); E.bodyAt.copy(E.B.body.position); } catch (e) { if (!E.err) console.warn('[beta] a player\'s pose: ' + (e && e.stack || e)); E.err = e; }
      E.ms = performance.now() - t1; prof.posed++; credit -= E.ms;
    }
    prof.n++; prof.pose += performance.now() - t0; prof.read += t0 - tf;
  }

  /* ---- hits on what is drawn */
  const HIT = { dist: 0, point: V3(), normal: V3(), enemy: null, part: 'body' };
  const a = V3(), b = V3(), c = V3(), tmp = V3();
  function raySphere(o, d, p, r, lim) { tmp.subVectors(o, p); const bb = tmp.dot(d), cc = tmp.lengthSq() - r * r, disc = bb * bb - cc; if (disc < 0) return -1; const t = -bb - Math.sqrt(disc); return t >= 0 && t <= lim ? t : -1; }
  function rayCapsule(o, d, p0, p1, r, lim) {   // nearest t of a ray against a capsule p0-p1 of radius r, or -1 (sampled along the segment: spheres every r/2)
    const L = p0.distanceTo(p1), n = Math.max(1, Math.ceil(L / (r * 0.5))); let best = -1;
    for (let i = 0; i <= n; i++) { c.lerpVectors(p0, p1, i / n); const t = raySphere(o, d, c, r, best < 0 ? lim : best); if (t >= 0) best = t; }
    return best;
  }
  // a body's hit shapes, from its bones, once a drawing (a shotgun's 13 pellets ask 13 times)
  function shapes(E) {
    if (E.shAt === frameN && E.sh) return E.sh;
    E.B.body.updateMatrixWorld(true);
    const H = E.sh || (E.sh = { hc: V3(), hips: V3(), neck: V3(), legs: [[V3(), V3()], [V3(), V3()]], mid: V3(), r: 1.3 }), P = n => E.B.J(n).matrixWorld;
    H.hc.setFromMatrixPosition(P('Head')).lerp(tmp.setFromMatrixPosition(P('HeadTop_End')), 0.5);
    H.hips.setFromMatrixPosition(P('Hips')); H.neck.setFromMatrixPosition(P('Neck'));
    H.legs[0][0].setFromMatrixPosition(P('LeftUpLeg')); H.legs[0][1].setFromMatrixPosition(P('LeftFoot'));
    H.legs[1][0].setFromMatrixPosition(P('RightUpLeg')); H.legs[1][1].setFromMatrixPosition(P('RightFoot'));
    H.mid.copy(H.hips);
    E.shAt = frameN; return H;
  }
  function wrapRay() {
    const E0 = G.enemies, orig = E0.raycast;
    if (!orig || orig.__beta) return;
    const mine = function (o, d, max = 300) {
      if (!inMatch()) return orig.call(this, o, d, max);
      const own = [];
      for (const E of live.values()) if (E.R.hittable && E.posed && !E.err && E.t - E.tickAt <= STALE) { own.push(E); E.R.hittable = false; }
      const lyingBare = []; try { for (const R of M().players()) if (R.hittable && R.pr && R.pr.pn === 1 && !own.some(E => E.R === R)) { lyingBare.push(R); R.hittable = false; } } catch { /* none */ }
      let best;
      try { best = orig.call(this, o, d, max); } finally { for (const E of own) E.R.hittable = true; for (const R of lyingBare) R.hittable = true; }
      if (!own.length && !lyingBare.length) return best;
      let lim = best ? best.dist : max, got = null, part = 'body';
      for (const E of own) {
        if (E.R.pos.distanceToSquared(o) > (lim + 3) * (lim + 3)) continue;
        const H = shapes(E);
        if (raySphere(o, d, H.mid, H.r, lim) < 0 && H.mid.distanceToSquared(o) > H.r * H.r) continue;   // (nowhere near this one)
        const th = raySphere(o, d, H.hc, 0.15, lim);
        let tb = rayCapsule(o, d, H.hips, H.neck, 0.24, lim);
        for (const [u, f] of H.legs) { const t = rayCapsule(o, d, u, f, 0.12, tb < 0 ? lim : tb); if (t >= 0) tb = t; }
        if (th >= 0 && (tb < 0 || th <= tb + 0.15)) { lim = th; got = E; part = 'weak'; }
        else if (tb >= 0) { lim = tb; got = E; part = 'body'; }
      }
      // a player lying down with no body posed here: the game's standing or crouching capsule would be over them, so the
      // lying shape instead (along their aim, the hips at their place: trunk 0.25 m up, the head 0.8 m ahead)
      for (const R of lyingBare) {
        const fx = -Math.sin(R.yaw || 0), fz = -Math.cos(R.yaw || 0), y = R.pos.y;
        a.set(R.pos.x - fx * 0.9, y + 0.2, R.pos.z - fz * 0.9); b.set(R.pos.x + fx * 0.55, y + 0.25, R.pos.z + fz * 0.55);
        const tb = rayCapsule(o, d, a, b, 0.24, lim), hc = V3().set(R.pos.x + fx * 0.8, y + 0.3, R.pos.z + fz * 0.8), th = raySphere(o, d, hc, 0.15, lim);
        if (th >= 0 && (tb < 0 || th <= tb + 0.15)) { lim = th; got = { R }; part = 'weak'; } else if (tb >= 0) { lim = tb; got = { R }; part = 'body'; }
      }
      if (!got) return best;
      HIT.dist = lim; HIT.part = part; HIT.enemy = got.R.proxy;
      HIT.point.copy(o).addScaledVector(d, lim);
      HIT.normal.set(HIT.point.x - got.R.pos.x, 0, HIT.point.z - got.R.pos.z).normalize();
      if (HIT.normal.lengthSq() < 0.5) HIT.normal.copy(d).negate();
      return HIT;
    };
    mine.__beta = true; mine.__orig = orig; E0.raycast = mine;
  }
  wrapRay();

  // what this page adds to its own presence (scripts/gun-hooks.mjs 25): lying down, going down or lying
  window.__SALTLINE_WIRE = () => { const p = window.__TPP_PRONE; const st = p && p.state; return { pn: st === 'down' || st === 'prone' ? 1 : 0 }; };

  return { frame, live, pool, prof, get made() { return pool.length + live.size; }, stats: () => [...live.values()].map(E => ({ peer: E.R.peer, posed: E.posed, seen: E.seen, d: +(E.d || 0).toFixed(1), pn: E.pn, stance: E.B.st.stance, err: E.err ? String(E.err) : '' })) };
}
