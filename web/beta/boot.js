// The Beta build's entry (web/net.js loads it on every page; it was COD-tools' tpp-serve.mjs until 16 Dec, when he had Beta go live). It waits for the game to be up,
// then loads tpp/rig.js (a module) with G. Nothing here changes the game; rig.js wraps G.render.frame for the drawing only.
window.__TPP_BOOT = true;
/* (14 Dec, his ask: "in the top centre we'll introduce a segmented tab, old and beta; only when switched to beta should the new
   character, prone etc come in".) Old: the game exactly as it is (its own soldier, C key and crouch row, first-person arms;
   rig.js is never loaded). Beta: rig.js, which brings the new soldier, lying down, his own arms in first person, the helmet
   colour; and (15 Dec) the Alpine beta map in place of Alpine on the map list (COD web/maps.js reads tpp.build). Kept in this browser (localStorage tpp.build), Old unless chosen; a link can choose with ?beta=1 or ?old=1.
   Changing it reloads the page (the rig wraps the game's frame and input and cannot be taken out again), as changing a map
   does. Live since 16 Dec 2026 (his: "push beta"; the converted character is committed, the raw Mixamo files never are). */
// net.js loads this file and wipes the address's ?query as the page mounts, maybe before this runs: read the address the page was opened at
const OPENED = (() => { try { const n = performance.getEntriesByType('navigation')[0]; return (n && n.name ? new URL(n.name).search : '') + location.search; } catch (e) { return location.search; } })();
const TPP_BUILD = (() => {
  const K = 'tpp.build';
  try {
    if (/[?&]beta=1/.test(OPENED)) localStorage.setItem(K, 'beta');
    else if (/[?&](old=1|beta=0)/.test(OPENED)) localStorage.setItem(K, 'old');
    return localStorage.getItem(K) === 'beta' ? 'beta' : 'old';
  } catch (e) { return /[?&]beta=1/.test(OPENED) ? 'beta' : 'old'; }   // (no storage: as the address says, as web/maps.js does)
})();
window.__TPP_BUILD = TPP_BUILD;
// (14 Dec: a reload stays in the test match. The page drops its query once the match starts, so a reload came up on the home
// menu, with no match: "its not loading the game". This tab remembers the link's query and goes back to it when the page is
// loaded bare. For the menus on this port open /?menu=1, or a new tab.)
try {
  const K = 'tpp.autostart';
  if (/[?&]autostart=1/.test(OPENED)) sessionStorage.setItem(K, OPENED);
  // (not when the game itself is about to go back into an online match: net.js keeps that in saltline.resume)
  else if (!location.search && location.pathname === '/' && sessionStorage.getItem(K) && !sessionStorage.getItem('saltline.resume')) location.replace('/' + sessionStorage.getItem(K));
} catch (e) { /* no storage: as before */ }
(() => {
  const AUTOSTART = /[?&]autostart=1/.test(OPENED);   // read now: the page drops its query once it starts
  let tries = 0;
  const wait = () => {
    const G = window.__G;
    if (!(window.__ready && G && G.player && G.render && typeof G.render.frame === 'function' && G.THREE && G.physics)) {
      if (++tries < 600) setTimeout(wait, 200); else console.warn('[tpp] the game never came up');
      return;
    }
    if (TPP_BUILD === 'beta') import('/beta/rig.js').then(m => m.start(G)).catch(e => console.error('[tpp] rig failed: ' + (e && e.stack || e)));
    else console.log('[tpp] Old build: the game as it is (Beta loads the new soldier)');
    // (tpp/input-fix.js, a tap of C mid-sprint staying down, is not loaded since 12 Dec: C is one rule now, in rig-prone.js:
    // a tap crouches and stays, held 0.35 s lies down, and the Settings > Crouch choice is gone)
    // ?autostart=1 starts the offline match under net.js's home screen, which then takes every click (aim, fire, the
    // mouse capture). The home screen is put away once the match is on, so the match can be played.
    if (AUTOSTART) {
      const gate = () => { const g = document.querySelector('.net-gate'); if (g && !g.hidden && G.game && G.game.state === 'playing') g.hidden = true; };
      gate(); setTimeout(gate, 1000); setTimeout(gate, 3000);
    }
  };
  wait();
})();

