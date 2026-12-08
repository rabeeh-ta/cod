// Hit check: shooting and hit registration between two real game tabs (headless Chrome), as two players in one private
// Deathmatch room. Tab A shoots, tab B is shot. Everything is measured, never assumed: what A's game registers (the hit,
// head or body), what A sends, what B receives and B's health, against the numbers the game itself defines.
// Needs `npm run dev` running and Google Chrome.
//
//   node scripts/hit-check.mjs [http://localhost:8787]        (CHROME=/path/to/chrome to use another browser)
//   ONLY=geom,fire,damage,...   the parts to run (default: all). See PARTS below
//   MAPS=terminal,colosseum,... the maps for the per-map parts (default: all five)
//   N=20                        tries per cell where a part repeats something
//   JSON=out.json               also write every measured row there
//
// The aim is computed from the hit volumes as A's game holds them (the other player's capsule and head sphere, built the
// way G.enemies.raycast builds them), re-taken at the start of every game frame (inside G.player.update), so a shot is
// aimed at where the target is in the very frame it is fired. Shots are fired with real key presses (Enter is the game's
// own second fire key) unless a part says it fires a direct ray: those call G.combat.playerShot, the function every
// rifle shot goes through, with the gun's own damage and range, but without the random spread. Test-only instrumentation
// is added to the pages at run time (event listeners, a wrapper round G.player.damage and G.player.update); the game's
// files are not changed.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = process.argv[2] || 'http://localhost:8787';
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PARTS = ['probe', 'geom', 'states', 'damage', 'guns', 'net', 'lag', 'frag', 'cpu', 'fire', 'break', 'barrel'];
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null, part = p => (ONLY ? ONLY.has(p) : p !== 'probe');
const MAPS = (process.env.MAPS || 'terminal,colosseum,alpine,maram,area51').split(',');
const N = +process.env.N || 20;
const STANCE_D = (process.env.STANCE_D || '10,25').split(',').map(Number);   // the distances at which geom also tries B crouched and peeking
const CYCLE = 310000, ROUND = 300000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0, passed = 0;
const rows = [];
const ok = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (cond) passed++; else failed++; return !!cond; };
const info = msg => console.log('     ' + msg);
const row = r => { rows.push(r); return r; };
const pct = (a, b) => (b ? `${a}/${b} (${(100 * a / b).toFixed(1)}%)` : '0/0');
const stats = xs => { if (!xs.length) return { n: 0 }; const s = [...xs].sort((a, b) => a - b), m = xs.reduce((a, b) => a + b, 0) / xs.length; return { n: xs.length, min: s[0], med: s[Math.floor(s.length / 2)], mean: m, max: s[s.length - 1], sd: Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length) }; };
const fmt = (st, d = 3) => (st.n ? `n ${st.n}, min ${st.min.toFixed(d)}, median ${st.med.toFixed(d)}, mean ${st.mean.toFixed(d)}, max ${st.max.toFixed(d)}, sd ${st.sd.toFixed(d)}` : 'n 0');

/* ---------------------------------------------------------------- one browser, two windows (both visible, so both draw every frame) */
const profile = mkdtempSync(join(tmpdir(), 'saltline-hit-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=640,360', '--no-first-run', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: 'ignore' });
let finished = false;
const done = () => {
  if (finished) return; finished = true;
  try { chrome.kill('SIGKILL'); } catch { /* gone */ }
  try { if (ghostWs) ghostWs.close(); } catch { /* gone */ }
  if (process.env.JSON) try { writeFileSync(process.env.JSON, JSON.stringify(rows, null, 1)); } catch (e) { console.error(e); }
  setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch { /* fine */ } console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); }, 600);
};
process.on('uncaughtException', e => { console.error(e); failed++; done(); });
process.on('unhandledRejection', e => { console.error(e); failed++; done(); });
process.on('SIGINT', () => { failed++; done(); });

let port = null;
for (let i = 0; i < 120 && !port; i++) { try { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { /* not up yet */ } await sleep(250); }
if (!port) throw new Error('Chrome did not start');
const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const bws = new WebSocket(version.webSocketDebuggerUrl); await new Promise(r => { bws.onopen = r; });
let bid = 0; const bwait = new Map();
bws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && bwait.has(m.id)) { bwait.get(m.id)(m); bwait.delete(m.id); } };
const bsend = (method, params = {}) => new Promise(r => { const i = ++bid; bwait.set(i, r); bws.send(JSON.stringify({ id: i, method, params })); });

// the page side's lag: every WebSocket frame this page sends or receives is held back by window.__LAG ms (0: untouched)
const LAG_SHIM = `(() => { if (window.__lagShim) return; window.__lagShim = 1; window.__LAG = 0;
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (d) { const l = window.__LAG | 0; if (!l) return send.call(this, d); const ws = this; setTimeout(() => { try { send.call(ws, d); } catch { /* closed */ } }, l); };
  const desc = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage');
  Object.defineProperty(WebSocket.prototype, 'onmessage', { configurable: true, get() { return desc.get.call(this); }, set(fn) {
    desc.set.call(this, typeof fn === 'function' ? function (ev) { const l = window.__LAG | 0; if (!l) return fn.call(this, ev); setTimeout(() => fn.call(this, ev), l); } : fn); } });
  try { localStorage.getItem('saltline.settings.v1') || localStorage.setItem('saltline.settings.v1', JSON.stringify({ quality: 'low' })); } catch { /* fine */ }
})();`;

async function attach(targetId, name) {
  let t = null;
  for (let i = 0; i < 40 && !t; i++) { const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); t = list.find(x => x.id === targetId); if (!t) await sleep(250); }
  const cdp = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => { cdp.onopen = r; });
  let cid = 0; const waiting = new Map(), errors = [], logs = [];
  cdp.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled') { const txt = m.params.args.map(x => x.value !== undefined ? String(x.value) : x.description || '').join(' '); logs.push(txt); if (logs.length > 4000) logs.shift(); if (m.params.type === 'error') errors.push(txt); }
  };
  const send = (method, params = {}) => new Promise(r => { const i = ++cid; waiting.set(i, r); cdp.send(JSON.stringify({ id: i, method, params })); });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: LAG_SHIM });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const T = {
    name, send, errors, logs,
    async eval(expr, ms = 30000) {
      const r = await Promise.race([send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }), sleep(ms).then(() => null)]);
      if (r && r.result && r.result.exceptionDetails) { const d = r.result.exceptionDetails; console.log(`     (${name} threw: ` + String(d.exception ? d.exception.description : d.text).split('\n').slice(0, 3).join(' / ') + ')'); return undefined; }
      return r && r.result && r.result.result ? r.result.result.value : undefined;
    },
    async until(expr, ms = 30000) { for (let k = 0; k < ms; k += 200) { if (await T.eval(expr)) return true; await sleep(200); } return false; },
    async open(url) { await send('Page.navigate', { url }); await sleep(1500); return T.until('!!window.__ready', 120000); },
    keyDown(code) { const key = code === 'Enter' ? 'Enter' : code.startsWith('Key') ? code.slice(3).toLowerCase() : code.startsWith('Digit') ? code.slice(5) : code === 'Space' ? ' ' : code; return send('Input.dispatchKeyEvent', { type: 'keyDown', code, key, ...(code === 'Enter' ? { windowsVirtualKeyCode: 13 } : {}) }); },
    keyUp(code) { const key = code === 'Enter' ? 'Enter' : code.startsWith('Key') ? code.slice(3).toLowerCase() : code.startsWith('Digit') ? code.slice(5) : code === 'Space' ? ' ' : code; return send('Input.dispatchKeyEvent', { type: 'keyUp', code, key, ...(code === 'Enter' ? { windowsVirtualKeyCode: 13 } : {}) }); },
    async key(code, holdMs = 60) { await T.keyDown(code); await sleep(holdMs); await T.keyUp(code); },
    mouse(type, button = 'left', x = 320, y = 180) { return send('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1 }); },
  };
  return T;
}

// tab A is the first window; tab B a second window of the same browser
const first = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
const second = await bsend('Target.createTarget', { url: 'about:blank', newWindow: true });
const A = await attach(first.id, 'A'), B = await attach(second.result.targetId, 'B');

