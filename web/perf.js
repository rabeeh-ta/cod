/* Saltline: what the game does to stay smooth that it did not do on its own. The hooks in scripts/perf-hooks.mjs call in here.

   Warm-up. A graphics card draws nothing it has not first been given a program (a shader) for, and three.js makes each
   program the first time something needs it: the first shot, the knife, a grenade, another gun, another player
   walking into view. Making one stops the game for a moment, from a tenth of a second on a fast Mac to most of a
   second in Chrome on Windows (Valle Morta measured up to 0.8 s with ANGLE on Direct3D 11). The same goes for
   pictures, which are copied to the card the first time they are drawn.

   So while the loading screen is up, everything the match can show is prepared once, out of sight: a program for
   every material, made for the lights of the pass that draws it (the world's, and the gun's for what is on the gun's
   layer), in parallel where the browser can; every picture copied; then one frame drawn into a small hidden target
   with every hidden thing shown and nothing left out for being off screen, so the shadow programs and the vertex
   buffers are made too. Then everything goes back as it was.

   This is how Valle Morta does it (github.com/Leonxlnx/valle-morta, src/engine/engine.js, prewarm).

     window.__SALTLINE_PERF.warm(renderer, scene, camera, gunCamera)   awaited by the game while it loads; replaces its own compile
     window.__SALTLINE_PERF.warmGun(renderer, scene, gunCamera)        the gun's programs with a map's indoor sky lighting
     window.__SALTLINE_PERF.gunPass(renderer, scene, gunCamera)        draws the gun pass (see below) */