/* ---- the Old | Beta switch, top centre of the home screen's header (net.js's .fe-top), in the menu's own style: a strip like
   the NAME field (1px --line border, dark fill, 2px corners, a mono caption), two segments in the label font's 600 caps;
   the chosen one marked as the menu marks a chosen mode (dark amber fill, amber text, an amber inner edge), not in the
   yellow of Find match. A radio group: Left/Right (or Up/Down) move between the two, Space or Enter chooses (choosing
   reloads, so arrows alone do not), Tab comes to the chosen one. Hover, pressed, chosen, focus ring and a busy state while
   the page reloads; transitions of 0.15 s, none under reduced motion. Narrow (under 1060 px) it drops to its own row under
   the header, centred, so it never runs into the name field or Settings. */
(() => {
  const CSS = `
    .fe-top { position: relative; }
    .tpp-build { position: absolute; left: calc(50vw - max(var(--gl, 16px), 5vw)); top: 50%; transform: translate(-50%, -50%);   /* (the screen's centre: the header's left and right margins differ) */ display: flex; justify-content: center; }
    .tpp-seg { display: inline-flex; align-items: stretch; gap: 0; padding: 3px; border: 1px solid var(--line, rgba(232,228,218,.2)); background: rgba(11,13,15,.6); border-radius: 2px; }
    .tpp-seg-cap { display: flex; align-items: center; padding: 0 10px 0 9px; font: 500 10px/1 var(--f-mono, monospace); letter-spacing: .16em; text-transform: uppercase; color: var(--bone-dim, rgba(232,228,218,.64)); }
    .tpp-seg button { appearance: none; -webkit-appearance: none; position: relative; border: 0; border-radius: 1px; background: transparent; color: var(--bone-dim, rgba(232,228,218,.64));
      font: 600 14px/1 var(--f-label, 'Barlow Condensed', sans-serif); letter-spacing: .1em; text-transform: uppercase; padding: 10px 16px; min-width: 72px; cursor: pointer; white-space: nowrap;
      transition: background .15s ease, color .15s ease, box-shadow .15s ease; }
    .tpp-seg button:hover:not([aria-checked="true"]):not([aria-disabled="true"]) { color: var(--bone, #e8e4da); background: rgba(232,228,218,.06); }
    .tpp-seg button:active:not([aria-disabled="true"]) { background: rgba(34,27,16,.95); color: var(--signal, #ffb347); }
    .tpp-seg button[aria-checked="true"] { background: rgba(34,27,16,.86); color: var(--signal, #ffb347); box-shadow: inset 0 0 0 1px var(--signal, #ffb347); cursor: default; }
    .tpp-seg button:focus-visible { outline: 2px solid var(--signal, #ffb347); outline-offset: 2px; z-index: 1; }
    .tpp-seg[aria-busy="true"] button { cursor: progress; }
    .tpp-seg[aria-busy="true"] button[aria-checked="true"]::after { content: ''; position: absolute; right: 6px; top: 6px; width: 5px; height: 5px; border-radius: 50%; background: var(--signal, #ffb347); animation: net-pulse 1s ease-in-out infinite; }
    .tpp-seg button[aria-disabled="true"] { opacity: .45; }
    .tpp-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    .tpp-note { position: absolute; left: 50%; top: calc(100% + 8px); transform: translate(-50%, -4px); opacity: 0; white-space: nowrap; pointer-events: none; padding: 8px 12px 7px;
      border: 1px solid var(--signal, #ffb347); background: rgba(11,13,15,.92); border-radius: 2px; color: var(--bone, #e8e4da);
      font: 500 13px/1.2 var(--f-label, 'Barlow Condensed', sans-serif); letter-spacing: .04em; transition: opacity .2s ease, transform .2s ease; }
    .tpp-note b { color: var(--signal, #ffb347); font-weight: 600; letter-spacing: .08em; text-transform: uppercase; }
    .tpp-note.on { opacity: 1; transform: translate(-50%, 0); }
    @media (max-width: 1060px) { .fe-top { flex-wrap: wrap; } .tpp-build { position: relative; left: auto; top: auto; transform: none; order: 3; flex: 1 0 100%; margin-top: 10px; } }
    @media (prefers-reduced-motion: reduce) { .tpp-seg button, .tpp-note { transition: none; } .tpp-seg[aria-busy="true"] button[aria-checked="true"]::after { animation: none; } }`;
  const OPTS = [['old', 'Old', 'The game as it is'], ['beta', 'Beta', 'The new soldier for every player, lying down, new arms and the Alpine beta map. Beta players play only with Beta players']];
  const build = top => {
    if (top.querySelector('.tpp-build')) return;
    if (!document.getElementById('tpp-build-css')) { const st = document.createElement('style'); st.id = 'tpp-build-css'; st.textContent = CSS; document.head.appendChild(st); }
    const wrap = document.createElement('div'); wrap.className = 'tpp-build';
    const seg = document.createElement('div'); seg.className = 'tpp-seg'; seg.setAttribute('role', 'radiogroup'); seg.setAttribute('aria-labelledby', 'tpp-seg-cap'); seg.setAttribute('aria-describedby', 'tpp-seg-desc');
    const cap = document.createElement('span'); cap.className = 'tpp-seg-cap'; cap.id = 'tpp-seg-cap'; cap.textContent = 'Build';
    const desc = document.createElement('span'); desc.className = 'tpp-sr'; desc.id = 'tpp-seg-desc'; desc.textContent = 'Old is the game as it is. Beta has the new soldier for every player, lying down, new arms and the Alpine beta map, and plays only with Beta players. Choosing reloads the page.';
    seg.append(cap, desc);
    const btns = OPTS.map(([id, label, tip]) => {
      const b = document.createElement('button'); b.type = 'button'; b.dataset.build = id; b.textContent = label; b.title = tip;
      b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(id === TPP_BUILD)); b.tabIndex = id === TPP_BUILD ? 0 : -1;
      seg.appendChild(b); return b;
    });
    const choose = b => {
      const id = b.dataset.build; if (id === TPP_BUILD || seg.getAttribute('aria-busy') === 'true') return;
      try { localStorage.setItem('tpp.build', id); } catch (e) { return; }
      btns.forEach(x => { x.setAttribute('aria-checked', String(x === b)); if (x !== b) x.setAttribute('aria-disabled', 'true'); });
      seg.setAttribute('aria-busy', 'true');
      // (back to the menus on reload, not into a remembered test match)
      try { sessionStorage.removeItem('tpp.autostart'); } catch (e) { /* fine */ }
      setTimeout(() => location.replace('/?menu=1'), 120);
    };
    seg.addEventListener('click', e => { const b = e.target.closest('button[data-build]'); if (b) choose(b); });
    seg.addEventListener('keydown', e => {
      const i = btns.indexOf(document.activeElement); if (i < 0) return;
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) { e.preventDefault(); const j = (i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + btns.length) % btns.length;
        btns.forEach((x, k) => { x.tabIndex = k === j ? 0 : -1; }); btns[j].focus(); }
      else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); choose(btns[i]); }
      e.stopPropagation();   // (the game's own keys stay out of it)
    });
    wrap.appendChild(seg);
    const me = top.querySelector('.fe-me'); top.insertBefore(wrap, me || null);
    // a room link in the other build switched this page (web/maps.js switchBuild): say so under the switch, once, for 7 s
    // (his: "it automatically switches, but let them know too"). Read out politely; nothing to press.
    let switched = null; try { switched = sessionStorage.getItem('tpp.switched'); sessionStorage.removeItem('tpp.switched'); } catch (e) { /* no storage: nothing to say */ }
    const note = document.createElement('div'); note.className = 'tpp-note'; note.setAttribute('role', 'status'); note.setAttribute('aria-live', 'polite'); wrap.appendChild(note);
    if (switched === 'beta' || switched === 'old') setTimeout(() => {
      note.innerHTML = 'This room plays <b>' + (switched === 'beta' ? 'Beta' : 'Old') + '</b>: switched to ' + (switched === 'beta' ? 'Beta' : 'Old');
      note.classList.add('on'); setTimeout(() => note.classList.remove('on'), 7000);
    }, 400);
  };
  let n = 0; const find = () => { const top = document.querySelector('.net-gate .fe-top'); if (top) build(top); else if (++n < 300) setTimeout(find, 200); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', find); else find();
})();