/* ---------------------------------------------------------------- the page side: measuring, aiming, the hit volumes */
const HELPER = `(() => {
  if (window.__HC) return 'had';
  const G = window.__G, T = G.THREE, P = G.player, M = window.__SALTLINE_MATCH;
  const H = window.__HC = { hits: [], pend: [], shots: [], dmg: [], expl: [], god: false, frames: 0, ft: [], track: null, firing: false };
  const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
  H.R = () => { for (const R of M.players()) return R; return null; };
  // the other player's hit volumes, exactly as G.enemies.raycast (the multiplayer layer) builds them
  H.box = (R = H.R()) => {
    if (!R) return null;
    const drop = R.crouchT * .45, x = R.pos.x + (R.lsx || 0), y = R.pos.y, z = R.pos.z + (R.lsz || 0);
    let hx = x + Math.cos(R.yaw) * R.lean * .7, hy = y + 1.63 - drop, hz = z - Math.sin(R.yaw) * R.lean * .7, bone = false;
    try { const hb = R.av && R.av.J && R.av.J.head; if (hb) { const v = V(); hb.bone.getWorldPosition(v); hx = v.x; hy = v.y + .09; hz = v.z; bone = true; if (hb.rwi) { const o = V(0, .09, 0).applyQuaternion(hb.bone.getWorldQuaternion(new T.Quaternion()).multiply(hb.rwi)); hx = v.x + o.x; hy = v.y + o.y; hz = v.z + o.z; } } } catch { /* the estimate */ }
    const g = R.av && R.av.group ? R.av.group.position : null;
    return { x, y, z, y0: y + .3, y1: y + 1.17 - drop, r: .3, hx, hy, hz, hr: .18, bone, alive: R.alive, hittable: R.hittable, prot: !!R.prot, crouchT: R.crouchT, lean: R.lean, lo: R.lo || 0, yaw: R.yaw,
      drawn: g ? [g.x, g.y, g.z] : null, tpos: [R.tx, R.ty, R.tz], hp: R.hp, k: R.k, d: R.d, peer: R.peer };
  };
  // copies of the game's own ray tests (rayCapsuleY, raySphere) for predicting a shot
  function rayCapsuleY(o, d, cx, cz, y0, y1, r, maxT) {
    const ox = o.x - cx, oz = o.z - cz; let t = -1; const a = d.x * d.x + d.z * d.z;
    if (a > 1e-8) { const b = ox * d.x + oz * d.z, c = ox * ox + oz * oz - r * r, disc = b * b - a * c; if (disc >= 0) { const tt = (-b - Math.sqrt(disc)) / a; if (tt >= 0) { const y = o.y + d.y * tt; if (y >= y0 && y <= y1) t = tt; } } }
    for (let i = 0; i < 2; i++) { const oy = o.y - (i ? y1 : y0), b = ox * d.x + oy * d.y + oz * d.z, c = ox * ox + oy * oy + oz * oz - r * r, disc = b * b - c; if (disc >= 0) { const tt = -b - Math.sqrt(disc); if (tt >= 0 && (t < 0 || tt < t)) t = tt; } }
    return t >= 0 && t <= maxT ? t : -1;
  }
  function raySphere(o, d, cx, cy, cz, r, maxT) { const ox = o.x - cx, oy = o.y - cy, oz = o.z - cz, b = ox * d.x + oy * d.y + oz * d.z, c = ox * ox + oy * oy + oz * oz - r * r, disc = b * b - c; if (disc < 0) return -1; const t = -b - Math.sqrt(disc); return t >= 0 && t <= maxT ? t : -1; }
  H.predict = (o, d, range = 300) => {
    const b = H.box(); let wall = null; try { wall = G.physics.raycast(o, d, range); } catch { wall = null; }
    if (!b) return { part: null, wall: wall ? wall.dist : -1 };
    const lim = wall ? wall.dist : range, tb = rayCapsuleY(o, d, b.x, b.z, b.y0, b.y1, b.r, lim), th = raySphere(o, d, b.hx, b.hy, b.hz, b.hr, lim);
    const part = !b.hittable ? null : th >= 0 && (tb < 0 || th <= tb + .2) ? 'weak' : tb >= 0 ? 'body' : null;
    // how far the ray passes from the middle of each volume (negative: inside it)
    const pc = (cx, cy, cz) => { const w = V(cx - o.x, cy - o.y, cz - o.z), t = Math.max(0, w.dot(d)); return w.addScaledVector(d, -t).length(); };
    const ya = Math.max(b.y0, Math.min(b.y1, o.y + d.y * Math.max(0, (V(b.x - o.x, 0, b.z - o.z).dot(V(d.x, 0, d.z)) / Math.max(1e-9, d.x * d.x + d.z * d.z)))));
    return { part, wall: wall ? wall.dist : -1, tb, th, headMiss: pc(b.hx, b.hy, b.hz) - b.hr, bodyMiss: pc(b.x, ya, b.z) - b.r, hittable: b.hittable };
  };
  // where the ray meets the soldier as he is drawn (his skinned meshes), for comparing the drawn body with the hit volumes
  const rc = new T.Raycaster();
  H.drawnHit = (o, d, far = 400) => {
    const R = H.R(); if (!R || !R.av || !R.av.group.visible) return null;
    rc.set(o, d); rc.far = far; rc.layers.enableAll();
    // skinned meshes are tested against their posed bounds (a stale bind-pose bound would turn the ray away early)
    let hits = []; try { R.av.group.updateMatrixWorld(true); R.av.group.traverse(m => { if (m.isSkinnedMesh) { try { m.skeleton.update(); m.computeBoundingSphere(); m.computeBoundingBox(); } catch { /* fine */ } } }); hits = rc.intersectObject(R.av.group, true); } catch (e) { return { err: String(e) }; }
    const seen = x => { for (let o = x; o; o = o.parent) if (o.visible === false) return false; return true; };
    const h = hits.find(x => x.object && (x.object.isMesh || x.object.isSkinnedMesh) && !x.object.isSprite && seen(x.object) && !(x.object.material && (x.object.material.transparent && x.object.material.opacity < .5 || x.object.material.side === T.BackSide)));
    if (!h) return { dist: -1 };
    // which bone carries the face that was met: the head, or the rest of him
    let head = false;
    try { const m = h.object, hb = R.av.J && R.av.J.head; if (m.isSkinnedMesh && hb && h.face) { const bi = m.skeleton.bones.indexOf(hb.bone), si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight; let w = 0; for (const vi of [h.face.a, h.face.b, h.face.c]) for (let k = 0; k < 4; k++) if (si.getComponent(vi, k) === bi) w += sw.getComponent(vi, k); head = w >= 1.5; } else { for (let o = m; o; o = o.parent) if (hb && o === hb.bone) head = true; } } catch { /* fine */ }
    return { dist: h.distance, y: h.point.y - R.pos.y, name: h.object.name || h.object.type, head };
  };
  // the drawn head: every vertex the head bone moves (weight over a half), posed and in the world, against the head sphere
  H.headMesh = () => {
    const R = H.R(); if (!R || !R.av) return null; const hb = R.av.J && R.av.J.head; if (!hb) return null;
    const b = H.box(), v = V(), mn = V(1e9, 1e9, 1e9), mx = V(-1e9, -1e9, -1e9), sum = V(); let n = 0, out = 0, far = 0;
    R.av.group.updateMatrixWorld(true);
    R.av.group.traverse(m => {
      if (!m.isSkinnedMesh) return; const bi = m.skeleton.bones.indexOf(hb.bone); if (bi < 0) return; m.skeleton.update();
      const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight;
      for (let i = 0; i < si.count; i++) {
        let w = 0; for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === bi) w += sw.getComponent(i, k);
        if (w < .5) continue;
        m.getVertexPosition(i, v); m.localToWorld(v); n++; sum.add(v); mn.min(v); mx.max(v);
        const d = Math.hypot(v.x - b.hx, v.y - b.hy, v.z - b.hz); if (d > b.hr) out++; if (d > far) far = d;
      }
    });
    if (!n) return { n: 0 };
    sum.multiplyScalar(1 / n); const r3 = x => +x.toFixed(3);
    // the cause, tested: the same 9 cm, but along the head bone's own turn since the player last stood upright (not straight up in the world)
    const qb = new T.Quaternion(); hb.bone.getWorldQuaternion(qb); if (R.lean === 0 && R.crouchT < .01) H.q0 = qb.clone();
    let tilted = null; if (H.q0) { const hv = V(); hb.bone.getWorldPosition(hv); const off = V(0, .09, 0).applyQuaternion(qb.clone().multiply(H.q0.clone().invert())); hv.add(off); tilted = r3(Math.hypot(sum.x - hv.x, sum.y - hv.y, sum.z - hv.z)); }
    return { n, tiltedSphereOff: tilted, centre: [r3(sum.x), r3(sum.y), r3(sum.z)], sphere: [r3(b.hx), r3(b.hy), r3(b.hz)], off: r3(Math.hypot(sum.x - b.hx, sum.y - b.hy, sum.z - b.hz)), offUp: r3(sum.y - b.hy), size: [r3(mx.x - mn.x), r3(mx.y - mn.y), r3(mx.z - mn.z)], outside: out, farthest: r3(far) };
  };
  // a fine grid of rays (2.5 cm) over the head as A sees it: the head sphere against the drawn head, ray by ray
  H.headScan = () => {
    const b = H.box(); if (!b) return null; const e = P.eye, fx = b.hx - e.x, fz = b.hz - e.z, fl = Math.hypot(fx, fz), sx = -fz / fl, sz = fx / fl;
    const c = { rays: 0, both: 0, sphereOnly: 0, drawnOnly: 0, drawnOnlyBody: 0, sphereOnDrawnBody: 0, at: { sphereOnly: [], drawnOnly: [] } };
    for (let u = -.3; u <= .3001; u += .025) for (let w = -.3; w <= .3001; w += .025) {
      const p = V(b.hx + sx * u, b.hy + w, b.hz + sz * u), d = p.sub(e).normalize(), pr = H.predict(e.clone(), d, 300), m = H.drawnHit(e.clone(), d, 300) || {};
      const sph = pr.part === 'weak', dh = m.dist > 0 && m.head, db = m.dist > 0 && !m.head; c.rays++;
      if (sph && dh) c.both++; else if (sph) { c.sphereOnly++; if (db) c.sphereOnDrawnBody++; else c.at.sphereOnly.push([+u.toFixed(3), +w.toFixed(3)]); } else if (dh) { c.drawnOnly++; if (pr.part === 'body') c.drawnOnlyBody++; c.at.drawnOnly.push([+u.toFixed(3), +w.toFixed(3), pr.part]); }
    }
    // where the drawn head's middle sits in the head bone's own frame: if it is fixed there, the sphere could follow the bone's turn
    const hm = H.headMesh(), R = H.R(), hb = R && R.av && R.av.J && R.av.J.head;
    if (hm && hm.n && hb) { const loc = hb.bone.worldToLocal(V(...hm.centre)), q = new T.Quaternion(); hb.bone.getWorldQuaternion(q); const up = V(0, 1, 0).applyQuaternion(q); c.centreInBone = [+loc.x.toFixed(3), +loc.y.toFixed(3), +loc.z.toFixed(3)]; c.boneUpTilt = +(Math.acos(Math.min(1, up.y)) * 180 / Math.PI).toFixed(1); c.head = hm; }
    return c;
  };
  G.events.on('player:hitEnemy', e => { const r = { t: performance.now(), part: e.part, peer: e.enemy && e.enemy.mpPeer || null, killed: !!e.killed }; H.hits.push(r); H.pend.push(r); });
  G.events.on('weapon:fire', e => {
    const o = e.origin.clone(), d = e.dir.clone(), w = e.weapon, range = (G.weapon.rigs && G.weapon.rigs[w] && G.weapon.rigs[w].def.range) || 300;
    const s = { t: performance.now(), gt: G.time.t, w, ads: e.ads, o: [o.x, o.y, o.z], d: [d.x, d.y, d.z], got: H.pend.splice(0), spread: G.weapon.spread, ammo: G.weapon.ammo, pitch: P.pitch, yaw: P.yaw, crouch: !!P.crouching };
    try { s.pred = H.predict(o, d, range); s.box = H.box(); if (H.aimDir) s.err = Math.acos(Math.max(-1, Math.min(1, d.dot(H.aimDir)))); const cf = V(0, 0, -1).applyQuaternion(G.camera.quaternion); s.spreadErr = Math.acos(Math.max(-1, Math.min(1, d.dot(cf)))); if (H.aimDir) s.camOff = Math.acos(Math.max(-1, Math.min(1, cf.dot(H.aimDir)))); s.fps = H.fps(); if (H.wantDrawn) s.drawn = H.drawnHit(o, d, range); } catch (err) { s.perr = String(err); }
    H.shots.push(s); if (H.shots.length > 3000) H.shots.shift();
  });
  const _damage = P.damage;
  P.damage = function (a, from) { const r0 = { t: performance.now(), w: performance.timeOrigin + performance.now(), a, hp: P.health, inv: !!P.invulnerable, alive: M.alive, god: H.god }; H.dmg.push(r0); if (H.god) return; const r = _damage.call(this, a, from); r0.after = P.health; return r; };
  // the aim, taken at the start of every game frame: at where the target is in this frame
  const aimAt = (x, y, z) => { const e = P.eye, dx = x - e.x, dy = y - e.y, dz = z - e.z, L = Math.hypot(dx, dy, dz); P.yaw = Math.atan2(-dx, -dz); P.pitch = Math.asin(dy / L); H.aimDir = V(dx / L, dy / L, dz / L); };
  H.aimPoint = () => {
    const k = H.track; if (!k) return null; const b = H.box(); if (!b) return null;
    const e = P.eye, fx = b.x - e.x, fz = b.z - e.z, fl = Math.hypot(fx, fz) || 1, sx = -fz / fl, sz = fx / fl; // sideways, as seen from here
    let p;
    if (k.at === 'head') p = [b.hx, b.hy, b.hz];
    else if (k.at === 'chest') p = [b.x, b.y + .3 + (b.y1 - b.y - .3) * .8, b.z];
    else if (k.at === 'body') p = [b.x, (b.y0 + b.y1) / 2, b.z];
    else if (k.at === 'legs') p = [b.x, b.y + .2, b.z];
    else if (k.at === 'point') p = k.p.slice();
    else return null;
    const side = k.side || 0, up = k.up || 0;
    return [p[0] + sx * side, p[1] + up, p[2] + sz * side];
  };
  // every shot the game makes (each pellet too), with the damage it was given and what it met
  H.calls = [];
  const _shot = G.combat.playerShot;
  G.combat.playerShot = function (o, d, opts) { const r = _shot.call(this, o, d, opts); H.calls.push({ t: performance.now(), w: performance.timeOrigin + performance.now(), damage: opts && opts.damage, range: opts && opts.range, dist: r ? r.dist : -1, part: r && r.enemy ? r.part : null, surface: r ? r.surface : null }); if (H.calls.length > 5000) H.calls.shift(); return r; };
  const _update = P.update;
  P.update = function (dt) { if (H.track) { const p = H.aimPoint(); if (p) aimAt(p[0], p[1], p[2]); } return _update.call(this, dt); };
  H.aimAt = aimAt;
  H.place = (x, y, z, yaw) => { P.pos.set(x, y, z); if (P.vel) P.vel.set(0, 0, 0); if (yaw != null) P.yaw = yaw; P.pitch = 0; };
  // a direct ray from the eye at the point, through the game's own shot (no spread)
  H.ray = (x, y, z, opts) => { const o = P.eye.clone(), d = V(x - o.x, y - o.y, z - o.z).normalize(); H.pend.length = 0; const pr = H.predict(o, d, opts.range); const r = G.combat.playerShot(o, d.clone(), opts); return { part: r && r.part || null, surface: r && r.surface || null, dist: r && r.dist, got: H.pend.splice(0), pred: pr }; };
  let last = performance.now();
  (function f(now) { H.frames++; H.ft.push(now - last); if (H.ft.length > 300) H.ft.shift(); last = now; requestAnimationFrame(f); })(last);
  H.fps = () => { const a = H.ft.slice(-120); return a.length ? 1000 / (a.reduce((x, y) => x + y, 0) / a.length) : 0; };
  H.me = () => { const m = window.__net.room().mine(); return { k: m.k, d: m.d, h: m.h, hp: m.hp, st: m.st, dl: m.dl, rd: m.rd }; };
  // explosions on this page (grenades and barrels), with where this player and the other player were at that moment
  const _boom = G.fx.explosion;
  G.fx.explosion = function (pos, size) { try { const R = H.R(); H.expl.push({ t: performance.now(), w: performance.timeOrigin + performance.now(), pos: [pos.x, pos.y, pos.z], size, me: [P.pos.x, P.pos.y, P.pos.z], meCrouch: !!P.crouching, R: R ? [R.pos.x, R.pos.y, R.pos.z, R.crouchT, R.hittable] : null }); } catch { /* fine */ } return _boom.apply(this, arguments); };
  // every card shown when down and every kill-feed line, kept as they appear (a slow page may show and hide them between two checks)
  H.cards = []; H.feeds = []; const seenFeed = new WeakSet();
  setInterval(() => { try {
    const d = document.querySelector('.mp-down.on'); if (d) { const t = d.innerText.replace(/\\s+/g, ' ').trim(); if (t && H.cards[H.cards.length - 1] !== t) H.cards.push(t); }
    const k = document.querySelector(".mp-kills"); if (k) for (const e of k.children) { if (seenFeed.has(e)) continue; seenFeed.add(e); const ic = [...e.querySelectorAll("i.ic")].map(i => i.className.replace("ic ", "")).join("+"); H.feeds.push(e.textContent.replace(/\\s+/g, " ").trim() + (ic ? " [" + ic + "]" : "")); }
  } catch { /* fine */ } }, 100);
  // the text the game shows: the kill feed, the card when down, the board
  H.text = () => ({ feed: [...document.querySelectorAll('.mp-kills > *')].map(e => e.textContent.trim()), down: (document.querySelector('.mp-down.on') || {}).innerText || '', tally: (document.querySelector('.hud-tally, [class*=tally]') || {}).textContent || '' });
  H.board = async () => { dispatchEvent(new KeyboardEvent('keydown', { code: 'Tab', bubbles: true })); await new Promise(r => setTimeout(r, 500)); const t = (document.querySelector('.mp-board') || {}).innerText || ''; dispatchEvent(new KeyboardEvent('keyup', { code: 'Tab', bubbles: true })); return t; };
  return 'ok';
})()`;

