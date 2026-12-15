/* A test tool, not a feature: a camera that flies through the map in the player's own body (the game's
   moveCapsule, 0.32 m round and 1.8 m tall, the eye at 1.6 m, no gravity), so it stops at every wall, floor and
   ceiling a player would, and goes through only what a player goes through (shots-only roofs, plants).
   It also stays where a player can be (Irfan, 15 Dec 2026: not past the edge, not over the boundary wall): on a map
   whose _debug.reach() gives `fly` (Alpine and its beta), the camera's feet stay over a place a player stands on
   (the ground inside the edge or a top reach() got to, within 0.75 m) and at most a jump (1.3 m) over the highest
   such top within a running jump (3.5 m). Working that out takes the reach check's time (about 15 s) once a page.
   net.js loads it only on a page opened with ?fly=1 (kept in localStorage until ?fly=0). The ` key (left of 1)
   turns it on and off, on the menus or in a solo mission; never in an online match (it turns itself off if one starts). While it is on, the game gets no keys or clicks: the player
   stands where they were. */
(() => {
  'use strict';
  const EYE = 1.6, R = 0.32, TALL = 1.8, SENS = 0.0022, SPEEDS = [1, 2, 4, 8, 16];
  let on = false, pos = null, vel = { x: 0, y: 0, z: 0 }, yaw = 0, pitch = 0, last = 0, sp = 2, hud = null, hooked = false;
  const keys = new Set();
  let lim;                    // undefined: not worked out yet; null: this map gives no reach data (walls only)
  const G = () => window.__G;

  function hook() {
    const g = G(); if (hooked || !g || !g.render || !g.render.frame || !g.physics) return hooked;
    const frame = g.render.frame.bind(g.render);
    g.render.frame = function (...a) { if (on) { if (online()) stop(); else step(g); } return frame(...a); };    // moved before the frame, which copies the camera for the gun
    return (hooked = true);
  }

  const CELL = 0.5, UNDER_R = 0.75, TOP_R = 3.5, JUMP = 1.3;
  function buildLimit() {
    const M = window.__SALTLINE_MAP, R = M && M._debug && M._debug.reach ? M._debug.reach() : null, F = R && R.fly;
    if (!F) return null;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, , z] of F.spots) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    x0 -= 10; z0 -= 10; x1 += 10; z1 += 10;
    const W = Math.ceil((x1 - x0) / CELL), H = Math.ceil((z1 - z0) / CELL), under = new Float32Array(W * H).fill(Infinity), top = new Float32Array(W * H).fill(-Infinity);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const gy = F.ground(x0 + (i + 0.5) * CELL, z0 + (j + 0.5) * CELL); if (gy != null) { under[j * W + i] = gy; top[j * W + i] = gy; } }
    for (const [x, y, z] of F.spots) { const c = Math.floor((z - z0) / CELL) * W + Math.floor((x - x0) / CELL); under[c] = Math.min(under[c], y); top[c] = Math.max(top[c], y); }
    // spread: the lowest support within 0.75 m, the highest top within 3.5 m (square, run along each axis in turn)
    const spread = (a, r, pick) => { const n = Math.round(r / CELL), b = new Float32Array(a.length);
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { let v = a[j * W + i]; for (let d = -n; d <= n; d++) { const q = i + d; if (q >= 0 && q < W) v = pick(v, a[j * W + q]); } b[j * W + i] = v; }
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { let v = b[j * W + i]; for (let d = -n; d <= n; d++) { const q = j + d; if (q >= 0 && q < H) v = pick(v, b[q * W + i]); } a[j * W + i] = v; }
      return a; };
    spread(under, UNDER_R, Math.min); spread(top, TOP_R, Math.max);
    return { x0, z0, W, H, under, top };
  }
  const cellOf = (x, z) => { const i = Math.floor((x - lim.x0) / CELL), j = Math.floor((z - lim.z0) / CELL); return i < 0 || j < 0 || i >= lim.W || j >= lim.H ? -1 : j * lim.W + i; };
  function allowed(p) { if (!lim) return true; const c = cellOf(p.x, p.z); return c >= 0 && lim.under[c] <= p.y + 0.5 && p.y <= lim.top[c] + JUMP; }
  function nearestAllowed(p) {          // the camera started somewhere no player can be (the menus' camera): the nearest place one can
    let best = null, bd = Infinity;
    for (let c = 0; c < lim.W * lim.H; c++) { if (!isFinite(lim.under[c])) continue; const x = lim.x0 + (c % lim.W + 0.5) * CELL, z = lim.z0 + (Math.floor(c / lim.W) + 0.5) * CELL, d = (x - p.x) ** 2 + (z - p.z) ** 2;
      if (d < bd && allowed({ x, y: lim.under[c], z })) { bd = d; best = { x, y: lim.under[c], z }; } }
    return best || p;
  }

  const online = () => { try { const M = window.__SALTLINE_MATCH; return !!(M && M.live); } catch { return false; } };   // never in a match with other players: it would be a free scout
  function start() {
    const g = G(); if (!hook() || online()) return;
    if (lim === undefined) {           // the first time on this page: run the map's reach check (it holds the page for a few seconds)
      show(); hud.textContent = 'FLY  working out where a player can go (about 15 s)…';
      setTimeout(() => { try { lim = buildLimit(); } catch (e) { console.warn('[fly] no reach data:', e); lim = null; } start(); }, 50);
      return;
    }
    const cam = g.camera, e = new g.THREE.Euler().setFromQuaternion(cam.quaternion, 'YXZ');
    yaw = e.y; pitch = e.x; pos = { x: cam.position.x, y: cam.position.y - EYE, z: cam.position.z };
    if (lim && !allowed(pos)) pos = nearestAllowed(pos);
    vel = { x: 0, y: 0, z: 0 }; g.physics.moveCapsule(pos, { x: 0, y: 0, z: 0 }, 0, R, TALL, false);   // out of anything it starts in
    last = performance.now(); keys.clear(); on = true; show();
  }
  function stop() { on = false; keys.clear(); if (hud) hud.style.display = 'none'; if (document.pointerLockElement === document.body) document.exitPointerLock(); }

  function step(g) {
    const now = performance.now(), dt = Math.min(0.05, Math.max(0, (now - last) / 1000)); last = now;
    const k = c => (keys.has(c) ? 1 : 0), f = k('KeyW') - k('KeyS'), s = k('KeyD') - k('KeyA'), u = k('Space') + k('KeyE') - k('KeyC') - k('KeyQ');
    const fast = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 3 : 1, v = SPEEDS[sp] * fast, cp = Math.cos(pitch);
    // forward is where the camera looks, so W climbs when looking up
    const fx = -Math.sin(yaw) * cp, fy = Math.sin(pitch), fz = -Math.cos(yaw) * cp, rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const want = { x: (f * fx + s * rx) * v, y: (f * fy + u) * v, z: (f * fz + s * rz) * v }, ease = Math.min(1, dt * 10);
    for (const a of ['x', 'y', 'z']) vel[a] += (want[a] - vel[a]) * ease;
    // the player's body (it zeroes what runs into a wall, floor or ceiling); a move that would leave where a player can be
    // is tried again without its climb, then along each axis alone, so the camera slides along the limit
    let moved = false;
    for (const m of [[1, 1, 1], [1, 0, 1], [0, 1, 0], [1, 0, 0], [0, 0, 1]]) {
      const p = { x: pos.x, y: pos.y, z: pos.z }, v = { x: vel.x * m[0], y: vel.y * m[1], z: vel.z * m[2] };
      g.physics.moveCapsule(p, v, dt, R, TALL, false);
      if (allowed(p)) { pos = p; vel = v; moved = true; break; }
    }
    if (!moved) vel = { x: 0, y: 0, z: 0 };
    const cam = g.camera; cam.position.set(pos.x, pos.y + EYE, pos.z); cam.rotation.order = 'YXZ'; cam.rotation.set(pitch, yaw, 0); cam.updateMatrixWorld(true);
    if (hud) { const hd = ((-yaw * 180 / Math.PI) % 360 + 360) % 360;
      hud.textContent = `FLY  x ${pos.x.toFixed(1)}  feet ${pos.y.toFixed(2)}  z ${pos.z.toFixed(1)}  heading ${hd.toFixed(0)}°  ${SPEEDS[sp] * fast} m/s\n` +
        (lim === null ? '(no reach data on this map: stops at walls only)   ' : '') + (document.pointerLockElement ? '' : 'click to look with the mouse   ') + 'WASD fly · Space/E up · C/Q down · Shift ×3 · wheel speed · ` back to the player'; }
  }

  function show() {
    if (!hud) { hud = document.createElement('div');
      hud.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483647;font:12px/1.5 ui-monospace,Menlo,monospace;color:#fff;background:rgba(0,0,0,.55);padding:6px 10px;border-radius:4px;white-space:pre;pointer-events:none';
      document.body.appendChild(hud); }
    hud.style.display = 'block';
  }

  // capture on window runs before the game's own listeners there; while flying the game sees none of it
  const block = e => { e.stopImmediatePropagation(); e.preventDefault(); };
  addEventListener('keydown', e => {
    if (e.code === 'Backquote' && !e.repeat) { block(e); on ? stop() : start(); return; }
    if (!on || e.code === 'Escape') return;
    keys.add(e.code); block(e);
  }, true);
  addEventListener('keyup', e => { if (on) keys.delete(e.code); }, true);   // keyups go on to the game, so nothing stays held there
  addEventListener('mousemove', e => {
    if (!on) return; block(e); if (!document.pointerLockElement) return;
    yaw -= (e.movementX || 0) * SENS; pitch = Math.max(-1.55, Math.min(1.55, pitch - (e.movementY || 0) * SENS));
  }, true);
  for (const t of ['mousedown', 'click', 'contextmenu', 'pointerdown', 'dblclick']) addEventListener(t, e => {
    if (!on) return; block(e);
    if (t === 'mousedown' && !document.pointerLockElement) document.body.requestPointerLock();
  }, true);
  addEventListener('wheel', e => { if (!on) return; block(e); sp = Math.max(0, Math.min(SPEEDS.length - 1, sp + (e.deltaY < 0 ? 1 : -1))); }, { capture: true, passive: false });
  addEventListener('blur', () => keys.clear());
  window.__SALTLINE_FLY = { start, stop, get on() { return on; }, get pos() { return pos; }, allowed: p => allowed(p), get limit() { return lim; } };
})();
