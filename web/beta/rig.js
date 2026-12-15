// The third-person soldier in the real game. boot.js imports this once the game is up and calls start(G).
// Each frame, inside the game's own render.frame (wrapped, as the maps' smoothEye wraps it): read the game's state, aim
// the spine where the game's eye ray hits, run the playground's body (rig-body.js), move the game's camera behind the
// shoulder for this drawing only (rig-cam.js), hide the first-person gun and arms (their own pass, layer 1) unless aiming
// down the sights, draw, then put the camera and the gun pass back exactly as the game had them.
import { makeBody } from './rig-body.js';
import { makeCam } from './rig-cam.js';
import { makeGameState as ownState, readVault } from './rig-state.js';
import { installProne } from './rig-prone.js';
import { makeFpArm } from './rig-fp.js';
import { makeHelmet } from './rig-helmet.js';
import { makeRemotes } from './rig-remote.js';

export async function start(G) {
  const T = G.THREE, P = G.player;
  const t0 = performance.now();
  const B = await makeBody(T, G);
  const cam = makeCam(T, G, B);
  const R = { mode: 'tp', state: ownState(G), stateSrc: 'rig-state.js (own, from G)', ready: false,
    frames: [], rigMs: [], lastRaf: 0, err: null };
  window.__TPP = Object.assign(R, { B, cam, st: B.st, G, view: { p: new T.Vector3(), q: new T.Quaternion(), fp: false } });
  B.setVisible(false);
  // lying down: Z (the game has no prone; rig-prone.js adds it through the game's input, eye and crouch numbers)
  try { R.prone = installProne(G, B, R); } catch (e) { console.error('[tpp] prone: ' + (e.stack || e)); }
  // first person: the new character's arm on the game's knife (rig-fp.js); the game's own arm if it cannot be made
  try { R.fp = makeFpArm(T, G, B); } catch (e) { console.warn('[tpp] first-person arm: ' + (e.stack || e)); }
  // the helmet in the player's colour, the team's in Team deathmatch (rig-helmet.js)
  try { R.helmet = makeHelmet(T, B); } catch (e) { console.warn('[tpp] helmet: ' + (e.stack || e)); }
  // made before it is first shown, so its programs are not built in the middle of play
  try { await Promise.all([G.renderer.compileAsync(B.body, G.camera, G.scene), G.renderer.compileAsync(B.gunRoot, G.camera, G.scene)]); } catch (e) { console.warn('[tpp] compile: ' + e); }
  console.log('[tpp] soldier ready in ' + Math.round(performance.now() - t0) + ' ms');
  R.ready = true;
  // every other player in the match as the new soldier, with hits on that body (rig-remote.js; Beta matches hold only Beta players)
  try { R.remotes = makeRemotes(T, G); } catch (e) { console.error('[beta] other players: ' + (e.stack || e)); }

  // gamestate.js, the fuller state reader: used as soon as it is there (rig-state.js until then, or if it fails)
  const exists = async f => { try { const r = await fetch('/beta/' + f, { method: 'HEAD', cache: 'no-store' }); return r.ok; } catch { return false; } };
  const poll = async () => {
    if (R.stateSrc.startsWith('rig-state') && await exists('gamestate.js')) {
      try {
        const m = await import('/beta/gamestate.js');
        const gs = m.makeGameState(G), probe = gs.read();
        if (!probe || !probe.pos || !Array.isArray(probe.events)) throw new Error('read() gave no state');
        const old = R.state; R.state = wrapState(gs); if (old.stop) old.stop();
        R.stateSrc = 'tpp/gamestate.js'; console.log('[tpp] state from tpp/gamestate.js');
      } catch (e) { R.stateSrc = 'rig-state.js (gamestate.js failed: ' + e.message + ')'; console.warn('[tpp] gamestate.js: ' + e); }
    }
    if (R.stateSrc.startsWith('rig-state')) setTimeout(poll, 5000);
  };
  poll();
  // gamestate.js's state, with the vault filled from web/vault.js where it leaves out what the fit needs (hA, h, seq)
  let vPrev = P.pos.clone();
  function wrapState(gs) {
    return { read() {
      const s = gs.read();
      if (s.vault && (s.vault.hA == null || s.vault.h == null || s.vault.seq == null)) {
        const v = readVault(G, R._v, vPrev, null); if (v) { R._v = v; s.vault = Object.assign({}, s.vault, v, { t: v.t }); }
      } else if (!s.vault) R._v = null;
      vPrev.copy(P.pos);
      return s;
    } };
  }

  // in a match, alive or down; not on the title, the menus' fly-over or the intro
  // (down, the game switches the player off: the body and the camera stay on him while the death plays)
  const live = s => { const st = G.game && G.game.state; return (st === 'playing' || st === 'paused' || st === 'dead') && (P.enabled !== false || !s.alive); };
  const frameG = G.render.frame, hidden = [];
  // every drawing goes through here: in first person our arm stands in for the game's (rig-fp.js), for that frame only
  const frame0 = { apply(self, args) { let fpOn = false; try { fpOn = !!(R.fp && R.fp.before()); } catch (e) { if (!R.fpErr) console.error('[tpp] first-person arm: ' + (e.stack || e)); R.fpErr = e; if (R.fp) R.fp.off = true; }
    try { return frameG.apply(self, args); } finally { if (fpOn) R.fp.after(); } } };
  G.render.frame = function (dt) {
    const now = performance.now(); if (R.lastRaf) { R.frames.push(now - R.lastRaf); if (R.frames.length > 1200) R.frames.shift(); } R.lastRaf = now;
    let s = null;
    try { s = R.state.read(); } catch (e) { if (!R.err) console.error('[tpp] state: ' + (e.stack || e)); R.err = e; }   // every frame, first person too
    if (R.remotes) try { R.remotes.frame(s && s.updated !== false ? Math.min(0.1, Math.max(0, s.dt || 0)) : 0); } catch (e) { if (!R.remErr) console.error('[beta] other players: ' + (e.stack || e)); R.remErr = e; }
    if (R.mode === 'off') { B.setVisible(false); return frame0.apply(this, arguments); }
    if (!s || !live(s)) { B.setVisible(false); return frame0.apply(this, arguments); }
    const vc = G.render.viewCamera || G.viewCamera, mask = vc ? vc.layers.mask : 0;
    let placed = false; hidden.length = 0;
    try {
      const ddt = s.updated === false ? 0 : Math.min(0.05, Math.max(0, s.dt || 0));   // a frame the game did not run (paused): the pose holds
      cam.aim(ddt || 1 / 60);
      if (R.mode === 'tp' && !R.freeze) { B.drive(s, ddt); B.tick(ddt); }   // freeze: for the checks, the pose held where it is
      // (15 Dec, his call: "remove the tpp feature now". Beta plays in first person, the game's own camera, with the new
      // soldier's arms (rig-fp.js); the body is still driven, for lying down (rig-prone.js reads its eye and heading).
      // __TPP.thirdPerson = true brings the camera behind the shoulder back, for the rig's own checks only)
      const tp = R.thirdPerson && !(window.__SALTLINE_MATCH && window.__SALTLINE_MATCH.live);   // (never in an online match: a camera behind the shoulder sees round corners)
      const v = tp ? cam.place(s, ddt || 1 / 60) : { fp: true, near: false }; placed = !!tp;
      R.view.p.copy(G.camera.position); R.view.q.copy(G.camera.quaternion); R.view.fp = v.fp;   // what this frame is drawn from (for the checks)
      B.setVisible(R.mode === 'tp' && R.ready && !v.fp && !v.near);
      if (!v.fp && vc) vc.layers.mask = 0;   // the first-person gun, arms and vault hands are not drawn
      // nor what hangs on the game's camera in the world's own layer (the vault's first-person hands carry five such meshes
      // on their bones: drawn from behind the shoulder they filled the view)
      if (!v.fp) G.camera.traverse(o => { if (o !== G.camera && o.visible && (o.layers.mask & 1) && (o.isMesh || o.isPoints || o.isLine || o.isSprite)) { o.visible = false; hidden.push(o); } });
    } catch (e) { if (!R.err) console.error('[tpp] rig: ' + (e.stack || e)); R.err = e; R.errs = (R.errs || 0) + 1; B.setVisible(false); if (placed) { cam.restore(); placed = false; } if (vc) vc.layers.mask = mask; for (const o of hidden) o.visible = true; hidden.length = 0; }   // a frame the rig fails is drawn as the game's own
    R.rigMs.push(performance.now() - now); if (R.rigMs.length > 1200) R.rigMs.shift();
    try { return frame0.apply(this, arguments); }
    finally { if (vc) vc.layers.mask = mask; if (placed) cam.restore(); for (const o of hidden) o.visible = true; hidden.length = 0; }
  };
  // for the checks: the last n frames' intervals and the rig's own time, p50 / p95 / max (ms)
  R.stats = (n = 600) => {
    const q = (a, p) => { const b = a.slice(-n).sort((x, y) => x - y); return b.length ? +b[Math.min(b.length - 1, Math.floor(p * b.length))].toFixed(2) : null; };
    return { frames: Math.min(n, R.frames.length), frame: { p50: q(R.frames, 0.5), p95: q(R.frames, 0.95), max: q(R.frames, 1) }, rig: { p50: q(R.rigMs, 0.5), p95: q(R.rigMs, 0.95), max: q(R.rigMs, 1) } };
  };
  return R;
}