/* ---------------------------------------------------------------- joining */
async function newRoom(map) { return (await (await fetch(base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'dm', map }) })).json()).code; }
async function joinDm(t) {
  await t.eval(`(async () => { for (let i = 0; i < 80 && !document.querySelector('[data-act="join"]:not(:disabled)'); i++) await new Promise(r => setTimeout(r, 250));
    const m = document.querySelector('.fe-mode[data-mode="dm"]'); if (m) m.click(); await new Promise(r => setTimeout(r, 300)); document.querySelector('[data-act="join"]').click(); })()`);
  return t.until('!!(window.__SALTLINE_MATCH && window.__SALTLINE_MATCH.live)', 90000);
}
let room = null, mapNow = null;
async function enter(map) {
  if (mapNow === map && room) return true;
  room = await newRoom(map); mapNow = map;
  console.log(`\n== ${map} (room ${room})`);
  const [oa, ob] = await Promise.all([A.open(`${base}/r/${room}`), B.open(`${base}/r/${room}`)]);
  if (!ok(oa && ob, `both tabs load ${map}`)) return false;
  const [ja, jb] = await Promise.all([joinDm(A), joinDm(B)]);
  if (!ok(ja && jb, 'both tabs join the Deathmatch')) return false;
  await Promise.all([A.eval(HELPER), B.eval(HELPER)]);
  const seen = await A.until('!!__HC.R()', 30000) && await B.until('!!__HC.R()', 30000);
  ok(seen, 'each tab sees the other player');
  // wait for the other tab's avatar to be drawn with its bones (head bone), and both to be past spawn protection
  await A.until('(() => { const b = __HC.box(); return b && b.bone; })()', 20000);
  await A.until('__HC.frames > 10', 60000); await B.until('__HC.frames > 10', 60000); // on a fast machine the helper is read before its second frame
  info(`frame rate: A ${(await A.eval('__HC.fps()')).toFixed(0)} fps, B ${(await B.eval('__HC.fps()')).toFixed(0)} fps; quality A ${await A.eval('__G.quality && __G.quality.name')}`);
  return seen;
}

/* ---------------------------------------------------------------- rounds: never measure across the break */
async function inRound(t, need = 40000) {
  const x = await t.eval(`Date.now() % ${CYCLE}`); if (typeof x !== 'number') return;
  const left = ROUND - x;
  if (left >= need) return;
  const wait = CYCLE - x + 3000; info(`(waiting ${Math.round(wait / 1000)} s for the next round)`); await sleep(wait);
  // a slow page takes the new round (and its fresh spawn, with its protection) late: wait until both have
  for (const T of [A, B]) await T.until(`__SALTLINE_MATCH.round === Math.floor(Date.now() / ${CYCLE}) && __SALTLINE_MATCH.alive && !__G.player.invulnerable`, 30000);
}

/* ---------------------------------------------------------------- a lane: A's spot and B's spots at 5, 10, 25, 50 and 100 m, in clear sight */
const DISTS = (process.env.DISTS || '5,10,25,50,100').split(',').map(Number);
const LANE = `((dists) => {
  const G = __G, ph = G.physics, T = G.THREE, V = (x, y, z) => new T.Vector3(x, y, z);
  const walk = (x, z) => { try { return !ph.nav || ph.nav.isWalkable(x, z); } catch { return true; } };
  const clear = (a, b) => { const d = V().subVectors(b, a), L = d.length(); d.multiplyScalar(1 / L); let h = null; try { h = ph.raycast(a, d, L); } catch { h = null; } return !h || h.dist >= L - .4; };
  const ground = (x, z, top) => { try { return ph.groundHeight(x, z, top); } catch { return 0; } };
  const spots = (G.level.enemySpawns || []).filter(s => s && s.pos && s.type !== 'air').map(s => [s.pos.x, s.pos.y, s.pos.z]);
  const P = G.player.pos; spots.push([P.x, P.y, P.z]);
  const bb = ph.bounds;
  if (bb) for (let i = 0; i < 120; i++) { const x = bb.min.x + Math.random() * (bb.max.x - bb.min.x), z = bb.min.z + Math.random() * (bb.max.z - bb.min.z); if (walk(x, z)) spots.push([x, ground(x, z, 3), z]); }
  const fits = (a, dx, dz, D) => {
    const x = a[0] + dx * D, z = a[2] + dz * D; if (!walk(x, z)) return null;
    const y = ground(x, z, a[1] + 1); if (Math.abs(y - a[1]) > .6) return null;
    for (const [ox, oz] of [[.35, 0], [-.35, 0], [0, .35], [0, -.35]]) if (Math.abs(ground(x + ox, z + oz, y + .5) - y) > .3) return null;
    // every part of a body standing there (and a little round it) in clear sight of A's eye, and A's chest in sight of B's
    const eyeA = V(a[0], a[1] + 1.6, a[2]), sx = -dz, sz = dx;
    for (const h of [.1, .4, .8, 1.2, 1.5, 1.75, 1.98]) for (const s of [-.45, 0, .45]) if (!clear(eyeA, V(x + sx * s, y + h, z + sz * s))) return null;
    if (!clear(V(x, y + 1.6, z), V(a[0], a[1] + 1, a[2]))) return null;
    // room to move sideways (2 m each way) in sight of A
    let side = true; for (const s of [-2, -1, 1, 2]) { const px = x + sx * s, pz = z + sz * s; if (!walk(px, pz) || Math.abs(ground(px, pz, y + .5) - y) > .3 || !clear(eyeA, V(px, y + .4, pz)) || !clear(eyeA, V(px, y + 1.7, pz))) { side = false; break; } }
    return [x, y, z, side];
  };
  const lanes = {};
  for (const D of dists) {
    let best = null;
    for (const a of spots) {
      if (!walk(a[0], a[2])) continue;
      for (let k = 0; k < 72; k++) {
        const ang = k * Math.PI / 36, dx = Math.sin(ang), dz = Math.cos(ang), f = fits(a, dx, dz, D);
        if (f && (!best || (f[3] && !best.side))) best = { a, b: f.slice(0, 3), side: f[3], dx, dz };
      }
      if (best && best.side) break;
    }
    if (best) lanes[D] = best;
  }
  return lanes;
})`;
async function findLane(map) {
  const lanes = await A.eval(`${LANE}(${JSON.stringify(DISTS)})`, 180000);
  if (!lanes || !Object.keys(lanes).length) { info('no lane found'); return null; }
  info(`lanes on ${map}: ${Object.keys(lanes).map(D => `${D} m${lanes[D].side ? ' (room to strafe)' : ''}`).join(', ')}; none in clear sight at ${DISTS.filter(D => !lanes[D]).join(', ') || '-'}`);
  return lanes;
}
const yawTo = (from, to) => Math.atan2(-(to[0] - from[0]), -(to[2] - from[2]));
async function placeBoth(lanes, D, { bYaw } = {}) {
  const a = lanes[D].a, b = lanes[D].b;
  for (let k = 0; k < 2; k++) {
    await Promise.all([A.eval(`__HC.place(${a[0]}, ${a[1]}, ${a[2]}, ${yawTo(a, b)})`), B.eval(`__HC.place(${b[0]}, ${b[1]}, ${b[2]}, ${bYaw != null ? bYaw : yawTo(b, a)})`)]);
    await sleep(250);
  }
  // A's picture of B settles where B is
  const settled = await A.until(`(() => { const b = __HC.box(); return b && b.alive && b.hittable && Math.hypot(b.x - ${b[0]}, b.z - ${b[2]}) < .05 && Math.abs(b.y - ${b[1]}) < .1; })()`, 15000);
  if (!settled) info(`(A's picture of B did not settle at ${D} m: ${JSON.stringify(await A.eval('__HC.box()'))}, B is at ${JSON.stringify(await B.eval('[__G.player.pos.x, __G.player.pos.y, __G.player.pos.z, __G.player.invulnerable, __SALTLINE_MATCH.alive]'))})`);
  return settled;
}
// both players alive and past their protected seconds (A's protection ends with its first shot; B's is waited out)
async function readyToShoot() {
  await inRound(A, 45000);
  for (const T of [A, B]) await T.until('__SALTLINE_MATCH.alive && __G.game.state === "playing"', 20000);
  return A.until('(() => { const b = __HC.box(); return b && b.alive && !b.prot; })()', 12000);
}

