// The new soldier's helmet in the player's colour, as the game does for its own soldier (helmetTex in the game: the helmet's
// pixels repainted, the shading kept). Deathmatch and solo: the player's own pick (window.__SALTLINE_COLOR.get()). Team
// deathmatch: the team's colour (the game's TEAMS: Red #ff4b3e, Blue #3f8cff), read from window.__SALTLINE_MATCH.
// Only the shell: the largest piece of the 'Hats' mesh (the dome, about 1,200 triangles) is drawn into the texture's space as
// a mask, and of those pixels only the warm khaki paint is repainted ((r+g)/2 - b over 16, eased over 8 more); the rails, the
// NVG mount and the rims of the pad holes printed on the dome are cooler grey-green and keep their own colours. Repainted
// only when the colour changes (checked twice a second). (14 Dec, his ask: "we had introduced helmet colour, can we
// implement the same thing on the new character too")
const TEAMS = ['#ff4b3e', '#3f8cff'];
// colourOf (16 Dec): another player's soldier in a Beta match takes their colour from it (their team's, or their own pick);
// the shell's mask and each colour's painted picture are made once a page and shared by every soldier
const PAGE = { mask: null, painted: {} };
export function makeHelmet(T, B, colourOf = null) {
  let hat = null; B.body.traverse(o => { if (o.isSkinnedMesh && o.name === 'Hats') hat = o; });
  if (!hat) { console.warn('[tpp] helmet: no Hats mesh'); return { css: null, set() {} }; }
  const mat = hat.material, orig = mat.map, H = { css: null, mask: null, img: null, tex: null, want: null };
  const colour = () => {
    if (colourOf) { try { return colourOf(); } catch { return null; } }
    const M = window.__SALTLINE_MATCH, C = window.__SALTLINE_COLOR;
    try { if (M && M.live && M.mode === 'tdm' && (M.team === 0 || M.team === 1)) return TEAMS[M.team]; } catch { /* not in a match */ }
    try { const c = C && C.get(); if (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase(); } catch { /* no colour yet */ }
    return null;
  };
  const build = () => {   // the texture's picture and the shell's mask, once
    if (PAGE.mask) { Object.assign(H, PAGE.mask); return true; }
    const img = orig && orig.image; if (!img || !img.width) return false;
    const W = img.width, Ht = img.height, g = hat.geometry, U = g.getAttribute('uv'), I = g.getIndex().array, n = U.count;
    const par = new Int32Array(n).map((_, i) => i), f = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
    for (let t = 0; t < I.length; t += 3) { const a = f(I[t]); par[f(I[t + 1])] = a; par[f(I[t + 2])] = a; }
    const cnt = new Map(); for (let t = 0; t < I.length; t += 3) { const k = f(I[t]); cnt.set(k, (cnt.get(k) || 0) + 1); }
    const shell = [...cnt.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const mk = document.createElement('canvas'); mk.width = W; mk.height = Ht; const m = mk.getContext('2d', { willReadFrequently: true });
    m.fillStyle = m.strokeStyle = '#fff'; m.lineWidth = 1.5;
    for (let t = 0; t < I.length; t += 3) { if (f(I[t]) !== shell) continue; m.beginPath();
      for (let j = 0; j < 3; j++) { const x = U.getX(I[t + j]) * W, y = (orig.flipY ? 1 - U.getY(I[t + j]) : U.getY(I[t + j])) * Ht; j ? m.lineTo(x, y) : m.moveTo(x, y); }
      m.closePath(); m.fill(); m.stroke(); }
    const md = m.getImageData(0, 0, W, Ht).data, mask = new Uint8Array(W * Ht); for (let i = 0; i < mask.length; i++) mask[i] = md[i * 4] > 127 ? 1 : 0;
    const cv = null;
    Object.assign(H, { mask, img, cv, W, Ht }); PAGE.mask = { mask, img, cv, W, Ht }; return true;
  };
  const paint = css => {
    if (PAGE.painted[css]) { mat.map = PAGE.painted[css]; mat.needsUpdate = true; return; }
    const { W, Ht, mask, img } = H, cv = document.createElement('canvas'); cv.width = W; cv.height = Ht; const c = cv.getContext('2d', { willReadFrequently: true });
    const tex = new T.CanvasTexture(cv); tex.flipY = orig.flipY; tex.colorSpace = orig.colorSpace; tex.anisotropy = orig.anisotropy; tex.wrapS = orig.wrapS; tex.wrapT = orig.wrapT; PAGE.painted[css] = tex;
    c.drawImage(img, 0, 0, W, Ht); const d = c.getImageData(0, 0, W, Ht), a = d.data, hx = new T.Color(css).getHex(), TR = hx >> 16 & 255, TG = hx >> 8 & 255, TB = hx & 255;   // (the colour as it is on screen, as the game's; .r/.g/.b are linear: lavender came out deep blue)
    for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
      if (!mask[p]) continue; const R = a[i], G = a[i + 1], Bc = a[i + 2], w = Math.min(1, ((R + G) / 2 - Bc - 16) / 8); if (w <= 0) continue;
      const k = Math.min(1.35, (R + G + Bc) / 450);   // the paint's own light and shade, kept
      a[i] = R + (Math.min(255, TR * k) - R) * w; a[i + 1] = G + (Math.min(255, TG * k) - G) * w; a[i + 2] = Bc + (Math.min(255, TB * k) - Bc) * w;
    }
    c.putImageData(d, 0, 0); tex.needsUpdate = true; mat.map = tex; mat.needsUpdate = true;
  };
  const tick = () => {
    const css = H.want || colour();
    if (css === H.css) return;
    if (!css) { mat.map = orig; mat.needsUpdate = true; H.css = null; return; }
    if (!H.mask && !build()) return;   // (the texture still loading: next time)
    paint(css); H.css = css;
  };
  setInterval(() => { try { tick(); } catch (e) { console.warn('[tpp] helmet: ' + e); } }, 500); tick();
  return { get css() { return H.css; }, set(css) { H.want = css || null; tick(); } };   // set(): for the checks (null: back to the game's colour)
}
