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
    // only the passes whose program changes with the quality (their defines), drawn into a picture of the chain's own kind
    const mats = fe.materials.filter(m => m && m.isMaterial && m.defines), defs = () => mats.map(m => JSON.stringify(m.defines)), base = defs();
    const empty = new T.Scene(), jobs = [], made = new Set(), keepTarget = renderer.getRenderTarget(), target = keepTarget ? null : new T.WebGLRenderTarget(4, 4, { type: T.HalfFloatType });
    if (target) renderer.setRenderTarget(target);
    try {
      for (const k of below) {
        G.quality = { ...chain.presets[k], ...(G.mapQuality && G.mapQuality[k]) }; fe.applyQuality();   // (with the map's own say, as setQuality does)
        const now = defs(), some = mats.filter((m, i) => now[i] !== base[i]); some.forEach(m => made.add(m));
        if (some.length) jobs.push(renderer.compileAsync(part(some.map(m => new T.Mesh(fe.quad.geometry, m))), fe.fsCam, empty).catch(() => null));
      }
    } finally {
      G.quality = keep; fe.applyQuality();
      if (made.size) renderer.compile(part([...made].map(m => new T.Mesh(fe.quad.geometry, m))), fe.fsCam, empty);
      renderer.setRenderTarget(keepTarget); if (target) target.dispose();
    }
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
      // the game may have drawn a frame while this waited, and a frame ends drawing to the screen: a program made for the
      // screen is not the one used for the game's own picture
      renderer.setRenderTarget(keepTarget || target);
      try { await qualities(renderer, all, camera, scene); } catch (e) { console.warn('[perf] quality variants: ' + e); }
      renderer.setRenderTarget(keepTarget || target);
      try { await postBelow(renderer); } catch (e) { console.warn('[perf] post chain: ' + e); }
      renderer.setRenderTarget(keepTarget || target);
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

  /* Frame rate. Sixty frames a second without a stutter comes first, the look second (Irfan, 3 Dec 2026).

     The game judged its frame rate by the average time between frames: it made the picture smaller when that went
     over 21.5 ms (46 frames a second) and dropped a quality step at 26 ms. One long stop (a program being made) could
     take the picture straight to its smallest; it dropped a quality the player had chosen; it forgot every drop on the
     next load (every map change is one); and a screen that only shows 30 or 50 frames a second looked to it like a
     slow graphics card. Now the game calls adapt() every frame in place of its own, and:

     - The budget is 16.7 ms a frame (60 a second), or the screen's own interval when the screen is slower than that
       (a screen held to 30 or 50 a second, or a browser saving battery). The screen's interval is measured from the
       browser's frame clock while the game loads, when nothing is drawn: the shortest tenth of the intervals, and
       above 18 ms (slower than 55 a second) it is believed only when a quarter of them are within a tenth of it, since
       a load that kept the browser busy spreads them out. It can only turn out shorter in play, never longer. A 120 or
       144 Hz screen is still held to 60.
     - A frame is late when it takes 30 % longer than the budget (over 21.7 ms at 60: on a 60 Hz screen, a frame shown
       twice; on 120 Hz, three times; on 144 Hz, four times, as a frame shown three times there is still 48 a second).
     - Frames are judged a second at a time (and at least 30 of them). A second is bad when more than one frame in ten
       was late, or when its frames took 10 % longer than the budget on average (under 55 a second, which a screen
       that waits for each frame, G-Sync or FreeSync, shows without a single late frame; in this average no frame counts
       for more than two budgets, so one long stop is one late frame, not a bad second). It is good when at most one
       frame in fifty was late and the average was within 5 % of the budget.
     - Two bad seconds in a row make the picture 10 % smaller (20 % when more than half the frames were late), down to
       60 %. Two more bad seconds at 60 % drop the quality a step (ultra, high, medium, low), the picture staying at 60 %,
       but only when the quality was picked for the device: a quality the player chose in Settings (or ?q= on the
       address) is never changed, only the size of the picture. On a map that allows it (hazeFirst in its G.mapQuality: Alpine)
       the first cut is the haze, before the picture gets any smaller: it costs three passes and is missed less than sharpness.
       Like a quality step it stays off for the match, only for a quality picked for the device, and is remembered three days. A quality step that does not help at all (a processor
       or a screen that cannot go faster) stops the quality drops for this load and is not remembered.
     - After any change the next second and a half is not judged.
     - The picture grows 10 % again only in play (not on the title or pause screens, which are cheaper to draw), after
       six good seconds in a row. When a bad second comes within ten seconds of that, it goes straight back, the wait
       doubles (up to two minutes), and after two such tries it stays at that size until the next load. The quality
       itself never goes back up in a match: a new quality has the browser make new programs, which is a stop of its own.
     - A quality chosen in Settings in the middle of a match starts all of this afresh for that quality.
     - An automatic quality drop is remembered on this device (localStorage saltline.perf.v1, with the graphics card's
       name), so the next load and the next map start there, and so is the size the picture ended at for each quality
       (it starts there, and grows again in play as above). Three days later a load tries one step higher: kept when
       it holds for three minutes of play, and when it drops again the wait doubles, up to thirty days. A quality chosen
       in Settings always wins. */
  const LEVELS = ['low', 'medium', 'high', 'ultra'], BUDGET = 1000 / 60, DAY = 864e5, MEMORY = 'saltline.perf.v1';
  const read = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const write = (k, v) => { try { if (v) localStorage.setItem(k, JSON.stringify(v)); else localStorage.removeItem(k); } catch (e) { /* a private window */ } };
  // the quality the player chose in Settings (the game keeps "auto" there until one is chosen)
  const chosen = () => { const s = read('saltline.settings.v1'); return s && LEVELS.includes(s.quality) ? s.quality : null; };
  const nameOf = gl => { try { const x = gl.getExtension('WEBGL_debug_renderer_info'); return String(x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)); } catch (e) { return ''; } };
  function cardName() {                                            // before the game has a renderer, the way the game itself asks
    try {
      const o = { powerPreference: 'high-performance' };          // as the renderer asks: the fast card of a laptop that has two
      const gl = document.createElement('canvas').getContext('webgl2', o) || document.createElement('canvas').getContext('webgl', o);
      if (!gl) return '';
      const name = nameOf(gl), lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
      return name;
    } catch (e) { return ''; }
  }
  const LATE = 1.3, SLOW = 1.1, EASY = 1.05;                       // a late frame, a bad second's average, a good second's average (times the budget)
  const pct = (a, p) => { const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };

  /* The quality the game starts on, asked before the game picks one for the device: the one chosen in Settings, else a
     remembered automatic drop, else nothing (the game's own pick). The game reads ?q= and its test shots before this. */
  const boot = { memory: null, tried: null };
  function startQuality() {
    const own = chosen(); if (own) return own;
    const m = read(MEMORY);
    if (!m || !LEVELS.includes(m.q)) return '';
    if (m.card !== cardName()) { write(MEMORY, null); return ''; }   // another graphics card: its own pick, its own sizes
    boot.memory = m;
    if (Date.now() < m.until) return m.q;
    const top = LEVELS.includes(m.from) ? LEVELS.indexOf(m.from) : LEVELS.indexOf('high');
    boot.tried = LEVELS[Math.max(0, Math.min(LEVELS.indexOf(m.q) + 1, top))];
    log(`trying ${boot.tried} again (it dropped to ${m.q} here before)`);
    return boot.tried;
  }

  // the browser's frame clock while the game loads, for the screen's own interval
  const clock = { last: 0, d: [], on: typeof requestAnimationFrame === 'function' };
  // (five minutes at most, for a page that never draws the game)
  const tick = t => { if (!clock.on || t > 300000) return; if (clock.last && t - clock.last < 500) { clock.d.push(t - clock.last); if (clock.d.length > 300) clock.d.shift(); } clock.last = t; requestAnimationFrame(tick); };
  if (clock.on) requestAnimationFrame(tick);

  function screenOf(d) {
    if (d.length < 20) return BUDGET;
    const v = pct(d, 0.1); if (v <= 18) return v;
    let near = 0; for (const x of d) if (Math.abs(x - v) <= v * 0.1) near++;
    return near >= d.length * 0.25 ? v : BUDGET;
  }

  const A = { started: false, q: '', samples: 0, card: '', display: BUDGET, budget: BUDGET, list: [], ms: 0, capped: 0, late: 0, inPlay: 0, bad: 0, good: 0, wait: 6, raised: -1e9, raisedFrom: 1, tries: 0, ceiling: 1, check: null, checkMean: 0, undo: null, first: null, paced: false, startScales: null, stuck: false, haze: false, played: 0, t: 0 };
  const budgetOf = d => (d > 18 ? d : BUDGET);                      // a screen slower than 55 Hz sets its own; faster ones are held to 60
  const resetWindow = () => { A.list.length = 0; A.ms = 0; A.capped = 0; A.late = 0; A.inPlay = 0; };
  const round = x => Math.round(x * 10) / 10;

  function adapt(dt, S, advanced, G, render, presets) {
    if (!S.enabled || !advanced) return;
    if (!A.started) {
      A.started = true; clock.on = false;
      A.samples = clock.d.length; A.display = screenOf(clock.d); clock.d.length = 0;
      A.budget = budgetOf(A.display);
      log(`screen ${A.display.toFixed(1)} ms a frame; holding ${(1000 / A.budget).toFixed(0)} frames a second`);
      A.card = nameOf(G.renderer.getContext());
      const m = read(MEMORY), size = m && m.card === A.card && m.scales && m.scales[G.quality.name];
      A.startScales = m && m.card === A.card && m.scales ? { ...m.scales } : null;
      if (m && m.card === A.card && Date.now() < m.haze && hazeCan(G)) { G.quality.noHaze = A.haze = true; log('no haze, as it ended here'); }
      if (size >= 0.6 && size < 1) { S.scale = size; render.resize(); log(`picture starts at ${Math.round(size * 100)} %, as it ended at ${G.quality.name} here`); }
    }
    if (G.quality && G.quality.name !== A.q) {                     // a quality chosen in Settings: judged afresh
      if (A.q) { A.ceiling = 1; A.tries = 0; A.wait = 6; A.stuck = false; A.check = null; A.first = null; A.raised = -1e9; A.bad = 0; A.good = 0; A.haze = false; }
      A.q = G.quality.name;
    }
    A.t += dt;
    if (dt > 1500 || (typeof document !== 'undefined' && document.hidden)) { resetWindow(); A.bad = 0; return; }   // away from the tab
    S.settle -= dt / 1000;
    if (S.settle > 0) { resetWindow(); return; }
    const playing = !!(G.game && G.game.state === 'playing');
    A.list.push(dt); A.ms += dt; A.capped += Math.min(dt, A.budget * 2); if (dt > A.budget * LATE) A.late++; if (playing) A.inPlay++;
    if (playing) keepTried(G, dt);
    if (A.ms < 1000 || A.list.length < 30) return;
    const n = A.list.length, late = A.late / n, inPlay = A.inPlay === n, secs = A.ms / 1000, floor = pct(A.list, 0.1), mean = A.capped / n, raw = A.ms / n, med = pct(A.list, 0.5);
    resetWindow();
    if (A.paced) { if (inPlay && floor < BUDGET * 1.1) { A.paced = false; A.display = floor; A.budget = BUDGET; log('the screen turns out to show 60 a second: holding 60 again'); } }
    else if (floor < A.display) { A.display = floor; A.budget = budgetOf(floor); }   // the screen can only turn out faster than measured
    if (A.raised > -1e8 && A.t - A.raised >= 10000) { A.raised = -1e9; saveSize(G, S); }   // the growth held
    if (A.check !== null) { if ((late > 0.1 || mean > A.budget * SLOW) && late >= A.check * 0.9 && mean >= A.checkMean * 0.95) { A.stuck = true; forget(); log('the lower quality did not help: no more quality drops on this load, and this one is not remembered'); paced(raw, med, S, G, render); } A.check = null; }
    if (late > 0.1 || mean > A.budget * SLOW) {
      A.good = 0;
      if (A.t - A.raised >= 10000 && ++A.bad < 2) return;          // a growth that did not hold goes back at once
      A.bad = 0;
      down(late > 0.5 ? 0.2 : 0.1, late, mean, raw, med, S, G, render, presets);
    } else if (late <= 0.02 && mean <= A.budget * EASY) {
      A.bad = 0;
      if (!inPlay) { A.good = 0; return; }
      A.good += secs;
      if (A.first && S.scale >= A.first.scale - 1e-6) A.first = null;   // leaving out the haze was enough
      if (A.good >= A.wait && S.scale < A.ceiling - 1e-6) {
        A.good = 0; A.raised = A.t; A.raisedFrom = S.scale;
        S.scale = round(Math.min(A.ceiling, S.scale + 0.1)); S.settle = 1.5; render.resize();
        if (A.first && S.scale >= A.first.scale - 1e-6) A.first = null;
        log(`picture back up to ${Math.round(S.scale * 100)} %`);
      }
    } else { A.bad = 0; A.good = 0; }
  }

  // whether the haze may go: the map allows it, it is still there, and nobody chose this quality
  const hazeCan = G => !!(G.quality && G.quality.hazeFirst && !G.quality.noHaze) && !(G.params && G.params.q) && !chosen();
  function down(step, late, mean, raw, med, S, G, render, presets) {
    if (A.t - A.raised < 10000) {                                  // the last growth did not hold: back to where it was
      A.raised = -1e9; A.wait = Math.min(120, A.wait * 2);
      if (++A.tries >= 2) A.ceiling = A.raisedFrom;
      S.scale = A.raisedFrom; S.settle = 1.5; render.resize(); saveSize(G, S);
      log(`${Math.round(late * 100)} % of frames late, ${mean.toFixed(1)} ms on average: picture back to ${Math.round(S.scale * 100)} %` + (A.ceiling < 1 ? ', and it stays there on this load' : `, next try in ${A.wait} s of good play`));
      return;
    }
    if (hazeCan(G)) {
      if (!A.first) A.first = { raw, scale: S.scale };
      G.quality.noHaze = A.haze = true; S.settle = 1.5; write(MEMORY, { ...record(), haze: Date.now() + 3 * DAY });
      log(`${Math.round(late * 100)} % of frames late, ${mean.toFixed(1)} ms on average: the haze is left out`);
      return;
    }
    if (S.scale > 0.6 + 1e-6) {
      if (!A.first) A.first = { raw, scale: S.scale };
      S.scale = round(Math.max(0.6, S.scale - step)); S.settle = 1.5; render.resize(); saveSize(G, S);
      log(`${Math.round(late * 100)} % of frames late, ${mean.toFixed(1)} ms on average: picture down to ${Math.round(S.scale * 100)} %`);
      return;
    }
    // the smallest picture is still too slow: a quality step down, when the quality was picked for the device
    const from = G.quality && G.quality.name, to = LEVELS[LEVELS.indexOf(from) - 1];
    if (A.stuck || (G.params && G.params.q) || chosen() || !to || !presets[to]) { paced(raw, med, S, G, render); return; }
    log(`${Math.round(late * 100)} % of frames late, ${mean.toFixed(1)} ms on average at the smallest picture: quality down to ${to}`);
    S.settle = 2; A.ceiling = 1; A.tries = 0; A.check = late; A.checkMean = mean; A.q = to;          // the picture stays small: it grows again the usual way
    try { render.setQuality({ ...presets[to] }); if (A.haze && G.quality.hazeFirst) G.quality.noHaze = true; if (G.events) G.events.emit('quality:auto', { name: to }); } catch (e) { console.error('[perf] ' + e); return; }
    A.undo = { memory: boot.memory, tried: boot.tried };
    remember(G, S, from, to);
  }

  // what this device has learned (a quality drop, the picture's size at each quality), kept with the card's name
  const record = () => { const m = read(MEMORY); return m && m.card === A.card ? m : { card: A.card }; };
  function saveSize(G, S) { const m = record(); m.scales = { ...(m.scales || {}), [G.quality.name]: S.scale }; write(MEMORY, m); }

  // an automatic drop, for the next load on this device
  function remember(G, S, from, to) {
    const m = boot.memory, now = Date.now(), retry = !!boot.tried;
    const hold = retry ? Math.min(30, ((m && m.hold) || 3) * 2) : m && now < m.until ? m.hold || 3 : 3;
    const top = m && LEVELS.indexOf(m.from) > LEVELS.indexOf(from) ? m.from : from;
    boot.memory = { ...record(), q: to, from: top, hold, until: now + hold * DAY };
    boot.tried = null;
    write(MEMORY, boot.memory);
    saveSize(G, S);
  }

  /* A picture cut to 60 % (a third of the pixels) and frames no faster than before the first cut: the graphics card is not
     what holds the game back, the screen is (one held to 30 or 50 a second that the load did not show) or the processor.
     The pace the frames keep becomes the budget, the picture goes back to its size before the cuts, and the sizes saved
     on this load are not kept. A screen that shows 60 again later in play is held to 60 again (in play only: the title
     and pause screens are cheaper to draw, and would undo this at every pause). */
  function paced(raw, med, S, G, render) {
    if (!A.first || raw < A.first.raw * 0.9) return false;
    const was = A.first.scale; A.first = null;
    A.paced = true; A.display = Math.max(A.display, med); A.budget = Math.max(A.budget, med);
    A.ceiling = 1; A.tries = 0; A.raised = -1e9; A.bad = 0; A.good = 0;
    if (A.haze && G.quality.hazeFirst) G.quality.noHaze = false; A.haze = false;
    S.scale = was; S.settle = 1.5; render.resize();
    const { scales, haze, ...rest } = record(); write(MEMORY, A.startScales ? { ...rest, scales: A.startScales } : rest);
    log(`a smaller picture did not help: the screen or the processor sets the pace (${A.budget.toFixed(1)} ms a frame); picture back to ${Math.round(was * 100)} %`);
    return true;
  }

  // a drop that did not help (the screen or the processor holds the game back, not the graphics card) is not kept for the next load
  function forget() {
    if (!A.undo) return;
    const { q, from, hold, until, ...rest } = record(), was = A.undo.memory;
    write(MEMORY, was && was.q ? { ...rest, q: was.q, from: was.from, hold: was.hold, until: was.until } : rest);   // paced() puts the sizes back
    boot.memory = was; boot.tried = A.undo.tried; A.undo = null;
  }

  // a higher quality tried again that held for three minutes of play is kept
  function keepTried(G, dt) {
    if (!boot.tried || (A.played += dt) < 180000) return;
    const { q, from, hold, until, ...rest } = record();
    if (boot.tried === from) { write(MEMORY, rest); log(`${boot.tried} holds: the drop is forgotten`); }
    else if (q) { write(MEMORY, { ...rest, q: boot.tried, from, hold: 3, until: Date.now() + 3 * DAY }); log(`${boot.tried} holds: starting there from now on`); }
    boot.tried = null;
  }

  const frameRate = () => ({ samples: A.samples, display: +A.display.toFixed(2), budget: +A.budget.toFixed(2), wait: A.wait, ceiling: A.ceiling, stuck: A.stuck, memory: read(MEMORY), tried: boot.tried });

  window.__SALTLINE_PERF = { warm, warmGun, gunPass, match, post, startQuality, adapt, frameRate };
})();