/* ================================================================ geom: direct rays at the hit volumes and just outside them */
// Each ray goes through G.combat.playerShot with the rifle's damage and range: what a rifle shot does, minus its spread.
// One ray per frame, so every hit goes out in its own presence update, as at the rifle's 12 shots a second.
const GEOM_SHOTS = `(async (n, kinds) => {
  const H = __HC, frame = () => new Promise(r => requestAnimationFrame(r)), out = [];
  const rnd = (a, b) => a + Math.random() * (b - a);
  for (const kind of kinds) for (let i = 0; i < n; i++) {
    await frame(); await frame();
    const b = H.box(); if (!b) { out.push({ kind, err: 'no target' }); continue; }
    const e = __G.player.eye, fx = b.x - e.x, fz = b.z - e.z, fl = Math.hypot(fx, fz), sx = -fz / fl, sz = fx / fl;
    let p, want;
    if (kind === 'head') { const r = rnd(0, .6 * b.hr), a = rnd(0, 6.283); p = [b.hx + sx * Math.cos(a) * r, b.hy + Math.sin(a) * r, b.hz + sz * Math.cos(a) * r]; want = 'weak'; }
    else if (kind === 'body') { const yy = rnd(b.y0, b.y1 - .05), s = rnd(-.6, .6) * b.r; p = [b.x + sx * s, yy, b.z + sz * s]; want = 'body'; }
    else if (kind === 'legs') { p = [b.x + sx * rnd(-.1, .1), b.y + rnd(.08, .3), b.z + sz * rnd(-.1, .1)]; want = 'body'; }
    else if (kind === 'missHead') { const r = b.hr + rnd(.02, .1), a = rnd(0, 3.1416); p = [b.hx + sx * Math.cos(a) * r, b.hy + Math.sin(a) * r, b.hz + sz * Math.cos(a) * r]; want = null; }
    else if (kind === 'missBody') { const s = (Math.random() < .5 ? -1 : 1) * (b.r + rnd(.02, .1)); p = [b.x + sx * s, rnd(b.y0, b.y1), b.z + sz * s]; want = null; }
    const o = __G.player.eye.clone(), dd = new __G.THREE.Vector3(p[0] - o.x, p[1] - o.y, p[2] - o.z).normalize(), dr = H.drawnHit(o, dd, 300) || {};
    const r = H.ray(p[0], p[1], p[2], { damage: 26, range: 300 });
    out.push({ kind, want, got: r.got.length ? r.got[0].part : null, n: r.got.length, pred: r.pred.part, surface: r.surface, headMiss: +r.pred.headMiss.toFixed(3), bodyMiss: +r.pred.bodyMiss.toFixed(3), dist: r.dist, drawn: dr.dist > 0 && (r.pred.wall < 0 || dr.dist < r.pred.wall), drawnHead: !!dr.head && dr.dist > 0 });
  }
  for (let i = 0; i < 6; i++) await frame();
  return out;
})`;
async function geom(map, lane) {
  console.log(`\n-- geom: direct rifle rays at B's hit volumes and just outside them (${map})`);
  await B.eval('__HC.god = true');
  for (const D of DISTS) for (const stance of (process.env.STANCES || 'stand,crouch,leanL,leanR').split(',')) {
    if (!lane[D]) { if (stance === 'stand') info(`${D} m: no clear spot on this map`); continue; }
    if (stance !== 'stand' && !STANCE_D.includes(D)) continue;
    if (!await readyToShoot()) { info(`${D} m: B not shootable`); continue; }
    if (!await placeBoth(lane, D)) continue;
    // B takes the stance with its own keys; A's picture of B is waited for until it has settled into it
    const key = { crouch: 'KeyC', leanL: 'KeyQ', leanR: 'KeyE' }[stance];
    if (key) {
      await B.keyDown(key);
      const settled = await A.until(stance === 'crouch' ? '__HC.box().crouchT > .97' : `Math.abs(__HC.box().lean) > .97 && Math.abs(__HC.box().lo) > .4`, 15000);
      await sleep(400);
      info(`${D} m ${stance}: A's picture of B ${JSON.stringify(await A.eval('(() => { const b = __HC.box(); return { crouchT: +b.crouchT.toFixed(2), lean: +b.lean.toFixed(2), lo: b.lo }; })()'))}${settled ? '' : ' (not settled)'}`);
    }
    const head = await A.eval('__HC.headMesh()');
    if (STANCE_D.includes(D)) {
      const hs = await A.eval('__HC.headScan()', 240000);
      if (hs) {
        info(`${D} m ${stance}: head scan, ${hs.rays} rays 2.5 cm apart: on the sphere and the drawn head ${hs.both}; on the sphere only ${hs.sphereOnly} (${hs.sphereOnDrawnBody} of them on his drawn neck/shoulders, the rest on nothing drawn); on the drawn head only ${hs.drawnOnly} (${hs.drawnOnlyBody} of them still a body hit); drawn head's middle in the head bone's frame ${JSON.stringify(hs.centreInBone)}, the bone tilted ${hs.boneUpTilt} deg`);
        const both = hs.both + hs.sphereOnly, drawn = hs.both + hs.drawnOnly;
        row({ part: 'headscan', map, D, stance, ...hs, sphereRays: both, drawnRays: drawn });
      }
    }
    const d0 = await B.eval('__HC.dmg.length');
    const res = await A.eval(`${GEOM_SHOTS}(${N}, ['head', 'body', 'legs', 'missHead', 'missBody'])`, 180000);
    if (key) await B.keyUp(key);
    if (!res) { ok(false, `${map} ${D} m: the shots ran`); continue; }
    info(`${D} m ${stance}: the drawn head (vertices the head bone carries) against the head sphere: ${JSON.stringify(head)}`);
    const dh = {}; for (const r of res) { const k = dh[r.kind] || (dh[r.kind] = { n: 0, drawn: 0, drawnHead: 0 }); k.n++; if (r.drawn) k.drawn++; if (r.drawnHead) k.drawnHead++; }
    info(`${D} m ${stance}: the same rays against the drawn soldier (met him / met his head): ${Object.keys(dh).map(k => `${k} ${dh[k].drawn}/${dh[k].drawnHead} of ${dh[k].n}`).join(', ')}`);
    row({ part: 'geom-drawn', map, D, stance, head, dh });
    await sleep(1200);
    const got = await B.eval(`__HC.dmg.slice(${d0})`);
    const by = {};
    // a ray stopped by the world before it reaches B (the lane check missed something) is counted apart, not as a miss
    for (const r of res) { const k = by[r.kind] || (by[r.kind] = { n: 0, right: 0, predAgree: 0, blocked: 0, wrong: [] }); if (r.want && !r.got && r.pred === null && r.surface && r.surface !== 'enemy') { k.blocked++; continue; } k.n++; if (r.got === r.want) k.right++; else k.wrong.push(r); if (r.got === r.pred) k.predAgree++; }
    for (const k of Object.keys(by)) if (by[k].blocked) info(`${D} m ${k}: ${by[k].blocked} rays stopped by the world before B (not counted)`);
    const hitsA = res.filter(r => r.got).length, sum = res.reduce((a, r) => a + (r.got === 'weak' ? 57 : r.got === 'body' ? 26 : 0), 0);
    const recvSum = got.reduce((a, r) => a + r.a, 0);
    for (const k of Object.keys(by)) {
      const x = by[k];
      ok(x.right === x.n, `${map} ${D} m ${stance} ${k}: ${pct(x.right, x.n)} registered as ${k.startsWith('miss') ? 'a miss' : k === 'head' ? 'a head hit' : 'a body hit'}` + (x.wrong.length ? ' — wrong: ' + JSON.stringify(x.wrong.slice(0, 3)) : ''));
      row({ part: "geom", map, D, stance, kind: k, n: x.n, right: x.right, predAgree: x.predAgree, wrong: x.wrong });
    }
    ok(got.length === hitsA && recvSum === sum && got.every(r => !r.inv && r.alive), `${map} ${D} m ${stance}: B received every hit A registered (${got.length} of ${hitsA}, ${recvSum} of ${sum} damage; amounts ${[...new Set(got.map(r => r.a))].join('/')})`);
  }
  await B.eval('__HC.god = false');
}

/* ================================================================ states: real shots at B standing, crouched, peeking, moving, in the air */
// A aims down the sights (right mouse held) and taps Enter; the aim follows B's head or chest every frame. B holds the
// keys for each state on its own page. For every shot A fires, the harness records the ray the gun really fired, what
// the game registered, and what the game's own ray tests say that ray should have hit, at that moment (pred); plus
// whether the ray meets the soldier as he is drawn (his skinned meshes).
const SCAN = `(() => {   // a grid of rays over B as A sees him: the hit volumes against the drawn soldier
  const H = __HC, T = __G.THREE, b = H.box(); if (!b) return null;
  const e = __G.player.eye, fx = b.x - e.x, fz = b.z - e.z, fl = Math.hypot(fx, fz), sx = -fz / fl, sz = fx / fl;
  const c = { both: 0, boxOnly: 0, meshOnly: 0, none: 0, headBox: 0, headBoth: 0, boxOnlyAt: [], meshOnlyAt: [], meshNames: {} };
  // the mesh test itself: a ray at the middle of the chest must meet the drawn soldier, one a metre to his side must not
  const ray = (s, h) => { const p = new T.Vector3(b.x + sx * s, b.y + h, b.z + sz * s); return H.drawnHit(e.clone(), p.sub(e).normalize(), 300); };
  const ch = ray(0, 1.1), sd = ray(1, 1.1); c.sanity = { chest: !!(ch && ch.dist > 0), side: !!(sd && sd.dist > 0) };
  c.head = H.headMesh();
  for (let h = 0; h <= 2.1001; h += .1) for (let s = -.7; s <= .7001; s += .1) {
    const p = new T.Vector3(b.x + sx * s, b.y + h, b.z + sz * s), d = p.clone().sub(e).normalize();
    const pr = H.predict(e.clone(), d, 300), m = H.drawnHit(e.clone(), d, 300), box = !!pr.part, mesh = !!(m && m.dist > 0 && (pr.wall < 0 || m.dist < pr.wall));
    if (box && mesh) c.both++; else if (box) { c.boxOnly++; c.boxOnlyAt.push([+s.toFixed(1), +h.toFixed(1), pr.part]); } else if (mesh) { c.meshOnly++; c.meshOnlyAt.push([+s.toFixed(1), +h.toFixed(1)]); c.meshNames[m.name] = (c.meshNames[m.name] || 0) + 1; } else c.none++;
    if (pr.part === 'weak') { c.headBox++; if (mesh) c.headBoth++; }
  }
  return c;
})()`;
const STATES = ['stand', 'crouch', 'leanL', 'leanR', 'strafe', 'sprint', 'jump'];
async function bState(st, on, lane) {
  const k = { crouch: ['KeyC'], leanL: ['KeyQ'], leanR: ['KeyE'] }[st];
  if (k) { for (const c of k) await (on ? B.keyDown(c) : B.keyUp(c)); if (on) await sleep(600); return; }
  if (!on) for (const c of ['KeyA', 'KeyD', 'KeyW', 'ShiftLeft']) await B.keyUp(c);
}
// aiming down the sights: the right button pressed on the game's own canvas (its own mousedown listener; the browser's
// pointer events land on the HUD layer above it in a headless window), let go on the window as the game expects
const sights = (T, on) => T.eval(on ? `__G.renderer.domElement.dispatchEvent(new MouseEvent('mousedown', { button: 2, buttons: 2, bubbles: true, cancelable: true })), true`
  : `dispatchEvent(new MouseEvent('mouseup', { button: 2, bubbles: true })), true`);
