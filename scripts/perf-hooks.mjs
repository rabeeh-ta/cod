// Performance hooks: the few edits to the generated game (web/index.html) that make it cheaper to draw.
// Like the map and gun hooks, each one finds its place by a pattern and fails loudly unless it matches exactly once.
//
// 1. Edge smoothing. The game drew every frame with 4x multisampling at "high" (2x at "medium") and then ran its own
//    edge-smoothing pass (FXAA) over the result as well. Multisampling was the dearest thing in the frame: 4 ms of a
//    13 ms frame on an Apple M4 at 2022x1137. The presets now leave it to the smoothing pass alone, as "low" always
//    did; "ultra" keeps multisampling for those who choose it.
//
// 2. The starting quality. Left on "auto", the game gave every card but Intel's built-in ones "high". Older and
//    entry-level cards (GeForce 400 to 900 and GT/MX, GTX 1000 and 1600, Quadro K, M, P400 to P2000 and T400 to
//    T1000, Radeon HD, R5 to R9, RX 400/500, RX 5300 to 5500 and 6400/6500, the graphics built into Ryzen chips,
//    Radeon Pro 400/500 in Macs) now start on "medium", and drawing done by the processor (SwiftShader, llvmpipe,
//    Microsoft Basic Render Driver) on "low". The player's own choice in Settings still wins.
//
// 3. The mirror pass. To show the world in its puddles the game drew the whole map a second time every frame, upside
//    down, at half the size of the screen: twice the draw calls, and 16 to 19 % of the frame on the harbour and the
//    Colosseum. Valle Morta draws its mirror only on its top setting, and so does this game now: only "ultra"
//    keeps it. Below that the puddles reflect the sky, as they always did on "low".
//
// 4. The size of the picture. The game drew its world at the screen's full pixel density (up to twice the size of
//    the window on a Retina Mac or a laptop set to 125 %, within a budget). Valle Morta draws it at the window's
//    own size and sharpens it up to the screen. Now so does this game below "ultra": on a 1080p laptop at 125 %
//    that is 1536x864 instead of 1920x1080, a third fewer pixels. The last pass, the interface and the text are
//    still drawn at full density.
//
// 5. Warm-up. Everything the match can show is drawn once while the game loads (web/perf.js), so the first shot,
//    knife, grenade, gun or player does not stop the game while the browser prepares it. A second warm-up runs when
//    the multiplayer layer starts, with another player's figure, your own knife-hand and the effects of a fight. The
//    programs are made for the lights each pass really has (the world's, and the gun's), never for every layer at once.
//
// 6. The gun's own pass. The world and the gun over it are drawn from one scene with different lights, and three.js
//    worked out every lit material's program again twice a frame because of it. The gun pass now goes through a
//    stand-in scene of its own (web/perf.js, gunPass), so each pass keeps its own lights.
//
// 7. The indoor sky lighting. A map that marks its level `noInteriorProbe: true` (an air box that is not a room) is not
//    drawn once more from inside that box while it loads, for a picture nobody would use.
//
// 8. The quality the game starts on. The game started every load (every map change is one) on the quality it picked
//    for the device and only applied the one chosen in Settings once its interface was up, after the map was built
//    and its programs made. It now starts on the chosen one, or on an automatic drop remembered on this device
//    (web/perf.js, startQuality). The card is asked for as the renderer asks for its own, the fast one of a laptop with two.
//
// 9. The frame rate. The game's own judge of it (average frame time, 46 frames a second before it acted) is replaced
//    by web/perf.js (adapt), which holds 60 frames a second: see the rules there.
//
// 10. The post chain at the qualities below. Its volumetric light and its shade (AO) passes build the quality's step
//     counts into their programs: the warm-up makes them for every quality an automatic drop can reach, so a drop does
//     not stop the game while the browser makes them (web/perf.js, post).
//
// (11 to 14 are taken by work that is not live yet.)
//
// 15. Lights that are off. The game keeps six flash lights in the scene (gun shots, blasts), off nearly all the time, and
//     three.js works each one out in full for every lit point of the picture whether it shines there or not. The shader now
//     passes over a light that brings nothing to the point it is drawing. The picture is the same. The lights must stay in the
//     scene, switched to nothing: taking one out changes the number of lights, and every material's program is made again.
//
// 16. Rain on a dry map. Every wall and floor works out the streaks the rain draws on it, three of the five noises in each
//     point of the picture, and multiplies them by how wet the map is. A map that is never wet marks its materials SL_DRY
//     (Alpine), and their programs leave the streaks out. The picture is the same.
//
// 17. A map's own say in the quality presets. A map may set G.mapQuality in its pre(), by preset ({ low: { shadow: 1024 } }):
//     what stands there is laid over the game's preset whenever the quality is set, on that map only. Besides the preset's own
//     fields: taps and search, how many times a point reads the shadow map to soften a shadow and to look for one (from the
//     quality the page starts on; the game's are 16 and 8, 10 and 8 on "low"). A material can ask for fewer: SL_TAPS, SL_SEARCH.
//
// 18. Lighter effects. Two more fields of a quality preset: noHaze leaves out the haze and its light shafts (three passes over
//     half the picture's size; the programs stay as they are, so it can go on and off in a match), and bloomShort ends the glow
//     at a quarter of the picture's size and leaves out the streaks beside bright lights (three passes of thirteen, the widest
//     one among them). The way down stays whole: the eye's adaptation reads its smallest picture, the aim's soft edge its second.
//
//   import { applyPerfHooks } from './perf-hooks.mjs'    (scripts/import.mjs runs it on every import)
//   node scripts/perf-hooks.mjs in.html out.html        (apply to a game file that has the other hooks but not these)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function applyPerfHooks(html) {
  const V = '[\\w$]+', PERF = 'window.__SALTLINE_PERF';        // a name the minifier chose; where the hooks call into (web/perf.js)
  function hook(re, to, what) {
    const all = html.match(new RegExp(re.source, 'g')) || [];
    if (all.length !== 1) throw new Error(`perf hooks: expected exactly one match for ${what}, found ${all.length}`);
    html = html.replace(re, (...m) => to(...m));
  }
  hook(/medium:\{name:"medium",scale:\.85,msaa:2,/, () => 'medium:{name:"medium",scale:.85,msaa:0,', 'the medium preset');
  hook(/high:\{name:"high",scale:1,msaa:4,/, () => 'high:{name:"high",scale:1,msaa:0,', 'the high preset');
  hook(/planar:\.5,bloom:!0,motionBlur:!1,rain:\.8\}/, () => 'planar:0,bloom:!0,motionBlur:!1,rain:.8}', 'the mirror pass at medium');
  hook(/planar:\.5,bloom:!0,motionBlur:!0,rain:1\},ultra/, () => 'planar:0,bloom:!0,motionBlur:!0,rain:1},ultra', 'the mirror pass at high');
  // the names the minifier gave are read from the game's own text beside each change, never assumed
  hook(new RegExp(`(${V})=Math\\.min\\(window\\.devicePixelRatio\\|\\|1,2\\),(${V})=(${V})\\.quality\\.scale\\|\\|1;if\\((${V})\\)\\{(${V})\\.setPixelRatio\\(\\1\\),\\5\\.setSize\\((${V}),(${V}),!1\\);let (${V})=\\2\\*(${V})\\.scale,`),
    (m, dpr, _q, game) => m.slice(0, -1) + `*(${game}.quality.name==="ultra"?1:Math.min(1,1/${dpr})),`, 'the size of the picture');
  // 5, 6. the warm-up, and the gun's programs once more with the indoor sky lighting where a map has one
  hook(new RegExp(`await (${V})\\.compileAsync\\((${V}),(${V})\\),(${V})\\.interiorEnv\\)\\{let (${V})=\\2\\.environment;\\2\\.environment=\\4\\.interiorEnv;try\\{\\1\\.compile\\(\\2,(${V})\\)\\}finally\\{\\2\\.environment=\\5\\}\\}`),
    (m, gl, scene, cam, render, keep, gun) => `await(${PERF}?${PERF}.warm(${gl},${scene},${cam},${gun}):${gl}.compileAsync(${scene},${cam})),${render}.interiorEnv){let ${keep}=${scene}.environment,__perfWait=null;${scene}.environment=${render}.interiorEnv;try{__perfWait=${PERF}&&${PERF}.warmGun?${PERF}.warmGun(${gl},${scene},${gun}):${gl}.compile(${scene},${gun})}finally{${scene}.environment=${keep}}await __perfWait}`, 'the warm-up');
  // 6. the gun's own pass
  hook(new RegExp(`try\\{(${V})\\.render\\((${V}),(${V})\\)\\}finally\\{(${V})\\.depthRange\\(0,1\\),`),
    (m, gl, scene, gun, ctx) => `try{${PERF}&&${PERF}.gunPass?${PERF}.gunPass(${gl},${scene},${gun}):${gl}.render(${scene},${gun})}finally{${ctx}.depthRange(0,1),`, "the gun's pass");
  // 7. the indoor sky lighting a map does not use
  hook(new RegExp(`function ${V}\\(\\)\\{let (${V})=(${V})\\.level&&\\2\\.level\\.interiorBoxes;if\\(!\\1\\|\\|!\\1\\.length\\)return;`),
    (m, boxes, game) => `${m}if(${game}.level.noInteriorProbe)return;`, 'the indoor sky lighting');
  // the second warm-up, once the multiplayer layer exists: another player's figure, carrying each gun, and the effects a fight makes;
  // and the knife's body seen from your own eyes, made the way the game makes it when the knife first comes out (buildKnife:
  // the soldier's arms on the gun's layer, held to the camera), so it is drawn in the gun's pass with the gun's lights
  for (const [re, what] of [[/\n {4}const avatars = new T\.Group\(\);/, 'the players group'], [/\n {4}const kit = soldierKit\(T, /, 'the soldier kit'],
    [/\n {6}const fp = kit\.create\(\{ fp: true, knifeScale: 1\.5 \}\);\n {6}let mask = 0;\n {6}try \{ G\.weapon\.root\.traverse\(o => \{ if \(!mask && o\.isMesh\) mask = o\.layers\.mask; \}\); \} catch \{ mask = 0; \}\n {6}if \(mask\) fp\.group\.traverse\(o => \{ o\.layers\.mask = mask; \}\);\n {6}fp\.group\.position\.copy\(FPO\); fp\.group\.visible = false; G\.camera\.add\(fp\.group\);\n/, "the knife's own body"]]) hook(re, m => m, what);   // the names and the steps the next line copies
  hook(/(\n {6}marks: \(\) => \[0, 1\]\.map\(\(\) => new T\.Mesh\(markGeo, glow\(0xe8e4da, 3\)\)\),\n {4}\}\);\n)/, m => m +
    "    try { if (window.__SALTLINE_PERF) window.__SALTLINE_PERF.match(G, () => { const av = kit.create(); avatars.add(av.group); try { window.__SALTLINE_GUNS.avatar(av); } catch { /* fine */ } " +
    "let fp = null; try { fp = kit.create({ fp: true, knifeScale: 1.5 }); let mask = 0; G.weapon.root.traverse(o => { if (!mask && o.isMesh) mask = o.layers.mask; }); if (mask) fp.group.traverse(o => { o.layers.mask = mask; }); fp.group.visible = false; G.camera.add(fp.group); } catch { fp = null; } " +
    "return () => { avatars.remove(av.group); if (fp) G.camera.remove(fp.group); }; }); } catch (e) { console.error('[perf] ' + e); }\n", 'the player kit');
  hook(/<script src="\/guns\.js"><\/script>\n/, m => `${m}<script src="/perf.js"></script>\n`, 'the script tags');
  // 2. the starting quality: drawing done by the processor on low, older and entry-level cards on medium. Tested against the renderer names Chrome reports (ANGLE on Direct3D 11, Metal and
  //    OpenGL, and Mesa on Linux); 'RX (4|5)\d\d' alone also took the RX 5700 XT.
  const LOW = '/SwiftShader|llvmpipe|softpipe|Software|Basic Render/i';
  const WEAK = '/Mali|Adreno|PowerVR|GTX (9|10|16)\\d\\d\\b|GeForce (GTX )?[4-9]\\d\\d(M|MX)?\\b|GeForce (GT|MX) ?\\d|Quadro (K\\d|M\\d|P[1-6]\\d0\\b|P[12]000\\b)|(Quadro |NVIDIA )T(4|6|10)00\\b|' +
    'Radeon ?(\\(TM\\))? (RX )?(Vega \\d+ |\\d{3}M )?Graphics|Radeon ?(\\(TM\\))? R[5-9]\\b|Radeon (HD|Pro [45]\\d\\dX?\\b)|RX (4|5)\\d\\d\\b|RX 5[3-5]00\\b|RX 6[45]00\\b/i';
  hook(new RegExp(`return\\{\\.\\.\\./SwiftShader\\|llvmpipe\\|Software\\|Mali\\|Adreno\\|PowerVR/i\\.test\\((${V})\\)\\|\\|/Intel/i\\.test\\(\\1\\)&&!/Arc/i\\.test\\(\\1\\)\\?(${V})\\.medium:\\2\\.high\\}`),
    (m, t, q) => `return{...(${LOW}.test(${t})?${q}.low:${WEAK}.test(${t})||/Intel/i.test(${t})&&!/Arc/i.test(${t})?${q}.medium:${q}.high)}`, 'the starting quality');
  //    The card is asked for the way the renderer asks for its own (the fast one, where a laptop has two), or a laptop
  //    with Intel and NVIDIA graphics would be judged by the Intel ones while the game draws on the NVIDIA card.
  hook(new RegExp(`try\\{let (${V})=document\\.createElement\\("canvas"\\),(${V})=\\1\\.getContext\\("webgl2"\\)\\|\\|\\1\\.getContext\\("webgl"\\);if\\(\\2\\)\\{let (${V})=\\2\\.getExtension\\("WEBGL_debug_renderer_info"\\);`),
    (m, c, gl) => m.replace(`${c}.getContext("webgl2")||${c}.getContext("webgl")`, () => `${c}.getContext("webgl2",{powerPreference:"high-performance"})||${c}.getContext("webgl",{powerPreference:"high-performance"})`), 'the card the game asks about');
  hook(/new [\w$]+\(\{canvas:[\w$]+,antialias:!1,powerPreference:"high-performance",/, m => m, "the renderer's own request");
  // 10. the post chain's programs for the qualities an automatic drop can reach (web/perf.js, post): its volumetric light
  //     and shade passes build the quality's step counts into their programs, so a drop made two of them mid-match
  const presets = (html.match(new RegExp(`(${V})=\\{test:\\{name:"test",`, 'g')) || []).map(m => m.slice(0, m.indexOf('=')));
  if (presets.length !== 1) throw new Error(`perf hooks: expected exactly one match for the quality presets, found ${presets.length}`);
  hook(new RegExp(`let (${V})=\\{readAdapt:${V},run:${V},resize:${V},copyDepth:${V},ensureDepthCopy:${V},applyQuality:${V},dispose:${V},materials:${V},[^{}]*?quad:${V},fsCam:${V}\\};return \\1\\}`),
    (m, fe) => m.slice(0, -(`return ${fe}}`).length) + `${PERF}&&${PERF}.post&&${PERF}.post(${fe},${presets[0]});return ${fe}}`, 'the post chain');
  // 8. the quality chosen in Settings (or remembered from an automatic drop) is the one the game starts on
  hook(new RegExp(`quality:(${V})\\((${V})\\.q\\|\\|\\(\\2\\.shot\\?"test":""\\)\\)`),
    (m, pick, p) => `quality:${pick}(${p}.q||(${p}.shot?"test":"")||${PERF}&&${PERF}.startQuality&&${PERF}.startQuality()||"")`, 'the saved quality');
  // 9. the frame rate: web/perf.js judges it in place of the game's own (which stays, for when perf.js is missing)
  hook(new RegExp(`function ${V}\\((${V})\\)\\{if\\(!(${V})\\.enabled\\|\\|!(${V})\\|\\|\\1>1500\\)return;[^]*?\\[(${V})\\.quality\\.name\\];[^]*?` +
    `try\\{(${V})\\.setQuality\\(\\{\\.\\.\\.(${V})\\[(${V})\\]\\}\\),\\4\\.events\\.emit\\("quality:auto",\\{name:\\7\\}\\)\\}catch\\{\\}return\\}\\}else \\2\\.floorHits=0;(${V})!==\\2\\.scale&&\\(\\2\\.scale=\\8,\\2\\.settle=1,\\5\\.resize\\(\\)\\)\\}`),
    (m, dt, S, adv, game, render, presets) => m.replace(`){if(!${S}.enabled`, () => `){if(${PERF}&&${PERF}.adapt){${PERF}.adapt(${dt},${S},${adv},${game},${render},${presets});return}if(!${S}.enabled`), 'the frame rate');
  // 15. a point light that brings nothing to this point of the picture is passed over
  hook(/(getPointLightInfo\( pointLight, geometryPosition, directLight \);[^}]{0,900}?\n\t\t)(RE_Direct\( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight \);)/,
    (m, head, add) => `${head}if ( directLight.visible ) ${add}`, 'the flash lights');
  // 16. no rain streaks in a material marked dry (the darker band at the foot of a wall, in the next block, is no rain and stays)
  hook(/#ifndef SL_TRIPLANAR(\n\s+float slSc = vSlPos\.x \+ vSlPos\.z;)/, (m, rest) => `#if !defined( SL_TRIPLANAR ) && !defined( SL_DRY )${rest}`, 'the rain streaks');
  // 17. a map's own say in the presets, and in how many times the shadow map is read
  hook(new RegExp(`setQuality\\((${V})\\)\\{(${V})\\.quality=\\1;`), (m, q, game) => `setQuality(${q}){${q}={...${q},...(${game}.mapQuality&&${game}.mapQuality[${q}.name])};${game}.quality=${q};`, 'the quality being set');
  hook(new RegExp(`\\{taps:(${V})\\.quality\\.name==="low"\\?10:16,searchTaps:8\\}`), (m, game) => `{taps:${game}.quality.taps||(${game}.quality.name==="low"?10:16),searchTaps:${game}.quality.search||8}`, 'the shadow reads');
  hook(new RegExp(`for \\( int i = 0; i < \\$\\{(${V})\\}; i \\+\\+ \\) \\{(\\s+)vec2 o = slVogel\\( i, \\$\\{\\1\\}, phi \\) \\* searchR;`),
    (m, n, gap) => `for ( int i = 0; i < SL_SEARCH; i ++ ) {${gap}vec2 o = slVogel( i, SL_SEARCH, phi ) * searchR;`, 'the search for a shadow');
  hook(new RegExp(`for \\( int i = 0; i < \\$\\{(${V})\\}; i \\+\\+ \\) \\{(\\s+)vec2 o = slVogel\\( i, \\$\\{\\1\\}, phi \\+ 1\\.7 \\) \\* filtR;([^]{0,200}?)lit /= float\\( \\$\\{\\1\\} \\);`),
    (m, n, gap, rest) => `for ( int i = 0; i < SL_TAPS; i ++ ) {${gap}vec2 o = slVogel( i, SL_TAPS, phi + 1.7 ) * filtR;${rest}lit /= float( SL_TAPS );`, 'the softening of a shadow');
  hook(new RegExp(`(\\{taps:(${V})=16,searchTaps:(${V})=8\\}=\\{\\}\\)\\{[^]{0,700}?let ${V}=\`\\n)(\\t\\$\\{${V}\\}\\n\\tconst vec2 SL_FRUSTUM)`),
    (m, head, taps, search, rest) => `${head}\t#ifndef SL_TAPS\n\t#define SL_TAPS \${${taps}}\n\t#endif\n\t#ifndef SL_SEARCH\n\t#define SL_SEARCH \${${search}}\n\t#endif\n${rest}`, 'the soft shadows');
  // 18. the haze left out, and a shorter glow
  hook(new RegExp(`let (${V})=\\((${V})\\.volSteps\\|0\\)>0;if\\(\\1\\)\\{`), (m, on, q) => `let ${on}=(${q}.volSteps|0)>0&&!${q}.noHaze;if(${on}){`, 'the haze');
  const glow = html.match(new RegExp(`tBloom:\\{value:(${V}\\.up)\\[0\\]\\.texture\\}`));
  if (!glow) throw new Error("perf hooks: the glow's picture was not found");
  hook(new RegExp(`(,(${V})\\.bloom\\)\\{let [^]{0,600}?let ${V}=${V}\\.down\\[${V}-1\\];for\\(let (${V})=${V}-2;\\3>=)0(;\\3--\\)[^{}]{0,400}?let ${V}=1/${V}\\.streakA\\.width;)(${V}\\.uniforms\\.tSrc\\.value=${V}\\.down\\[2\\]\\.texture,[^;{}]{0,500}?\\.uThreshold\\.value=0,${V}\\(${V},${V}\\.streakB\\))\\}`),
    (m, head, q, _i, mid, streaks) => `${head}(${q}.bloomShort?1:0)${mid}if(!${q}.bloomShort){${streaks}}}`, 'the glow');
  hook(new RegExp(`(${V})\\.uBloom\\.value=(${V})\\.bloom\\?(${V})\\.bloom:0,\\1\\.uDirt\\.value=\\2\\.bloom\\?\\3\\.dirt:0,\\1\\.uStreak\\.value=\\2\\.bloom\\?\\3\\.streak:0,`),
    (m, u, q) => `${u}.tBloom.value=${glow[1]}[${q}.bloomShort?1:0].texture,` + m.replace(`${u}.uStreak.value=${q}.bloom?`, () => `${u}.uStreak.value=${q}.bloom&&!${q}.bloomShort?`), 'the glow in the picture');
  return html;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [src, out] = process.argv.slice(2);
  if (!src || !out) { console.error('usage: node scripts/perf-hooks.mjs in.html out.html'); process.exit(1); }
  writeFileSync(out, applyPerfHooks(readFileSync(src, 'utf8')));
  console.log('perf hooks applied -> ' + out);
}
