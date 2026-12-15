// The game's state for the rig, in the shape tpp/CONTRACT.md gives gamestate.js, read straight from G. The rig uses
// tpp/gamestate.js (the fuller state reader) once it is there; this is what it uses until then, and if that file fails.
// Fields the contract has that the rig never reads (health, weaponState...) are filled where it is cheap.
export function makeGameState(G) {
  const T = G.THREE, P = G.player, W = G.weapon, VLT = () => window.__SALTLINE_VAULT;
  const s = { t: 0, dt: 0, alive: true, health: 100, pos: new T.Vector3(), vel: new T.Vector3(), yaw: 0, pitch: 0, forward: new T.Vector3(0, 0, -1),
    grounded: true, crouch: 0, crouching: false, sprinting: false, ads: 0, lean: { k: 0, x: 0, y: 0 }, gun: 'rifle', ammo: null, weaponState: '',
    reload: null, swap: null, nade: null, vault: null, events: [], src: 'rig-state' };
  const q = [];
  const subs = [], on = (n, f) => { try { G.events.on(n, f); subs.push([n, f]); } catch { /* no such event */ } };
  on('weapon:fire', e => q.push({ type: 'fire', gun: e && e.weapon }));
  on('weapon:switch', e => { if (e && e.phase === 'holster') q.push({ type: 'swap', from: e.from, to: e.to, T: 0.6 }); });
  on('player:jump', () => { if (!P.vaulting) q.push({ type: 'jump' }); });
  on('player:land', e => q.push({ type: 'land', speed: e && e.speed }));
  on('player:hit', e => q.push({ type: 'hit', dir: e && e.fromPos || null }));
  on('player:dead', () => q.push({ type: 'die', headshot: false, gun: null }));
  // a grenade's cook: net.js has web/fragpath.js draw the cooked grenade's path every frame, handing it the cook (or null)
  let cook = null, cookT = 0, wrapped = false;
  const wrapFrag = () => {
    const F = window.__SALTLINE_FRAGPATH; if (!F || wrapped || typeof F.step !== 'function') return;
    const step0 = F.step; wrapped = true;
    F.step = function (G_, P_, FRAG, c) { cook = c || null; return step0.apply(this, arguments); };
  };
  let swap = null, wasAlive = P.alive, wasCook = false, lastT = null;
  const prev = P.pos.clone();
  return {
    stop() { for (const [n, f] of subs.splice(0)) try { G.events.off(n, f); } catch { /* gone */ } },   // when gamestate.js takes over
    read() {
      wrapFrag();
      const t = G.time ? G.time.t : performance.now() / 1000;
      s.dt = lastT == null ? 0 : Math.max(0, t - lastT); lastT = t; s.t = t;
      s.events = q.splice(0);
      s.alive = !!P.alive; s.health = P.health;
      if (s.alive && !wasAlive) s.events.push({ type: 'respawn' });
      wasAlive = s.alive;
      s.pos.copy(P.pos); s.vel.copy(P.vel); s.yaw = P.yaw; s.pitch = P.pitch; s.forward.copy(P.forward);
      s.grounded = !!P.onGround; s.crouching = !!P.crouching; s.sprinting = !!P.sprinting; s.ads = +P.ads || 0;
      // the peek: the eye's offset across the body (the game keeps its lean to itself); its dip is 0.4 m per metre across
      const rx = Math.cos(P.yaw), rz = -Math.sin(P.yaw), x = (P.eye.x - P.pos.x) * rx + (P.eye.z - P.pos.z) * rz;
      s.lean.x = Math.abs(x) > 0.03 ? x : 0; s.lean.k = Math.max(-1, Math.min(1, s.lean.x / 0.5)); s.lean.y = 0.4 * Math.abs(s.lean.x);
      s.crouch = Math.max(0, Math.min(1, (1.68 - (P.eye.y - P.pos.y + s.lean.y)) / (1.68 - 1.05)));
      s.gun = W.current || null; s.ammo = Number.isFinite(W.ammo) ? W.ammo : null; s.weaponState = W.state;
      const S = W.debug && W.debug.S, R = S && S.reload;
      s.reload = R ? { gun: (R.rig && R.rig.id) || s.gun, t: R.t, T: R.T, empty: !!R.empty } : null;
      for (const e of s.events) if (e.type === 'swap') swap = { from: e.from, to: e.to, t: 0, T: 0.6 };
      if (swap) { swap.t += s.dt; if (swap.t > swap.T) swap = null; }
      s.swap = swap;
      if (cook && !wasCook) s.events.push({ type: 'cook' });
      if (!cook && wasCook) s.events.push({ type: 'throw' });
      if (cook) cookT += s.dt; else cookT = 0;
      wasCook = !!cook;
      s.nade = cook ? { phase: 'cook', t: cookT, T: cook.t } : null;
      s.vault = readVault(G, s.vault, prev, s.events);
      prev.copy(P.pos);
      return s;
    },
  };
}

// the vault, from web/vault.js's own numbers (wire(): [seq, hand L x y z, hand R x z, T, climb, hA, hB]; last(): h, mantle,
// t the fraction done). old: the last frame's (kept while the same vault goes on); from: where the player stood the frame
// before it started. Returns null when the player is not vaulting
export function readVault(G, old, from, events) {
  const P = G.player, V = window.__SALTLINE_VAULT;
  if (!V || !P.vaulting || !V.wire || !V.last) return null;
  const w = V.wire(), info = V.last(); if (!w || !info) return null;
  const sx = w[4] - w[1], sz = w[5] - w[3], yaw = Math.atan2(-sz, sx), top = w[2] - 0.03, Tt = +w[6] || info.dur || 0.6;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw), mx = (w[1] + w[4]) / 2, mz = (w[3] + w[5]) / 2;
  let v = old && old.seq === w[0] ? old : null;
  if (!v) { v = { seq: w[0], from: from.clone(), speed: Math.hypot(P.vel.x, P.vel.z) }; if (events) events.push({ type: 'vault', seq: w[0] }); }
  // the face ahead of where the vault started: the hands go 10 cm past it (vault.js plan())
  v.dist = (mx - v.from.x) * fx + (mz - v.from.z) * fz - 0.1;
  Object.assign(v, { t: (info.t || 0) * Tt, T: Tt, kind: info.mantle ? 'onto' : 'over', top, h: info.h, mantle: !!info.mantle, climb: !!info.climb, yaw, hA: +w[8] || 0.2, hB: +w[9] || 0.85, off: info.off || 0, depth: null, to: null });
  return v;
}