// a key held until the game has seen it: until `done` (a page expression) is true or `frames` game frames have passed
async function press(T, code, { done = 'false', frames = 3, max = 3000 } = {}) {
  const f0 = await T.eval('__G.time.frame'); await T.keyDown(code);
  const t0 = Date.now();
  while (Date.now() - t0 < max && !(await T.eval(`(${done}) || __G.time.frame >= ${f0 + frames}`))) await sleep(8);
  await T.keyUp(code);
}
// one pull of the trigger: Enter held until the gun has fired (or the knife swung), however slow the page's frames are
async function fireTap(_, T = A) {
  const s0 = await T.eval('__HC.shots.length + __HC.calls.length');
  await press(T, 'Enter', { done: `__HC.shots.length + __HC.calls.length > ${s0}`, frames: 4 });
}
async function states(map, lanes) {
  console.log(`\n-- states: real shots (rifle, aiming down the sights) at B in every stance (${map})`);
  await B.eval('__HC.god = true'); await A.eval('__HC.wantDrawn = true');
  const K = Math.max(4, Math.round(N / 2));
  for (const D of [10, 25, 50]) {
    if (!lanes[D]) continue;
    if (!await readyToShoot()) continue;
    if (!await placeBoth(lanes, D)) continue;
    await sights(A, true); await A.until("__G.player.ads > .95", 8000);
    const adsNow = await A.eval("__G.player.ads"); ok(adsNow > .95, `A aims down the sights (ads ${adsNow.toFixed(2)})`);
    for (const st of STATES) {
      const moving = st === 'strafe' || st === 'sprint';
      if (moving && !lanes[D].side) { info(`${D} m ${st}: no room to move sideways here`); continue; }
      await placeBoth(lanes, D);
      const s0 = await A.eval('__HC.shots.length'), d0 = await B.eval('__HC.dmg.length');
      await bState(st, true, lanes[D]);
      const bInfo = await B.eval(`({ crouch: __G.player.crouching, ln: __net.room().mine().ln, lo: __net.room().mine().lo })`);
      const aInfo = await A.eval('(() => { const b = __HC.box(); return { crouchT: +b.crouchT.toFixed(2), lean: +b.lean.toFixed(2), lo: b.lo }; })()');
      let scan = null;
      if (!moving && st !== 'jump' && D === 10) scan = await A.eval(SCAN, 60000);
      for (let i = 0; i < K; i++) {
        await A.eval(`__HC.track = { at: '${i % 2 ? 'chest' : 'head'}' }`);
        if (st === 'strafe') { const key = i % 4 < 2 ? 'KeyA' : 'KeyD'; await B.keyUp(key === 'KeyA' ? 'KeyD' : 'KeyA'); await B.keyDown(key); await sleep(350); await fireTap(); await sleep(200); continue; }
        if (st === 'sprint') {
          const side = i % 2 ? 1 : -1, yaw = Math.atan2(-(-lanes[D].dz * side), -(lanes[D].dx * side));
          await B.eval(`__G.player.yaw = ${yaw}`); await B.keyDown('ShiftLeft'); await B.keyDown('KeyW'); await sleep(380);
          const spr = await B.eval('__G.player.sprinting'); await fireTap(); await sleep(150); await B.keyUp('KeyW'); await B.keyUp('ShiftLeft');
          if (i === 1) info(`${D} m sprint: B sprinting ${spr}`);
          await sleep(300); continue;
        }
        if (st === 'jump') { await press(B, 'Space'); await sleep(170 + (i % 3) * 90); const air = await A.eval('(() => { const b = __HC.box(); return +(b.y - ' + lanes[D].b[1] + ').toFixed(2); })()'); await fireTap(); if (i < 2) info(`${D} m jump: A sees B ${air} m up when firing`); await sleep(700); continue; }
        await sleep(150); await fireTap(); await sleep(260);
      }
      await A.eval('__HC.track = null');
      await bState(st, false);
      await sleep(900);
      const shots = await A.eval(`__HC.shots.slice(${s0})`), got = await B.eval(`__HC.dmg.slice(${d0})`);
      const reg = shots.filter(s => s.got.length).length, agree = shots.filter(s => (s.got.length ? s.got[0].part : null) === (s.pred ? s.pred.part : null)).length;
      const head = shots.filter(s => s.got.length && s.got[0].part === 'weak').length, body = reg - head;
      const errs = stats(shots.filter(s => s.err != null).map(s => s.err * 1000));
      const dr = { boxAndDrawn: 0, boxNotDrawn: 0, drawnNotBox: 0, neither: 0 };
      for (const s of shots) { const box = !!(s.pred && s.pred.part), m = !!(s.drawn && s.drawn.dist > 0); dr[box && m ? 'boxAndDrawn' : box ? 'boxNotDrawn' : m ? 'drawnNotBox' : 'neither']++; }
      const blocked = shots.filter(s => s.pred && !s.pred.part && s.pred.wall > 0 && s.pred.wall < D - .5).length;
      ok(agree === shots.length, `${map} ${D} m ${st}: every shot registered as its ray says (${pct(agree, shots.length)}); hits ${pct(reg, shots.length)} (head ${head}, body ${body}${blocked ? `, ${blocked} stopped by the world` : ''}); aim error mrad ${fmt(errs, 2)}`);
      ok(got.length === shots.reduce((a, s) => a + s.got.length, 0), `${map} ${D} m ${st}: B received ${got.length} of ${shots.reduce((a, s) => a + s.got.length, 0)} hits`);
      const fpsA = stats(shots.map(s => s.fps || 0)), interp = stats(shots.filter(s => s.box).map(s => Math.hypot(s.box.tpos[0] - s.box.drawn[0], s.box.tpos[2] - s.box.drawn[2]))), headOff = stats(shots.filter(s => s.box && s.box.bone).map(s => Math.hypot(s.box.hx - s.box.x, s.box.hz - s.box.z)));
      info(`A at ${fpsA.n ? fpsA.mean.toFixed(0) : "?"} fps; A drew B behind the last position it heard of by m ${fmt(interp, 3)}; head sideways from the body axis m ${fmt(headOff, 3)}`);
      row({ part: "states-extra", map, D, state: st, fpsA, interp, headOff });
      info(`B as A sees him: ${JSON.stringify(aInfo)}; B's own: ${JSON.stringify(bInfo)}; ray vs drawn soldier: ${JSON.stringify(dr)}`);
      if (scan) info(`scan (mesh test: chest ray meets him ${scan.sanity.chest}, ray 1 m to his side meets him ${scan.sanity.side}; ${scan.both + scan.boxOnly + scan.meshOnly + scan.none} rays over B): both ${scan.both}, hit volume only ${scan.boxOnly}, drawn only ${scan.meshOnly}; head volume ${scan.headBox} rays, ${scan.headBoth} of them on the drawn soldier; drawn-only by mesh ${JSON.stringify(scan.meshNames)}; the drawn head against the head sphere: ${JSON.stringify(scan.head)}`);
      row({ part: 'states', map, D, state: st, shots: shots.length, reg, head, body, agree, blocked, errs, dr, aInfo, bInfo, scan, mismatches: shots.filter(s => (s.got.length ? s.got[0].part : null) !== (s.pred ? s.pred.part : null)).slice(0, 5) });
    }
    await sights(A, false);
  }
  await B.eval('__HC.god = false'); await A.eval('__HC.wantDrawn = false');
}

/* ---------------------------------------------------------------- guns, kills */
const GUN = { rifle: { dmg: 26, rpm: 720, mag: 30, auto: true }, pistol: { dmg: 34, rpm: 420, mag: 15 }, shotgun: { dmg: 13, rpm: 300, mag: 6, pellets: 9 }, sniper: { dmg: 105, rpm: 60 / 0.9, mag: 5 } };
const perHit = (g, head) => Math.max(1, Math.min(150, Math.round(GUN[g].dmg * (head ? 2.2 : 1))));
// A gets a gun the way a player does in a match: it lies on the ground in front of A (put there through the room, as a
// player who went down leaves one; the same message drops-check uses) and A holds the pick-up key over it. The pistol is
// not among the guns a match offers (the knife took its slot), so it cannot be had this way.
let ghostWs = null;
async function equip(g) {
  if (await A.eval('__G.weapon.current') === g) return true;
  if (!ghostWs || ghostWs.readyState !== 1) { ghostWs = new WebSocket(`${base.replace(/^http/, 'ws')}/api/rooms/${room}/ws?peer=ghost${String(Date.now()).slice(-5)}&uid=hit-check-dropper`); await new Promise(r => { ghostWs.onopen = r; setTimeout(r, 5000); }); }
  const side = (Math.random() - .5) * .8, st = await A.eval(`(() => { const P = __G.player, s = ${side}; return { rd: __SALTLINE_MATCH.round, p: [P.pos.x - Math.sin(P.yaw) * .7 + Math.cos(P.yaw) * s, P.pos.y, P.pos.z - Math.cos(P.yaw) * .7 - Math.sin(P.yaw) * s] }; })()`);
  const MAGS = { rifle: [30, 150], shotgun: [6, 64], sniper: [5, 25] };
  if (!MAGS[g]) { info(`(the ${g} is not offered in a match)`); return false; }
  ghostWs.send(JSON.stringify({ t: 'drop', d: { items: [{ g, m: MAGS[g][0], r: MAGS[g][1], x: st.p[0], y: st.p[1], z: st.p[2], yw: .4, rd: st.rd, md: 'dm' }] } }));
  if (!await A.until(`(() => { const s = __SALTLINE_BAG.state(); return s.target && s.ground.some(i => i.id === s.target && i.g === "${g}"); })()`, 20000)) { info(`(the ${g} on the ground was not the one in reach)`); return false; }
  await press(A, (await A.eval("__SALTLINE_KB.code('pickup')")) || 'KeyG', { done: `__G.weapon.current === '${g}'`, frames: 100000, max: 30000 });
  await A.until(`__G.weapon.current === '${g}' && !__G.weapon.pending`, 20000);
  const cur = await A.eval('__G.weapon.current');
  if (cur !== g) info(`(A could not pick up the ${g}: holds ${cur})`);
  return cur === g;
}
const full = g => A.eval(`(() => { const r = __G.weapon.rigs['${g}']; r.slot.ammo = r.def.magSize; return r.slot.ammo; })()`);   // a full magazine before each kill (test set-up, not a game path)
const put = (T, p, yaw) => T.eval(`__HC.place(${p[0]}, ${p[1]}, ${p[2]}, ${yaw})`);
async function placePair(a, b) {
  for (let k = 0; k < 2; k++) { await Promise.all([put(A, a, yawTo(a, b)), put(B, b, yawTo(b, a))]); await sleep(250); }
  return A.until(`(() => { const b = __HC.box(); return b && b.alive && Math.hypot(b.x - ${b[0]}, b.z - ${b[2]}) < .05; })()`, 15000);
}
const along = (lane, d) => [lane.a[0] + lane.dx * d, lane.b[1], lane.a[2] + lane.dz * d];
// B went down since `since` (B's own count of deaths: a slow page can be down and back before a check of 'alive' runs)
const bDeaths = () => B.eval('(__HC.me().d | 0)');
const bDown = async since => since == null ? B.eval('!__SALTLINE_MATCH.alive') : (await bDeaths()) > since || B.eval('!__SALTLINE_MATCH.alive');
async function bFresh() { await B.until('__SALTLINE_MATCH.alive', 15000); await B.until('__G.player.health >= 100', 8000); }
// A shoots B (real taps of Enter, aiming down the sights) until B goes down or `max` shots
async function shootUntilDown(g, at, max, gap) {
  await knifeOut(false);
  const c0 = await A.eval('__HC.calls.length'), s0 = await A.eval('__HC.shots.length'), d0 = await B.eval('__HC.dmg.length');
  await A.eval(`__HC.track = { at: '${at}' }`); await sights(A, true); await sleep(g === 'sniper' ? 700 : 450);
  let n = 0, down = false;
  const k0 = await bDeaths();
  for (; n < max && !down; n++) { await fireTap(); await sleep(gap); down = await bDown(k0); }
  await sleep(1500); down = down || await bDown(k0);
  await sights(A, false); await A.eval('__HC.track = null');
  const calls = (await A.eval(`__HC.calls.slice(${c0})`)) || [], shots = (await A.eval(`__HC.shots.slice(${s0})`)) || [], got = (await B.eval(`__HC.dmg.slice(${d0})`)) || [];
  return { taps: n, down, shots: shots.length, calls, hits: calls.filter(c => c.part), got };
}

/* ================================================================ damage: per gun, body and head, shots to kill */
async function damage(map, lanes) {
  console.log(`\n-- damage: every gun, body and head, hits to kill, what B takes (${map})`);
  const D = lanes[10] ? 10 : lanes[5] ? 5 : +Object.keys(lanes)[0];
  for (const g of ['rifle', 'pistol', 'sniper', 'shotgun']) {
    if (g === "pistol") { info("pistol: not offered in a match (the knife took its slot), not tested"); continue; }
    const at = g === 'shotgun' && lanes[5] ? 5 : D;
    for (const target of ['chest', 'head']) for (let rep = 0; rep < 2; rep++) {
      await bFresh(); if (!await readyToShoot()) continue;
      if (!await placeBoth(lanes, at)) continue;
      if (!await equip(g)) { ok(false, `A holds the ${g}`); continue; }   // again each time: a new round gives everyone the gun they chose
      await full(g);
      const gap = Math.max(160, 60000 / GUN[g].rpm + 90);
      const r = await shootUntilDown(g, target, 12, gap);
      const want = g === 'shotgun' ? null : perHit(g, target === 'head');
      const amounts = r.got.map(x => x.a), hitParts = r.hits.map(h => h.part);
      // hits A registers after B is already down on its own page (before A hears of it) are dropped by B: the game ignores hits on a player who is down
      const recvOk = amounts.length <= r.hits.length && (r.down || amounts.length === r.hits.length) && amounts.every((a, i) => a === Math.max(1, Math.min(150, Math.round(r.hits[i].damage * (r.hits[i].part === 'weak' ? 2.2 : 1)))));
      const kill = r.down ? (g === "shotgun" ? r.shots : amounts.length) : null;
      const expectKill = want ? Math.ceil(100 / want) : null;
      const dmgOk = g === 'shotgun' ? r.hits.every(h => Math.abs(h.damage - 13) < 1e-9 || h.dist > 7) : r.hits.every(h => h.damage === GUN[g].dmg);
      ok(recvOk && dmgOk, `${map} ${g} ${target} @${at} m: ${r.shots} shots, ${r.hits.length} hits (${[...new Set(hitParts)].join('/') || '-'}), B took ${amounts.join(', ') || 'nothing'}${want ? ` (each should be ${want})` : ''}; ${r.down ? `down after ${kill} ${g === 'shotgun' ? 'shots' : 'hits'}${expectKill ? ` (the numbers say ${expectKill})` : ''}` : 'not down'}`);
      if (want && r.down && hitParts.every(p => p === (target === 'head' ? 'weak' : 'body'))) ok(kill === expectKill, `${map} ${g} ${target}: hits to kill ${kill} = ${expectKill}`);
      row({ part: 'damage', map, g, target, D: at, shots: r.shots, hits: r.hits.length, parts: hitParts, amounts, down: r.down, kill, expectKill, damages: r.hits.map(h => +h.damage.toFixed(3)), dists: r.hits.map(h => +h.dist.toFixed(2)) });
      if (r.down) await B.until('__SALTLINE_MATCH.alive', 12000);
    }
  }
  await equip('rifle');
}

