/* Watching a private room's match (22 Dec 2026): the camera, the keys and what is on the screen. net.js loads this only on
   a page opened to watch (/r/CODE?watch=1; maps.js keeps that in the address over a change of map). The page has a
   watcher's seat in the room (src/worker.js), which hears what the players hear and cannot be heard, and the game shows
   the match without being in it (scripts/watch-hooks.mjs: __SALTLINE_MATCH.watching).

   Two ways to look, both on the game's own controls (its keys, mouse, touch buttons and pad, as set in Settings):
     free flight       move goes where you look, jump up, crouch down, sprint faster
     behind a player   fire (or a click) takes the player under the dot, else the next one; lean left and right go back and
                       on through them; the mouse turns round them; moving flies off from there
   The camera stops at whatever stops a shot, so it never looks out from inside a wall, and it stays over the map:

   The boundary is worked out from the map itself, the same way on every map, so a new map has one without a line drawn:
   the squares a player can walk on (physics.nav), with gaps up to 14 m between them closed, so houses, crates and
   containers are inside, and every hole filled. Up is limited by the size of the map (CEIL). */
(() => {
  'use strict';
  const EYE = 1.6, PAD = 0.3, SPEED = 9, FAST = 2.6, EASE = 9, PITCH = 1.5;   // metres, metres a second
  const CLOSE = 7, EDGE = 1.2, CEIL = r => Math.min(30, Math.max(14, r * 0.6));
  const BACK = 3.6, OVER = 1.65, AIM = 0.16;                                    // behind a player: how far, over their feet; how near the dot (radians) picks one
  const M = () => window.__SALTLINE_MATCH, KB = id => (window.__SALTLINE_KB && window.__SALTLINE_KB.name(id)) || '';
  let G = null, T = null, P = null, lim = null, target = null, boom = BACK, yaw = 0, pitch = 0, note = '', noteT = 0;
  let pos, vel, want, dir, from, hold;
  let clicked = false;
  const was = { fire: true, prev: true, next: true };

  /* ---- the boundary: how far inside it a spot is, in metres (0 at it and outside) */
  function outline() {
    const nav = G.physics.nav, b = G.physics.bounds, m = CLOSE + 3, x0 = Math.floor(b.min.x) - m, z0 = Math.floor(b.min.z) - m;
    const W = Math.ceil(b.max.x) + m - x0, H = Math.ceil(b.max.z) + m - z0, n = W * H;
    const away = is => {                    // each square's distance to the nearest one that is (two sweeps, straight and diagonal steps)
      const d = new Float32Array(n), D = Math.SQRT2; for (let k = 0; k < n; k++) d[k] = is(k) ? 0 : 1e6;
      const at = (i, j) => (i < 0 || j < 0 || i >= W || j >= H ? 1e6 : d[j * W + i]);
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) d[j * W + i] = Math.min(d[j * W + i], at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + D, at(i + 1, j - 1) + D);
      for (let j = H - 1; j >= 0; j--) for (let i = W - 1; i >= 0; i--) d[j * W + i] = Math.min(d[j * W + i], at(i + 1, j) + 1, at(i, j + 1) + 1, at(i + 1, j + 1) + D, at(i - 1, j + 1) + D);
      return d;
    };
    const walk = new Uint8Array(n); for (let k = 0; k < n; k++) walk[k] = nav.isWalkable(x0 + (k % W) + .5, z0 + Math.floor(k / W) + .5) ? 1 : 0;
    const near = away(k => walk[k]), far = away(k => near[k] > CLOSE), closed = away(k => far[k] > CLOSE);
    const out = new Uint8Array(n), todo = [0]; out[0] = 1;   // from a corner, everything outside it; what that never reaches is inside
    while (todo.length) { const k = todo.pop(), i = k % W; for (const q of [i ? k - 1 : -1, i < W - 1 ? k + 1 : -1, k - W, k + W]) if (q >= 0 && q < n && !out[q] && closed[q] > 1) { out[q] = 1; todo.push(q); } }
    const depth = away(k => out[k]);
    let cx = 0, cz = 0, c = 0, r = 0; for (let k = 0; k < n; k++) if (walk[k]) { cx += k % W; cz += Math.floor(k / W); c++; } cx = x0 + cx / (c || 1); cz = z0 + cz / (c || 1);
    for (let k = 0; k < n; k++) if (walk[k]) r = Math.max(r, Math.hypot(x0 + (k % W) - cx, z0 + Math.floor(k / W) - cz));
    const S = (G.level.enemySpawns || []).map(s => s.pos && s.pos.y).filter(Number.isFinite), y = S.length ? S.reduce((a, v) => a + v, 0) / S.length : 0;
    return { x0, z0, W, H, depth, x: cx, z: cz, y, r, top: y + CEIL(r) };
  }
  function inside(x, z) {
    const u = x - lim.x0 - .5, v = z - lim.z0 - .5, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
    const at = (p, q) => (p < 0 || q < 0 || p >= lim.W || q >= lim.H ? 0 : lim.depth[q * lim.W + p]);
    return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
  }
  // a spot past the boundary, brought back the shortest way (so the camera slides along it); false when it is too far out
  function bringIn(p) {
    p.y = Math.min(p.y, lim.top);
    for (let k = 0; k < 6; k++) {
      const d = inside(p.x, p.z); if (d >= EDGE - .01) return true;
      const gx = inside(p.x + .6, p.z) - inside(p.x - .6, p.z), gz = inside(p.x, p.z + .6) - inside(p.x, p.z - .6), g = Math.hypot(gx, gz);
      if (g < 1e-4) return false;
      p.x += gx / g * (EDGE - d); p.z += gz / g * (EDGE - d);
    }
    return true;
  }

  /* ---- walls: the way a shot goes, with room to spare. It slides along what it meets */
  const cast = (o, d, max) => { try { return G.physics.raycast(o, d, max); } catch { return null; } };
  const AXES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  function go(to) {
    want.copy(to).sub(pos);
    for (let k = 0; k < 3; k++) {
      const len = want.length(); if (len < 1e-5) break;
      dir.copy(want).multiplyScalar(1 / len);
      const h = cast(pos, dir, len + PAD); if (!h) { pos.add(want); break; }
      const free = Math.max(0, Math.min(len, h.dist - PAD)); pos.addScaledVector(dir, free); want.addScaledVector(dir, -free);
      const n = h.normal; if (!n) break; const into = want.dot(n); if (into < 0) want.addScaledVector(n, -into); const vin = vel.dot(n); if (vin < 0) vel.addScaledVector(n, -vin);
    }
    for (const a of AXES) {                  // beside a wall it ran along: off it, as far as what is opposite leaves (half way, in a gap too narrow for both)
      const h = cast(pos, dir.set(a[0], a[1], a[2]), PAD); if (!h || h.dist >= PAD) continue;
      const by = PAD - h.dist, o = cast(pos, dir.negate(), by + PAD); pos.addScaledVector(dir, o ? Math.max(0, Math.min(by, (o.dist - h.dist) / 2)) : by);
    }
  }

  /* ---- the players */
  const players = () => { try { return [...M().players()]; } catch { return []; } };
  const seen = R => !!(R && R.visible && R.alive && R.pos);
  function follow(R) { if (!R) { say('Nobody to follow yet'); return false; } if (R !== target) { target = R; boom = 0; hold.set(1e9, 0, 0); if (seen(R) && Number.isFinite(R.yaw)) { yaw = R.yaw; pitch = -.2; } } return true; }
  function fly() { target = null; vel.set(0, 0, 0); }
  function step(n) { const all = players(); if (!all.length) return follow(null); const i = all.indexOf(target); return follow(all[(i < 0 ? (n > 0 ? 0 : all.length - 1) : i + n + all.length) % all.length]); }
  function pick() {                          // the player nearest the dot, else the next one
    G.camera.getWorldDirection(dir); let best = null, ba = AIM;
    if (!target) for (const R of players()) if (seen(R)) { from.set(R.pos.x, R.pos.y + 1.1, R.pos.z).sub(pos); const a = from.angleTo(dir); if (a < ba) { ba = a; best = R; } }
    return best ? follow(best) : step(1);
  }

  /* ---- every frame, in place of the player's own update */
  function frame(dt) {
    dt = Math.min(.1, dt || 0);
    const I = G.input, touch = !!I.touch, up = (I.down('jump') ? 1 : 0) - (I.down('crouch') || (touch && I.down('reload')) ? 1 : 0), moving = Math.hypot(I.move.x, I.move.y) > .1 || up !== 0;
    yaw -= I.look.dx; pitch = Math.max(-PITCH, Math.min(PITCH, pitch - I.look.dy));
    // one press, one player. The first click on a page takes the mouse and picks nobody; a browser that gives no page the mouse picks from the second on
    const now = { fire: !!I.fire, prev: !!I.down('leanL'), next: !!I.down('interact') };
    if (now.fire && !was.fire) { if (I.locked || touch || I.device === 'pad' || clicked) pick(); clicked = true; } else if (now.prev && !was.prev) step(-1); else if (now.next && !was.next) step(1); else if (target && moving) fly();
    Object.assign(was, now);
    if (target && !players().includes(target)) { say(target.name + ' has left'); fly(); }

    const sp = Math.sin(yaw), cp = Math.cos(yaw), c = Math.cos(pitch), s = Math.sin(pitch);
    if (target) {
      if (seen(target)) {
        from.set(target.pos.x, target.pos.y + OVER, target.pos.z);
        if (hold.distanceToSquared(from) > 9) hold.copy(from); else { hold.x = from.x; hold.z = from.z; hold.y += (from.y - hold.y) * (1 - Math.exp(-14 * dt)); }   // (a stair is climbed smoothly; a new spawn is a cut)
      } else if (hold.x > 1e8) { hold.set(lim.x, lim.y + 6, lim.z); }
      dir.set(sp * c, -s, cp * c);           // from the player, back along the view
      const h = cast(hold, dir, BACK + PAD); let room = h ? Math.max(.25, h.dist - PAD) : BACK;
      while (room > .3 && inside(hold.x + dir.x * room, hold.z + dir.z * room) < EDGE * .5) room -= .2;
      boom = Math.min(room, boom + (room - boom) * (1 - Math.exp(-8 * dt)) + .01);
      pos.copy(hold).addScaledVector(dir, boom); pos.y = Math.min(pos.y, lim.top); vel.set(0, 0, 0);
    } else {
      const v = SPEED * (I.sprint ? FAST : 1), x = I.move.x, z = I.move.y;
      want.set((-sp * c * z + cp * x) * v, (s * z + up) * v, (-cp * c * z - sp * x) * v);
      vel.lerp(want, 1 - Math.exp(-EASE * dt));
      from.copy(pos).addScaledVector(vel, dt); if (bringIn(from)) go(from); else vel.set(0, 0, 0);
    }
    const cam = G.camera; cam.position.copy(pos); cam.rotation.order = 'YXZ'; cam.rotation.set(pitch, yaw, 0); cam.updateMatrixWorld(true);
    if (!(G.params && G.params.fov) && P.baseFov && Math.abs(cam.fov - P.baseFov) > .01) { cam.fov = P.baseFov; cam.updateProjectionMatrix(); }
    // the rest of the game (sound, minimap, level of detail) goes by where the player is: this page's is the camera, and nobody else is told
    P.pos.set(pos.x, pos.y - EYE, pos.z); P.eye.copy(pos); P.vel.set(0, 0, 0); P.yaw = yaw; P.pitch = pitch; if (P.forward) cam.getWorldDirection(P.forward);
    P.onGround = false; P.enabled = false; P.invulnerable = true; P.health = P.maxHealth; P.ads = 0; P.sprinting = P.crouching = false; P.speed = 0;
    paint();
  }

  /* ---- on the screen: who is on view, and the keys. The rest is the match's own (scripts/watch-hooks.mjs) */
  const css = document.createElement('style');
  css.textContent = `
    /* what belongs to a player (gun, health, grenades, mic, crosshair) goes; what belongs to the match stays */
    .hud.mp-watch > :not(.h-obj):not(.h-compass):not(.h-msg):not(.h-warn) { display: none !important; }
    .mp-ui.watch > :not(.mp-tags):not(.mp-kills):not(.mp-board):not(.mp-scorebtn):not(.mp-nades):not(.mp-map):not(.ks-slot) { display: none !important; }
    .mp-ui.watch > .mp-map { opacity: 1; }
    .mp-ui.watch { display: block; }        /* (.touch, which it carries on a touch screen, hides it; for players web/bag.js puts that right) */
    .is-touch.watching :is(.t-ads, .t-swap, .t-interact) { display: none !important; }
    .wt { position: fixed; left: 16px; right: 16px; bottom: calc(20px + var(--sab, 0px)); z-index: 4; display: grid; justify-items: center; gap: 8px; pointer-events: none;
      font-family: var(--f-label, sans-serif); color: var(--bone, #e8e4da); opacity: 0; transition: opacity .25s; }
    .wt.on { opacity: 1; }
    .wt-who { display: flex; align-items: center; gap: 10px; min-height: 34px; padding: 0 14px; background: var(--plate, rgba(11,13,15,.6)); border-bottom: 2px solid var(--c, var(--bone, #e8e4da)); }
    .wt-who b { font: 600 16px/1 var(--f-label, sans-serif); letter-spacing: .08em; text-transform: uppercase; max-width: 46vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wt-who i { width: 72px; height: 4px; background: rgba(232, 228, 218, .22); } .wt-who i u { display: block; height: 100%; background: var(--bone, #e8e4da); }
    .wt-who em { min-width: 26px; font: 500 13px/1 var(--f-mono, monospace); font-style: normal; font-variant-numeric: tabular-nums; }
    .wt-who [hidden] { display: none; }
    .wt-keys { display: flex; flex-wrap: wrap; justify-content: center; gap: 5px 14px; margin: 0; font: 600 12px/1.2 var(--f-label, sans-serif); letter-spacing: .06em; text-shadow: var(--shadow, 0 1px 2px rgba(0,0,0,.8)); }
    .wt-keys span { white-space: nowrap; }
    .wt-dot { position: fixed; left: 50%; top: 50%; z-index: 4; width: 4px; height: 4px; margin: -2px 0 0 -2px; border-radius: 50%; background: var(--bone, #e8e4da); box-shadow: 0 0 2px rgba(0, 0, 0, .8); pointer-events: none; opacity: 0; transition: opacity .25s; }
    .wt-dot.on { opacity: .9; }
    .is-touch .wt-keys { display: none; }
    @media (prefers-reduced-motion: reduce) { .wt, .wt-dot { transition: none; } }`;
  const bar = document.createElement('div'); bar.className = 'wt';
  bar.innerHTML = '<div class="wt-who"><b role="status"></b><i hidden><u></u></i><em hidden></em></div><p class="wt-keys"></p>';
  const dot = document.createElement('div'); dot.className = 'wt-dot';
  const [nameEl, hpEl, hpBar, hpNum, keysEl] = ['b', 'i', 'u', 'em', '.wt-keys'].map(q => bar.querySelector(q));
  const put = (el, v) => { if (el.textContent !== v) el.textContent = v; };
  function say(t) { note = t; noteT = performance.now() + 2200; }
  let keySig = '';
  function keys() {
    const k = (...ids) => ids.map(KB).filter(Boolean), list = [[['Click'], target ? 'next player' : 'follow a player'], [k('leanL', 'leanR'), 'previous, next'], [k('forward', 'left', 'back', 'right'), target ? 'fly from here' : 'fly'], ...(target ? [] : [[k('jump'), 'up'], [k('crouch'), 'down'], [k('sprint'), 'faster']]), [k('scores'), 'scores'], [k('pause'), 'pause, leave']];
    const sig = JSON.stringify(list); if (sig === keySig) return; keySig = sig; keysEl.textContent = '';
    for (const [caps, what] of list) { if (!caps.length) continue; const s = document.createElement('span'); for (const c of caps) { const q = document.createElement('kbd'); q.textContent = c; s.append(q); } s.append(' ' + what); keysEl.append(s); }
  }
  function paint() {
    const R = target, up = !!R && seen(R), hp = up ? Math.max(0, Math.min(100, Math.round(+R.hp || 0))) : 0;
    put(nameEl, performance.now() < noteT ? note : R ? R.name + (up ? '' : ' is down') : 'Free flight');
    if (hpEl.hidden === up) hpEl.hidden = hpNum.hidden = !up;
    if (up) { put(hpNum, String(hp)); const w = hp + '%'; if (hpBar.style.width !== w) hpBar.style.width = w; }
    const c = (R && R.css) || ''; if (bar.dataset.c !== c) { bar.dataset.c = c; c ? bar.style.setProperty('--c', c) : bar.style.removeProperty('--c'); }
    dot.classList.toggle('on', !R); keys();
  }
  setInterval(() => {                        // not under the pause screen, nor on the menus
    const on = !!(G && M() && M().watching && G.game.state === 'playing'); bar.classList.toggle('on', on); if (!on) dot.classList.remove('on');
    if (on && G.input.touch) for (const [q, t] of [['fire', 'NEXT'], ['jump', 'UP'], ['reload', 'DOWN']]) { const b = document.querySelector('.t-btn.t-' + q); if (b && b.textContent !== t) { b.firstElementChild.textContent = t; b.setAttribute('aria-label', { fire: 'Follow the next player', jump: 'Up', reload: 'Down' }[q]); } }
  }, 200);

  /* ---- in: called by net.js once the room and the game are there. True once the match is on the screen */
  function start(mode) {
    const g = window.__G; if (!g || !g.player || !g.weapon || !g.physics || !g.physics.nav || !M() || !M().watch) return false;
    if (!G) {
      G = g; T = G.THREE; P = G.player; [pos, vel, want, dir, from, hold] = Array.from({ length: 6 }, () => new T.Vector3());
      const player = P.update, gun = G.weapon.update;
      P.update = function (dt) { return M().watching ? frame(dt) : player.apply(this, arguments); };
      G.weapon.update = function () { if (!M().watching) return gun.apply(this, arguments); };
      document.head.append(css); document.body.append(bar, dot); document.documentElement.classList.add('watching');
    }
    if (!M().watch(mode)) return false;
    if (!lim) lim = outline();
    // first, over the edge of the map and looking down across it
    const a = .7, d = lim.r * .62; hold.set(1e9, 0, 0); target = null; vel.set(0, 0, 0);
    pos.set(lim.x + Math.cos(a) * d, lim.y + (lim.top - lim.y) * .7, lim.z + Math.sin(a) * d); bringIn(pos);
    yaw = Math.atan2(pos.x - lim.x, pos.z - lim.z); pitch = -Math.atan2(pos.y - lim.y - 1, Math.hypot(pos.x - lim.x, pos.z - lim.z));
    return true;
  }
  window.__SALTLINE_WATCH = {
    start, follow: step, free: fly,
    // for the checks: where the camera is and what holds it
    state: () => ({ x: pos.x, y: pos.y, z: pos.z, yaw, pitch, inside: inside(pos.x, pos.z), top: lim.top, floor: lim.y, r: lim.r, cx: lim.x, cz: lim.z, target: target && target.name }),
    look(y, p) { yaw = y; pitch = p; }, place(x, y, z) { fly(); pos.set(x, y, z); }, depth: inside,
  };
})();