(() => {
  'use strict';
  const log = (...a) => console.info('[perf]', ...a);

  /* The gun's own pass. The game draws the world, then the gun and arms over it with a second camera, both from the one
     scene. The two passes see different lights (the gun has a light of its own), and three.js keeps one list of lights
     per scene: each time the list changed it worked out every lit material's program again, twice a frame, on every
     map (measured: 100 to 128 materials a frame on the harbour, the Colosseum and Area 51). So the gun pass is drawn
     through a stand-in scene that holds the same things, and three.js keeps a second list for it. The stand-in copies
     what the renderer reads from a scene (the sky lighting, the fog) each time, after the game has set them for the gun.
     It does not update the positions again: the world pass has just done that for everything, the gun included. */
  const standIns = new WeakMap();
  function standIn(scene) {
    let s = standIns.get(scene);
    if (!s) { s = new scene.constructor(); s.name = 'gun-pass'; s.matrixAutoUpdate = false; s.matrixWorldAutoUpdate = false; standIns.set(scene, s); }
    s.children = scene.children;
    s.environment = scene.environment; s.environmentIntensity = scene.environmentIntensity; s.environmentRotation = scene.environmentRotation;
    s.background = scene.background; s.backgroundIntensity = scene.backgroundIntensity; s.backgroundBlurriness = scene.backgroundBlurriness; s.backgroundRotation = scene.backgroundRotation;
    s.fog = scene.fog; s.overrideMaterial = scene.overrideMaterial;
    return s;
  }
  function gunPass(renderer, scene, camera) { renderer.render(standIn(scene), camera); }

  const drawn = o => o.isMesh || o.isPoints || o.isLine || o.isSprite;
  // a list of things for renderer.compile, which asks only to walk them
  const part = list => ({ traverse(f) { for (const o of list) f(o); }, traverseVisible() { /* no lights of its own */ } });
  const gunCam = camera => (camera && camera !== (window.__G && window.__G.camera) ? null : window.__G && window.__G.viewCamera) || null;

  /* Programs for the gun pass only: what is on the gun's layer, with the gun's lights and the sky lighting the scene has
     now. The game calls this once more with the indoor sky lighting, where a map has one, and puts its own sky lighting
     back as soon as this returns: the programs are made before it returns, and the promise only waits for the browser
     to finish them. */
  function warmGun(renderer, scene, camera) {
    const list = []; scene.traverse(o => { if (drawn(o) && o.material && o.layers.test(camera.layers)) list.push(o); });
    if (!list.length) return null;
    const stand = standIn(scene);
    try { return renderer.compileAsync(part(list), camera, stand).catch(() => null); } catch (e) { return null; }
  }

  /* A map may build the quality into a shader as a constant (Area 51's yard and desert: one program per quality, keyed
     'a51-yard-q0' to 'q3'), so the first change of quality, the automatic drop included, would make those programs in
     the middle of a match. Such a material reads the quality from a uniform it shares, named ...Q, holding 0 (low) to 3
     (ultra), and its customProgramCacheKey changes with that value. Each one found is made at every other quality too,
     then once more at its own, which puts back the program it draws with. */
  async function qualities(renderer, list, camera, scene) {
    const found = new Map();
    for (const o of list) for (const m of [].concat(o.material)) {
      const u = m && renderer.properties.get(m).uniforms;
      if (!u || m.customProgramCacheKey === Object.getPrototypeOf(m).customProgramCacheKey) continue;
      for (const k in u) {
        const x = u[k];
        if (!/Q$/.test(k) || !x || ![0, 1, 2, 3].includes(x.value)) continue;
        const was = x.value, key = m.customProgramCacheKey(); x.value = (was + 1) % 4;
        const other = m.customProgramCacheKey(); x.value = was;
        if (other !== key) { if (!found.has(x)) found.set(x, new Set()); found.get(x).add(o); }
      }
    }
    const jobs = [];
    for (const [x, objs] of found) {
      const was = x.value, some = part([...objs]);
      try { for (const v of [0, 1, 2, 3]) if (v !== was) { x.value = v; jobs.push(renderer.compileAsync(some, camera, scene).catch(() => null)); } }
      finally { x.value = was; renderer.compile(some, camera, scene); }
    }
    await Promise.all(jobs);
  }

  /* The game's post chain (its volumetric light, shade and the rest) builds the quality's step counts into two of its
     programs. post() is handed the chain and the quality presets when the renderer starts; postBelow() makes those
     programs for every quality below the one in use (an automatic drop only goes down), by setting each quality for a
     moment, asking the chain to apply it, and making its passes' programs; then it puts the quality back and makes
     them once more, which puts back the programs the chain draws with. A quality chosen higher in Settings still makes
     its programs then, on the pause screen. */
  let chain = null; const QUALITIES = ['low', 'medium', 'high', 'ultra'];
  function post(fe, presets) { chain = { fe, presets }; }
  async function postBelow(renderer) {
    const G = window.__G, T = G && G.THREE, fe = chain && chain.fe;
    if (!fe || !T || !Array.isArray(fe.materials) || !fe.quad || !fe.fsCam || typeof fe.applyQuality !== 'function' || !G.quality) return;
    const keep = G.quality, below = QUALITIES.slice(0, QUALITIES.indexOf(keep.name)).filter(k => chain.presets && chain.presets[k]);
    if (!below.length) return;
    const quads = part(fe.materials.filter(m => m && m.isMaterial).map(m => new T.Mesh(fe.quad.geometry, m))), empty = new T.Scene(), jobs = [];
    try { for (const k of below) { G.quality = { ...chain.presets[k] }; fe.applyQuality(); jobs.push(renderer.compileAsync(quads, fe.fsCam, empty).catch(() => null)); } }
    finally { G.quality = keep; fe.applyQuality(); renderer.compile(quads, fe.fsCam, empty); }
    await Promise.all(jobs);
  }

  async function warm(renderer, scene, camera, viewCamera) {
    const G = window.__G || {}, THREE = G.THREE, t0 = performance.now(), before = renderer.info.programs ? renderer.info.programs.length : 0;
    const gun = viewCamera || gunCam(camera), gunMask = gun ? gun.layers.mask : 0, stand = gun ? standIn(scene) : null;
    const all = [], onGun = [], textures = new Set();
    const addTex = v => { if (v && v.isTexture && !v.isRenderTargetTexture) textures.add(v); };
    scene.traverse(o => {
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) { for (const k in m) addTex(m[k]); if (m.uniforms) for (const k in m.uniforms) addTex(m.uniforms[k] && m.uniforms[k].value); }
      if (drawn(o) && o.material) { all.push(o); if (o.layers.mask & gunMask) onGun.push(o); }
    });
    // A program is made for where it is drawn: the game draws into its own picture, never straight to the screen (unless
    // its plain fallback is on), and a program made for the screen is a different one. So with no picture set, a small one
    // stands in for the game's while the programs are made.
    const keepTarget = renderer.getRenderTarget(), plain = !!(G.render && G.render.advanced === false);
    let target = null;
    if (!keepTarget && !plain && THREE) target = new THREE.WebGLRenderTarget(64, 64, { type: THREE.HalfFloatType });
    const hidden = [], culled = [], quiet = [], mask = camera.layers.mask;
    try {
      if (target) renderer.setRenderTarget(target);
      for (const t of textures) { if (t.image || t.isDataTexture || t.isDataArrayTexture || t.isCompressedTexture) { try { renderer.initTexture(t); } catch (e) { /* uploaded when first drawn */ } } }
      // A program is also made for a number of lights, and each pass has its own: the world's (the sun and the flash
      // lights) and the gun's (those and the gun's own). Every material gets the world's, the gun's included, because
      // a gun on the ground or in another player's hands is drawn in the world with the same materials; what is on the
      // gun's layer gets the gun's as well. Both sets are started before waiting for either. Nothing has to be shown
      // for this, so a match already on screen is not disturbed while the browser works.
      const jobs = [renderer.compileAsync(part(all), camera, scene)];
      if (stand && onGun.length) jobs.push(renderer.compileAsync(part(onGun), gun, stand));
      try { await Promise.all(jobs); } catch (e) { renderer.compile(part(all), camera, scene); if (stand && onGun.length) renderer.compile(part(onGun), gun, stand); }
      try { await qualities(renderer, all, camera, scene); } catch (e) { console.warn('[perf] quality variants: ' + e); }
      try { await postBelow(renderer); } catch (e) { console.warn('[perf] post chain: ' + e); }
      // Then one frame, drawn where nobody sees it, the way the game draws: the world, then the gun. Every hidden thing is
      // shown for it and nothing is left out for being off screen, so the pictures are copied to the card, the vertex
      // buffers made, and the shadow programs with them. The lights stay exactly as they are in play (a light that is
      // off, or inside something hidden, stays off), or this frame would make programs for the wrong number of lights.
      if (keepTarget || target) {
        const seen = o => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; }, litBefore = new Set();
        scene.traverse(o => { if (o.isLight && seen(o)) litBefore.add(o); });
        scene.traverse(o => {
          if (!o.visible && !o.isLight) { hidden.push(o); o.visible = true; }
          if (drawn(o) && o.frustumCulled) { culled.push(o); o.frustumCulled = false; }
        });
        scene.traverse(o => { if (o.isLight && o.visible && !litBefore.has(o)) { quiet.push(o); o.visible = false; } });
        // the world camera also draws the layers no camera has switched on yet (a map may switch one on later), as long as
        // that brings no other light with it
        const wide = (mask | ~gunMask) >>> 0; let sameLights = true;
        scene.traverse(o => { if (o.isLight && o.visible && ((o.layers.mask & wide) !== 0) !== ((o.layers.mask & mask) !== 0)) sameLights = false; });
        if (sameLights) camera.layers.mask = wide;
        renderer.setRenderTarget(keepTarget || target);
        renderer.shadowMap.needsUpdate = true;
        renderer.render(scene, camera);
        if (stand) renderer.render(standIn(scene), gun);
      }
    } finally {
      for (const o of hidden) o.visible = false;
      for (const o of quiet) o.visible = true;
      for (const o of culled) o.frustumCulled = true;
      camera.layers.mask = mask;
      renderer.setRenderTarget(keepTarget);
      renderer.shadowMap.needsUpdate = true;                       // the next real frame draws the shadows again, without the hidden things
      if (target) target.dispose();
    }
    const after = renderer.info.programs ? renderer.info.programs.length : 0;
    log(`warm-up: ${after - before} programs made, ${textures.size} pictures, ${hidden.length} hidden things shown once, ${Math.round(performance.now() - t0)} ms`);
  }

  /* The second warm-up, when the multiplayer layer starts (the title screen is up): what only a fight makes. One figure
     of another player, with every gun it can carry and the glow it wears while protected; your own knife-hand (made
     by makeFigure too); a thrown grenade; and one of each effect, made forty metres under the ground: muzzle flash,
     tracer, shell case, bullet holes and splinters on every kind of surface, a grenade's blast. Everything is drawn
     once with the rest, then the figure is taken away and the effects cleared. makeFigure returns a function that
     removes the figure. */
  async function match(G, makeFigure) {
    const T = G.THREE, fx = G.fx, at = new T.Vector3(0, -40, 0), up = new T.Vector3(0, 1, 0), dir = new T.Vector3(0, 0, -1);
    let remove = null, alike = null;
    try { remove = makeFigure(); } catch (e) { console.error('[perf] figure: ' + e); }
    try { alike = lookAlikes(T, at); G.scene.add(alike.group); } catch (e) { alike = null; }
    // a thrown grenade, as the game makes the first one (fragMesh): a ball in the game's own gunmetal
    try { if (alike && G.mats) alike.group.add(new T.Mesh(alike.ball, G.mats.get('gunmetal', { triplanar: true }))); } catch (e) { /* drawn when first thrown */ }
    const tryFx = f => { try { f(); } catch (e) { /* this game has no such effect */ } };
    if (fx) {
      tryFx(() => fx.muzzleFlash(at, dir, { scale: 1 }));
      tryFx(() => fx.tracer(at, at.clone().addScaledVector(dir, 5)));
      tryFx(() => fx.shell(at, up));
      for (const s of ['concrete', 'metal', 'wood', 'glass', 'dirt']) tryFx(() => fx.impact(at, up, s, dir, false));
      tryFx(() => fx.impact(at, up, 'enemy', dir, true));
      for (const k of ['bullet_concrete', 'bullet_metal', 'bullet_wood', 'bullet_glass']) tryFx(() => fx.decal(at, up, k, dir));
      tryFx(() => fx.debris(at, { count: 2, color: 0x303030, size: 0.05, speed: 1, spread: 1 }));
      tryFx(() => fx.explosion(at, 1.4));
    }
    try { await warm(G.renderer, G.scene, G.camera, G.viewCamera); }
    finally {
      if (remove) { try { remove(); } catch { /* fine */ } }
      if (fx) tryFx(() => fx.clear());
      if (alike) { G.scene.remove(alike.group); alike.dispose(); }
    }
  }

  /* What the scripts around the game draw only in a fight, made alike: a gun's glint and the ring round it on the ground
     (web/bag.js), and a cooked grenade's path, its dots, its band and its end mark (web/fragpath.js). A program depends
     on the kind of material and a few switches (a picture or not, fog, tone mapping, see-through, both sides, a fixed
     size on screen), never on colours, sizes or pictures, so these stand-ins get the programs those will use. Keep the
     switches here as they are there. The materials are never disposed: three.js deletes a program when the last
     material using it is disposed, and these keep theirs until the real ones take them over. */
  function lookAlikes(T, at) {
    const c = document.createElement('canvas'); c.width = c.height = 4;
    const tex = new T.CanvasTexture(c); tex.colorSpace = T.SRGBColorSpace;
    const group = new T.Group(); group.position.copy(at);
    const quad = new T.PlaneGeometry(0.1, 0.1), ball = new T.SphereGeometry(0.06, 10, 8), dot = new T.BufferGeometry(); dot.setAttribute('position', new T.Float32BufferAttribute([0, 0, 0], 3));
    const mats = [
      new T.SpriteMaterial({ map: tex, color: 0xffffff, transparent: true, depthWrite: false, depthTest: true, blending: T.AdditiveBlending, opacity: 0.6 }),
      new T.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.75, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, toneMapped: false }),
      new T.PointsMaterial({ size: 7, sizeAttenuation: false, map: tex, transparent: true, opacity: 0.8, depthWrite: false, toneMapped: false, fog: false }),
      new T.MeshBasicMaterial({ transparent: true, opacity: 0.5, depthWrite: false, depthTest: false, side: T.DoubleSide, toneMapped: false, fog: false }),
      new T.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false, toneMapped: false, fog: false }),
    ];
    group.add(new T.Sprite(mats[0]), new T.Mesh(quad, mats[1]), new T.Points(dot, mats[2]), new T.Mesh(quad, mats[3]), new T.Sprite(mats[4]));
    return { group, ball, dispose() { quad.dispose(); ball.dispose(); dot.dispose(); tex.dispose(); } };
  }

  window.__SALTLINE_PERF = { warm, warmGun, gunPass, match, post };
})();