/* ================================================================ guns: shotgun falloff by distance, knife reach */
async function guns(map) {
  console.log(`\n-- guns: shotgun damage by distance, knife (${map})`);
  const FD = [3, 7, 10, 14, 18, 22, 30];
  const lanes = await A.eval(`${LANE}(${JSON.stringify(FD)})`, 180000) || {};
  await B.eval('__HC.god = true');
  if (await equip('shotgun')) {
    for (const D of FD) {
      if (!lanes[D]) { info(`${D} m: no clear spot`); continue; }
      if (!await readyToShoot() || !await placeBoth(lanes, D) || !await equip('shotgun')) continue;
      const c0 = await A.eval('__HC.calls.length'), d0 = await B.eval('__HC.dmg.length');
      await A.eval(`__HC.track = { at: 'chest' }`); await sights(A, true); await sleep(450);
      for (let i = 0; i < 3; i++) { await full('shotgun'); await fireTap(); await sleep(450); }
      await sights(A, false); await A.eval('__HC.track = null'); await sleep(1200);
      const calls = await A.eval(`__HC.calls.slice(${c0})`), got = await B.eval(`__HC.dmg.slice(${d0})`);
      const hits = calls.filter(c => c.part), want = h => 13 * (1 + (.22 - 1) * Math.min(1, Math.max(0, (h.dist - 7) / 15)));
      const formula = hits.every(h => Math.abs(h.damage - want(h)) < 1e-6);
      const recv = got.map(x => x.a), sent = hits.map(h => Math.max(1, Math.min(150, Math.round(h.damage * (h.part === 'weak' ? 2.2 : 1)))));
      ok(calls.length === 27 && formula && JSON.stringify(recv) === JSON.stringify(sent), `${map} shotgun @${D} m: ${calls.length} pellets in 3 shots, ${hits.length} on B, damage per pellet ${[...new Set(hits.map(h => h.damage.toFixed(2)))].join('/')} (falloff formula ${formula ? 'matches' : 'DIFFERS'}); B took ${recv.reduce((a, b) => a + b, 0)} (${recv.join(',')})`);
      row({ part: 'shotgun', map, D, pellets: calls.length, hits: hits.length, perPellet: hits.map(h => +h.damage.toFixed(3)), dists: hits.map(h => +h.dist.toFixed(2)), recv });
    }
  }
  await equip('rifle');
  await B.eval('__HC.god = false');
}
// the knife in A's hands, or not (X swaps; a new round puts the gun back in everyone's hands)
async function knifeOut(want) {
  for (let k = 0; k < 3; k++) {
    if (!!(await A.eval('__SALTLINE_BAG.state().hands.knife')) === want) return true;
    await press(A, (await A.eval("__SALTLINE_KB.code('swap')")) || 'KeyX'); await A.until(`!!__SALTLINE_BAG.state().hands.knife === ${want} && !__SALTLINE_BAG.state().pending`, 15000); await sleep(500);
  }
  return !!(await A.eval('__SALTLINE_BAG.state().hands.knife')) === want;
}
async function knife(map) {
  // the knife: reach 1.7 m, 200 damage (150 at most per hit on the wire): one hit drops a player
  console.log(`\n-- knife (${map})`);
  const lanes = await A.eval(`${LANE}([3, 7])`, 180000) || {};
  const lane = lanes[3] || lanes[7]; if (!lane) return;
  for (const [d, should] of [[1.2, true], [1.5, true], [2.3, false], [1.2, true], [2.3, false], [1.6, true]]) {
    await bFresh(); if (!await readyToShoot()) continue;
    if (!await placePair(lane.a, along(lane, d))) continue;
    if (!await knifeOut(true)) { info('(the knife would not come out)'); continue; }
    if (Date.now() % CYCLE > ROUND - 20000) { info('(too near the end of the round)'); continue; }
    const d0 = await B.eval('__HC.dmg.length'), k0 = await bDeaths();
    await A.eval(`__HC.track = { at: 'chest' }`); await sleep(300); await fireTap(80); await sleep(1500); await A.eval('__HC.track = null');
    const got = await B.eval(`__HC.dmg.slice(${d0})`), down = await bDown(k0);
    ok(should ? got.length === 1 && got[0].a === 150 && down : got.length === 0 && !down, `${map} knife at ${d} m: B took ${got.map(x => x.a).join(',') || 'nothing'}, ${down ? 'down' : 'up'} (expected ${should ? 'one hit of 150, down' : 'nothing: past the 1.7 m reach'})`);
    row({ part: 'knife', map, d, got: got.map(x => x.a), down });
    if (down) await B.until('__SALTLINE_MATCH.alive', 12000);
  }
  await knifeOut(false);
}

/* ================================================================ fire: rate, spread, recoil, magazine, reload */
async function fire(map) {
  console.log(`\n-- fire: rate, spread, recoil, magazine and reload, per gun (${map}); A alone, aiming at open sky`);
  await inRound(A, 120000);
  const aim = async () => A.eval(`(() => { const P = __G.player; return [P.eye.x - Math.sin(P.yaw) * 200, P.eye.y + 60, P.eye.z - Math.cos(P.yaw) * 200]; })()`);
  for (const g of ['rifle', 'pistol', 'shotgun', 'sniper']) {
    if (!await equip(g)) continue;
    await knifeOut(false);
    const fps = await A.eval('__HC.fps()');
    // a whole magazine as fast as the gun allows (auto: Enter held; semi: a tap every 40 ms)
    await A.eval(`(() => { const r = __G.weapon.rigs['${g}']; r.slot.ammo = r.def.magSize; r.slot.reserve = r.def.reserve === Infinity ? Infinity : r.def.reserve; })()`);
    const p = await aim(); await A.eval(`__HC.track = { at: 'point', p: ${JSON.stringify(p)} }`);
    const s0 = await A.eval('__HC.shots.length'), t0 = Date.now();
    if (GUN[g].auto) { await A.keyDown('Enter'); await A.until(`__G.weapon.ammo === 0`, 120000); await A.keyUp('Enter'); }
    else for (let i = 0; i < 80 && await A.eval('__G.weapon.ammo') > 0; i++) { await fireTap(25); await sleep(15); }
    const shots = await A.eval(`__HC.shots.slice(${s0})`);
    const iv = shots.slice(1).map((s, i) => s.t - shots[i].t), rpm = iv.length ? 60000 / stats(iv).mean : 0, giv = shots.slice(1).map((s, i) => s.gt - shots[i].gt), grpm = giv.length ? 60 / stats(giv).mean : 0;
    // reload: the gun starts it by itself after the last round
    const r0 = Date.now(); const reloaded = await A.until(`__G.weapon.ammo === ${GUN[g].mag}`, 120000); const rt = (Date.now() - r0) / 1000;
    ok(shots.length === GUN[g].mag, `${map} ${g}: a magazine is ${shots.length} shots (${GUN[g].mag})`);
    info(`${g}: rate ${rpm.toFixed(0)} rpm of real time, ${grpm.toFixed(0)} rpm of game time, over ${iv.length} intervals at ${fps.toFixed(0)} fps (the gun says ${GUN[g].rpm}); interval ms ${fmt(stats(iv), 1)}; reloaded by itself: ${reloaded} after ${rt.toFixed(2)} s`);
    row({ part: "fire", map, g, fps, mag: shots.length, rpm, grpm, iv: stats(iv), reloaded, reloadS: rt });
    // spread: single shots a second apart, from the hip and aiming, standing still: the angle between the shot and the aim
    for (const ads of [false, true]) {
      if (ads) { await sights(A, true); await sleep(g === 'sniper' ? 800 : 500); }
      const e0 = await A.eval('__HC.shots.length');
      for (let i = 0; i < Math.min(GUN[g].mag - 1, 8); i++) { await A.eval(`(() => { const r = __G.weapon.rigs['${g}']; r.slot.ammo = r.def.magSize; })()`); await fireTap(30); await sleep(1100); }
      if (ads) await sights(A, false);
      const ss = await A.eval(`__HC.shots.slice(${e0})`), errs = ss.map(s => s.spreadErr), sp = ss.map(s => s.spread), cam = ss.map(s => s.camOff || 0);
      const over = ss.filter(s => s.spreadErr > s.spread * 1.02 + 1e-4).length;
      ok(over === 0, `${map} ${g} ${ads ? 'aiming' : 'hip'}: ${ss.length} shots, every shot within the spread the gun reports (${over} outside); camera view off the aim (recoil and shake, not spread) mrad ${fmt(stats(cam.map(x => x * 1000)), 2)}; shot off the camera mrad ${fmt(stats(errs.map(x => x * 1000)), 2)}; reported spread mrad ${fmt(stats(sp.map(x => x * 1000)), 2)}`);
      row({ part: 'spread', map, g, ads, errs, spread: sp });
    }
    // recoil: ten rounds (or the magazine) without the aim being put back: how far the view climbs
    await A.eval('__HC.track = null');
    const pitch0 = await A.eval('__G.player.pitch');
    if (GUN[g].auto) { await A.eval(`(() => { const r = __G.weapon.rigs['${g}']; r.slot.ammo = 10; })()`); await A.keyDown('Enter'); await A.until('__G.weapon.ammo === 0', 5000); await A.keyUp('Enter'); }
    else for (let i = 0; i < 3; i++) { await A.eval(`(() => { const r = __G.weapon.rigs['${g}']; r.slot.ammo = Math.max(r.slot.ammo, 2); })()`); await fireTap(30); await sleep(60000 / GUN[g].rpm + 60); }
    const pitch1 = await A.eval('__G.player.pitch');
    info(`${g}: the view climbed ${((pitch1 - pitch0) * 1000).toFixed(1)} mrad over ${GUN[g].auto ? 10 : 3} shots`);
    row({ part: 'recoil', map, g, climb: pitch1 - pitch0 });
    await sleep(3000);
  }
  await A.eval('__HC.track = null'); await equip('rifle');
}

/* ================================================================ net: the kill as both pages tell it; trades; down and protected */
async function counts() {
  const [a, b] = await Promise.all([A.eval('(() => { const m = __HC.me(), b = __HC.box(); return { k: m.k, d: m.d, alive: __SALTLINE_MATCH.alive, R: b && { k: b.k, d: b.d, alive: b.alive } }; })()'), B.eval('(() => { const m = __HC.me(), b = __HC.box(); return { k: m.k, d: m.d, alive: __SALTLINE_MATCH.alive, R: b && { k: b.k, d: b.d, alive: b.alive } }; })()')]);
  const [ca, fa, fb] = await Promise.all([B.eval("__HC.cards.length"), A.eval("__HC.feeds.length"), B.eval("__HC.feeds.length")]);
  return { a, b, cards: ca, feedsA: fa, feedsB: fb };
}
async function net(map, lanes) {
  console.log(`\n-- net: kills, counts, the feed, trades, shots at a player down or protected (${map})`);
  const D = lanes[10] ? 10 : +Object.keys(lanes)[0];
  await equip('rifle');
  for (let i = 0; i < 3; i++) {
    await bFresh(); if (!await readyToShoot() || !await placeBoth(lanes, D)) continue;
    const before = await counts();
    const r = await shootUntilDown('rifle', 'head', 6, 200);
    await sleep(1500);
    const after = await counts(), ta = await A.eval('__HC.text()'), tb = await B.eval('__HC.text()');
    ok(r.down && after.a.k === before.a.k + 1 && after.b.d === before.b.d + 1 && after.a.R.d === after.b.d && after.b.R.k === after.a.k,
      `${map} kill ${i + 1}: A ${before.a.k}->${after.a.k} kills, B ${before.b.d}->${after.b.d} deaths; A sees B with ${after.a.R.d} deaths, B sees A with ${after.b.R.k} kills`);
    const cards = await B.eval(`__HC.cards.slice(${before.cards})`), feedA = await A.eval(`__HC.feeds.slice(${before.feedsA})`), feedB = await B.eval(`__HC.feeds.slice(${before.feedsB})`);
    ok(cards.length > 0 && feedA.length > 0 && feedB.length > 0, `${map} kill ${i + 1}: B's card ${JSON.stringify(cards.slice(-1)[0] || '').slice(0, 140)}; A's kill feed ${JSON.stringify(feedA)}; B's ${JSON.stringify(feedB)}`);
    void ta; void tb;
    // shots at B while A sees B down: nothing registers, nothing arrives (only the taps made while A's picture of B is down count)
    const c0 = await A.eval('__HC.calls.length'), d0 = await B.eval('__HC.dmg.length');
    let downTaps = 0;
    await A.eval(`__HC.track = { at: 'chest' }`);
    for (let k = 0; k < 4; k++) { if (await A.eval('(() => { const b = __HC.box(); return b && !b.alive; })()')) { downTaps++; await fireTap(); } await sleep(250); }
    await A.eval('__HC.track = null');
    const hitsDown = (await A.eval(`__HC.calls.slice(${c0})`)).filter(c => c.part).length, gotDown = (await B.eval(`__HC.dmg.slice(${d0})`)).length;
    if (downTaps) ok(hitsDown === 0 && gotDown === 0, `${map}: ${downTaps} shots at B lying down register ${hitsDown}, B takes ${gotDown}`); else info('(B was back up before A could shoot at the body: slow pages)');
    // B comes back protected: A's shots do not register; B fires once and the protection ends on both pages
    await B.until('__SALTLINE_MATCH.alive', 12000);
    await placePair(lanes[D].a, lanes[D].b);   // placed without waiting for B to be hittable: B is protected now
    const prot = await A.until('(() => { const b = __HC.box(); return b && b.alive && b.prot; })()', 3000);
    if (prot) {
      const c1 = await A.eval('__HC.calls.length'), d1 = await B.eval('__HC.dmg.length');
      // only shots fired while A still sees B protected count (the protection runs out after 5 s on its own)
      let protTaps = 0, hp = 0; await A.eval(`__HC.track = { at: 'chest' }`);
      for (let k = 0; k < 3; k++) { if (!await A.eval('__HC.box().prot')) break; const q0 = await A.eval('__HC.calls.length'); protTaps++; await fireTap(); hp += (await A.eval(`__HC.calls.slice(${q0})`)).filter(c => c.part).length; await sleep(250); }
      const gp = (await B.eval(`__HC.dmg.slice(${d1})`)).filter(x => x.inv).length;   // B takes nothing while B is protected on its own page
      ok(hp === 0 && gp === 0, `${map}: ${protTaps} shots at B while A sees B protected register ${hp}; B took ${gp} hits while protected on its own page`);
      const t0 = Date.now(); await fireTap(0, B);
      const ended = await A.until('(() => { const b = __HC.box(); return b && !b.prot; })()', 3000);
      info(`B fired: A sees B's protection end after ${Date.now() - t0} ms (${ended})`);
      await A.eval('__HC.track = null');
    } else info('(B was not seen protected: placement took longer than the protection)');
  }
  // trades: both fire at each other's head at the same moment
  for (const lag of [0, 150]) {
    await B.eval(`window.__LAG = ${lag}`);
    for (let i = 0; i < 4; i++) {
      await bFresh(); await A.until('__SALTLINE_MATCH.alive && __G.player.health >= 100', 15000); await knifeOut(false);
      if (!await readyToShoot() || !await placeBoth(lanes, D)) continue;
      await B.until('(() => { const b = __HC.box(); return b && b.alive && !b.prot; })()', 8000);
      const before = await counts();
      await Promise.all([A.eval(`__HC.track = { at: 'head' }`), B.eval(`__HC.track = { at: 'head' }`)]);
      await Promise.all([sights(A, true), sights(B, true)]); await sleep(500);
      await Promise.all([A.keyDown('Enter'), B.keyDown('Enter')]); await sleep(300); await Promise.all([A.keyUp('Enter'), B.keyUp('Enter')]);
      await Promise.all([sights(A, false), sights(B, false), A.eval('__HC.track = null'), B.eval('__HC.track = null')]);
      await sleep(2500 + lag * 2);
      const after = await counts();
      const aDied = after.a.d - before.a.d, bDied = after.b.d - before.b.d, aK = after.a.k - before.a.k, bK = after.b.k - before.b.k;
      const agree = after.a.R.k === after.b.k && after.a.R.d === after.b.d && after.b.R.k === after.a.k && after.b.R.d === after.a.d;
      ok(agree && aK === bDied && bK === aDied, `${map} trade ${i + 1} (B's lag ${lag} ms each way): A down ${aDied}, B down ${bDied}; kills A ${aK}, B ${bK}; both pages agree on every count: ${agree}`);
      row({ part: 'trade', map, lag, aDied, bDied, aK, bK, agree, after });
      await sleep(1000);
    }
  }
  await B.eval('window.__LAG = 0');
  // how long the protection lasts when B does nothing, and the knife ending it
  for (const how of ['wait', 'knife']) {
    await bFresh(); if (!await readyToShoot() || !await placeBoth(lanes, D)) continue;
    await B.eval('__HC.god = false');
    await shootUntilDown('rifle', 'head', 6, 200);
    if (!await B.until('__SALTLINE_MATCH.alive', 15000)) continue;
    const t0 = Date.now(); await A.until('(() => { const b = __HC.box(); return b && b.alive; })()', 5000);
    if (how === 'wait') { const ended = await A.until('(() => { const b = __HC.box(); return b && b.alive && !b.prot; })()', 12000); info(`B came back and did nothing: A saw B protected for ${((Date.now() - t0) / 1000).toFixed(2)} s (${ended}; the game says 5 s)`); row({ part: 'protect', how, s: (Date.now() - t0) / 1000 }); }
    else {
      await press(B, 'KeyX'); await sleep(800); const k0 = Date.now(); await fireTap(0, B);
      const ended = await A.until('(() => { const b = __HC.box(); return b && b.alive && !b.prot; })()', 4000);
      ok(ended && Date.now() - t0 < 4500, `${map}: B's knife ends B's protection (A saw it end ${Date.now() - k0} ms after the swing, ${((Date.now() - t0) / 1000).toFixed(2)} s after B came back)`);
      await press(B, 'KeyX'); await sleep(600);
    }
  }
  const boards =[await A.eval('__HC.board()'), await B.eval('__HC.board()')];
  info(`boards: A ${JSON.stringify(boards[0].replace(/\s+/g, ' ').slice(0, 160))} | B ${JSON.stringify(boards[1].replace(/\s+/g, ' ').slice(0, 160))}`);
}

/* ================================================================ lag: B's connection held back; does every hit A registers still reach B? */
async function lag(map, lanes) {
  console.log(`\n-- lag: B's frames held back each way (${map})`);
  await B.eval('__HC.god = true');
  const D = lanes[25] ? 25 : lanes[10] ? 10 : +Object.keys(lanes)[0];
  for (const L of [100, 250]) {
    await B.eval(`window.__LAG = ${L}`); await knifeOut(false);
    if (!await readyToShoot() || !await placeBoth(lanes, D)) continue;
    for (const st of ['stand', 'strafe']) {
      if (st === 'strafe' && !lanes[D].side) continue;
      const c0 = await A.eval('__HC.calls.length'), d0 = await B.eval('__HC.dmg.length'), s0 = await A.eval('__HC.shots.length');
      await sights(A, true); await sleep(450);
      for (let i = 0; i < N; i++) {
        await A.eval(`__HC.track = { at: '${i % 2 ? 'chest' : 'head'}' }`);
        if (st === 'strafe') { const k = i % 4 < 2 ? 'KeyA' : 'KeyD'; await B.keyUp(k === 'KeyA' ? 'KeyD' : 'KeyA'); await B.keyDown(k); await sleep(300); }
        else await sleep(150);
        await fireTap(); await sleep(200);
      }
      await B.keyUp('KeyA'); await B.keyUp('KeyD'); await sights(A, false); await A.eval('__HC.track = null');
      await sleep(1500 + 2 * L);
      const calls = (await A.eval(`__HC.calls.slice(${c0})`)).filter(c => c.part), got = await B.eval(`__HC.dmg.slice(${d0})`), shots = await A.eval(`__HC.shots.slice(${s0})`);
      const agree = shots.filter(s => (s.got.length ? s.got[0].part : null) === (s.pred ? s.pred.part : null)).length;
      const delay = got.length === calls.length ? stats(got.map((g, i) => g.w - calls[i].w)) : { n: 0 };
      ok(got.length === calls.length && agree === shots.length, `${map} lag ${L} ms ${st}: A registered ${calls.length} hits of ${shots.length} shots (as its rays say: ${pct(agree, shots.length)}), B took ${got.length}; hit to damage ms ${fmt(delay, 0)}`);
      row({ part: 'lag', map, L, st, shots: shots.length, hits: calls.length, got: got.length, agree, delay });
    }
  }
  await B.eval('window.__LAG = 0; __HC.god = false');
}

/* ================================================================ frag: grenade damage by distance */
async function frag(map, lanes) {
  console.log(`\n-- frag: A's grenade at its feet, B at a measured distance (${map})`);
  const lane = lanes[10] || lanes[25] || lanes[5]; if (!lane) return;
  await A.eval('__HC.god = true'); await B.eval('__HC.god = true');
  for (const d of [1.5, 3, 4.5, 6, 7, 8.5, 2.5, 5.5]) {
    if (!await readyToShoot()) continue;
    await A.until('!/0/.test((document.querySelector(".mp-frag span") || {}).textContent || "") || true', 100);
    if (!await placePair(lane.a, along(lane, d))) continue;
    const e0 = await A.eval('__HC.expl.length'), d0 = await B.eval('__HC.dmg.length'), a0 = await A.eval('__HC.dmg.length');
    // straight down at the feet, a short hold of F (the throw), the fuse runs 3.6 s
    await A.eval(`__HC.track = { at: 'point', p: [${lane.a[0] + lane.dx * .4}, ${lane.a[1] - 5}, ${lane.a[2] + lane.dz * .4}] }`); await sleep(250);
    await press(A, (await A.eval("__SALTLINE_KB.code('frag')")) || 'KeyF', { frames: 4 }); await A.eval('__HC.track = null');
    const boomed = await A.until(`__HC.expl.length > ${e0}`, 7000);
    await sleep(1200);
    if (!boomed) { info(`${d} m: no grenade went off (none left?)`); await sleep(15000); continue; }
    const ex = (await A.eval(`__HC.expl.slice(${e0})`))[0], got = await B.eval(`__HC.dmg.slice(${d0})`), self = await A.eval(`__HC.dmg.slice(${a0})`);
    const src = [ex.pos[0], ex.pos[1] + .2, ex.pos[2]], R = ex.R, dist = R ? Math.hypot(R[0] - src[0], R[1] + 1 - R[3] * .4 - src[1], R[2] - src[2]) : -1;
    const want = dist >= 0 && dist < 7.5 ? Math.max(1, Math.min(150, Math.round(150 * (1 - dist / 7.5)))) : 0;
    const took = got.reduce((a, x) => a + x.a, 0);
    const ds = Math.hypot(ex.me[0] - src[0], ex.me[1] + 1 - src[1], ex.me[2] - src[2]), wantSelf = ds < 7.5 ? 150 * (1 - ds / 7.5) : 0;
    ok(Math.abs(took - want) <= 1 && got.length <= 1, `${map} frag: B ${dist.toFixed(2)} m from the blast took ${took} (150 x (1 - d / 7.5) = ${want}); A, ${ds.toFixed(2)} m from it, took ${self.map(x => x.a.toFixed(1)).join("+") || "nothing"} (the formula: ${wantSelf.toFixed(1)})`);
    row({ part: 'frag', map, d, dist, took, want, self: self.map(x => x.a) });
  }
  await A.eval('__HC.god = false'); await B.eval('__HC.god = false');
}

/* ================================================================ barrel: a red barrel shot by A, B nearby (each page works out its own player's damage) */
async function barrel(map) {
  console.log(`\n-- barrel: explosive barrels (${map})`);
  await A.eval('__HC.god = true'); await B.eval('__HC.god = true');
  const spots = await A.eval(`(() => { const ph = __G.physics, out = [];
    for (const it of (__G.explosives && __G.explosives.items) || []) { if (!it.alive) continue; const p = it.pos;
      for (let k = 0; k < 16; k++) { const a = k * Math.PI / 8, dx = Math.sin(a), dz = Math.cos(a);
        const gy = (x, z) => ph.groundHeight(x, z, p.y + 1.2), g0 = gy(p.x + dx * 1.5, p.z + dz * 1.5);   // the floor round the barrel (its own position may be its middle)
        const ok = d => { const x = p.x + dx * d, z = p.z + dz * d; try { return ph.nav.isWalkable(x, z) && Math.abs(gy(x, z) - g0) < .3 && ph.lineOfSight(new __G.THREE.Vector3(p.x + dx * Math.sign(d) * .6, g0 + .7, p.z + dz * Math.sign(d) * .6), new __G.THREE.Vector3(x, g0 + 1, z)); } catch { return false; } };
        if (ok(1.5) && ok(3) && ok(5) && ok(-4)) { out.push({ kind: it.kind, p: [p.x, p.y, p.z], g0, dx, dz }); break; } } }
    return out; })()`);
  info(`${spots.length} barrels with room round them`);
  const ds = [1.5, 3, 5, 2.2, 4];
  for (let i = 0; i < Math.min(spots.length, ds.length); i++) {
    if (!await readyToShoot()) continue;
    const s = spots[i], d = ds[i], bp = [s.p[0] + s.dx * d, s.g0, s.p[2] + s.dz * d], ap = [s.p[0] - s.dx * 4, s.g0, s.p[2] - s.dz * 4];
    await placePair(ap, bp);
    const e0 = await B.eval('__HC.expl.length'), d0 = await B.eval('__HC.dmg.length');
    // shots at the barrel until it is lit (once it is gone a ray would carry on to whoever stands behind it)
    for (let k = 0; k < 4; k++) { const lit = await A.eval(`(() => { const it = __G.explosives.items.find(i => Math.hypot(i.pos.x - ${s.p[0]}, i.pos.z - ${s.p[2]}) < .05); return !it || !it.alive || it.hp <= 0 || it.fuse >= 0; })()`); if (lit) break; await A.eval(`(async () => { await new Promise(r => requestAnimationFrame(r)); return __HC.ray(${s.p[0]}, ${s.g0 + .5}, ${s.p[2]}, { damage: 26, range: 300 }); })()`); await sleep(120); }
    const boomed = await B.until(`__HC.expl.length > ${e0}`, 6000); await sleep(2500);
    if (!boomed) { info(`barrel ${i}: did not go off on B's page (set off already by a neighbour?)`); continue; }
    // every blast on B's page in that time (a barrel can set off its neighbours), each worked out the way the game does for its own player
    const exs = await B.eval(`__HC.expl.slice(${e0})`), got = await B.eval(`__HC.dmg.slice(${d0})`);
    const wants = exs.map(ex => { const l = Math.hypot(ex.me[0] - ex.pos[0], ex.me[1] + 1 - ex.pos[1], ex.me[2] - ex.pos[2]), spec = ex.size > 2 ? [210, 7.5] : [170, 6.5]; return { l: +l.toFixed(2), want: l < spec[1] ? +(spec[0] * .5 * (1 - l / spec[1])).toFixed(1) : 0 }; });
    const took = got.map(x => +x.a.toFixed(1)), inReach = wants.filter(w => w.want > 0).map(w => w.want), srt = a => [...a].sort((x, y) => x - y);
    const match = took.length === inReach.length && srt(took).every((a, j) => Math.abs(a - srt(inReach)[j]) < .5);
    ok(match, `${map} ${s.kind}, B ${wants[0].l} m from it: ${exs.length} blast(s) on B's page at ${wants.map(w => w.l + ' m').join(', ')}; B took ${took.join(' + ') || 'nothing'} (0.5 x damage x (1 - d / radius) for each in reach: ${inReach.join(' + ') || 'nothing'})`);
    row({ part: 'barrel', map, kind: s.kind, wants, took });
  }
  await A.eval('__HC.god = false'); await B.eval('__HC.god = false');
}

/* ================================================================ cpu: the same shots from a slower machine */
async function cpu(map, lanes) {
  console.log(`\n-- cpu: A slowed down with CPU throttling (${map})`);
  await B.eval('__HC.god = true');
  const D = lanes[25] ? 25 : lanes[10] ? 10 : +Object.keys(lanes)[0];
  for (const rate of [1, 4]) {
    await knifeOut(false); await A.send('Emulation.setCPUThrottlingRate', { rate }); await sleep(4000);
    const fps = await A.eval('__HC.fps()', 60000);
    // the rifle's rate: Enter held for a whole magazine at the sky
    await equip('rifle'); await full('rifle');
    const p = await A.eval(`(() => { const P = __G.player; return [P.eye.x - Math.sin(P.yaw) * 200, P.eye.y + 60, P.eye.z - Math.cos(P.yaw) * 200]; })()`);
    await A.eval(`__HC.track = { at: 'point', p: ${JSON.stringify(p)} }`); await sleep(500);
    const s0 = await A.eval('__HC.shots.length'), g0 = await A.eval('__G.time.t'), t0 = Date.now();
    await A.keyDown('Enter'); await A.until('__G.weapon.ammo === 0', 120000); await A.keyUp('Enter');
    const wall = (Date.now() - t0) / 1000, gameT = (await A.eval('__G.time.t')) - g0;
    const shots = await A.eval(`__HC.shots.slice(${s0})`), iv = shots.slice(1).map((s, i) => s.t - shots[i].t), rpm = iv.length ? 60000 / stats(iv).mean : 0;
    await A.eval('__HC.track = null');
    // hit registration from the slow page
    let agree = 0, n = 0, reg = 0;
    if (await readyToShoot() && await placeBoth(lanes, D)) {
      const q0 = await A.eval('__HC.shots.length'); await sights(A, true); await sleep(800);
      for (let i = 0; i < 10; i++) { await A.eval(`__HC.track = { at: '${i % 2 ? 'chest' : 'head'}' }`); await sleep(300); await fireTap(60); await sleep(300); }
      await sights(A, false); await A.eval('__HC.track = null');
      const ss = await A.eval(`__HC.shots.slice(${q0})`); n = ss.length; reg = ss.filter(s => s.got.length).length; agree = ss.filter(s => (s.got.length ? s.got[0].part : null) === (s.pred ? s.pred.part : null)).length;
    }
    info(`CPU x${rate}: ${fps.toFixed(1)} fps; rifle ${rpm.toFixed(0)} rpm (720), ${shots.length} shots in ${wall.toFixed(2)} s of real time and ${gameT.toFixed(2)} s of game time; aimed shots: ${reg}/${n} hits, registered as their rays say ${agree}/${n}`);
    ok(agree === n, `${map} CPU x${rate}: hits register as the rays say (${pct(agree, n)})`);
    row({ part: 'cpu', map, rate, fps, rpm, wall, gameT, n, reg, agree });
  }
  await A.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await B.eval('__HC.god = false');
}

/* ================================================================ break: shots in the ten seconds between rounds */
// Both pages' clocks are moved by the same amount to three seconds before the break (as score-check reaches a new round).
async function brk(map, lanes) {
  console.log(`\n-- break: shots between rounds (${map})`);
  const D = lanes[10] ? 10 : +Object.keys(lanes)[0];
  await B.eval('__HC.god = true');
  if (!await readyToShoot() || !await placeBoth(lanes, D)) return;
  // each page's own clock (it follows the room's, as of its hello) is moved to the same moment: three seconds before the break
  const at = Date.now() + 1500;
  await Promise.all([A, B].map(T => T.eval(`(() => { const o = Date.now, n = o() + (${at} - (performance.timeOrigin + performance.now())), d = (${ROUND - 3000}) - n % ${CYCLE} + (n % ${CYCLE} > ${ROUND - 3000} ? ${CYCLE} : 0); Date.now = () => o() + d; return d; })()`)));
  await A.until(`Date.now() % ${CYCLE} >= ${ROUND} + 500`, 20000);
  const st = await Promise.all([A.eval('({ prot: __HC.box().prot, hittable: __HC.box().hittable, inv: __G.player.invulnerable })'), B.eval('({ inv: __G.player.invulnerable, enabled: __G.player.enabled })')]);
  const c0 = await A.eval('__HC.calls.length'), d0 = await B.eval('__HC.dmg.length');
  const res = await A.eval(`${GEOM_SHOTS}(4, ['head', 'body'])`, 60000);
  await sleep(1500);
  const hits = (await A.eval(`__HC.calls.slice(${c0})`)).filter(c => c.part).length, got = (await B.eval(`__HC.dmg.slice(${d0})`)).length;
  info(`break rays: what the game's own ray tests said for each (pred), and what each met: ${JSON.stringify((res || []).map(r => [r.kind, r.pred, r.surface, r.got]))}; both clocks in the break: ${JSON.stringify(await Promise.all([A, B].map(T => T.eval(`Date.now() % ${CYCLE} >= ${ROUND}`))))}`);
  ok(hits === 0 && got === 0, `${map}: in the break, ${res ? res.length : 0} rays at B register ${hits} hits, B takes ${got} (A sees B ${JSON.stringify(st[0])}, B ${JSON.stringify(st[1])})`);
  await A.until(`Date.now() % ${CYCLE} < 5000`, 15000); await sleep(3000);
  await B.eval('__HC.god = false');
}

/* ================================================================ probe: what the harness can see */
async function probe() {
  await enter(MAPS[0]);
  for (const T of [A, B]) {
    const r = await T.eval(`(() => { const P = __G.player, b = __HC.box(); return { pos: [P.pos.x, P.pos.y, P.pos.z], eye: [P.eye.x, P.eye.y, P.eye.z], yaw: P.yaw, inv: P.invulnerable, alive: __SALTLINE_MATCH.alive, state: __G.game.state, gun: __G.weapon.current, ammo: __G.weapon.ammo, spread: __G.weapon.spread, box: b, fps: __HC.fps(), lock: !!document.pointerLockElement, me: __HC.me() }; })()`);
    info(`${T.name}: ${JSON.stringify(r)}`);
  }
  info('GL: ' + await A.eval(`(() => { const gl = __G.renderer.getContext(), x = gl.getExtension('WEBGL_debug_renderer_info'); return x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); })()`));
  await sleep(5000);
  info(`frame rate after 5 s: A ${(await A.eval('__HC.fps()')).toFixed(1)} fps, B ${(await B.eval('__HC.fps()')).toFixed(1)} fps`);
}

/* ================================================================ run */
try {
  if (part('probe')) await probe();
  // the per-map parts on every map; the rest on the first map (barrels where the map has them)
  const once = ['damage', 'guns', 'knife', 'net', 'lag', 'frag', 'cpu', 'fire', 'break'];
  for (const map of MAPS) {
    const run = [...['geom', 'states'], ...(map === MAPS[0] ? once : []), 'barrel'].filter(part);
    if (!run.length) continue;
    if (run.length === 1 && run[0] === 'barrel' && !['colosseum', 'area51', 'terminal'].includes(map)) continue;
    if (!await enter(map)) continue;
    const lane = await findLane(map); if (!lane) continue;
    for (const p of run) {
      try {
        if (p === 'geom') await geom(map, lane);
        if (p === 'states') await states(map, lane);
        if (p === 'damage') await damage(map, lane);
        if (p === 'guns') await guns(map);
        if (p === 'knife') await knife(map);
        if (p === 'net') await net(map, lane);
        if (p === 'lag') await lag(map, lane);
        if (p === 'frag') await frag(map, lane);
        if (p === 'cpu') await cpu(map, lane);
        if (p === 'fire') await fire(map);
        if (p === 'break') await brk(map, lane);
        if (p === 'barrel' && await A.eval('((__G.explosives && __G.explosives.items) || []).length')) await barrel(map);
      } catch (e) { console.error(`${p} on ${map}:`, e); failed++; }
    }
    const grid = [...A.logs, ...B.logs].filter(l => /\[maram\]|grid physics disagreed/.test(l));
    if (map === 'maram') ok(!grid.some(l => /disagreed/.test(l)), `maram: the grid physics agreed with the game's own (${grid.length} [maram] lines: ${JSON.stringify(grid.slice(0, 3))})`);
    const quality = [...A.logs, ...B.logs].filter(l => /dropping quality/.test(l));
    if (quality.length) info(`auto quality drops during ${map}: ${quality.length}`);
  }
} catch (e) { console.error(e); failed++; }
const errs = [...new Set([...A.errors, ...B.errors])];
ok(!errs.length, 'the pages threw nothing' + (errs.length ? ':\n  ' + errs.slice(0, 10).join('\n  ') : ''));
done();
