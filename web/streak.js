/* Saltline kill streak banner. Three kills without going down put a plate with the player's name and count above the
   kill feed, with a small flame; each later kill bumps it, the flame turns violet at 7 and becomes a bigger, hotter
   flame at 10, and the plate goes when the player goes down. While a plate shows, the feed steps down under it.

   Everyone in the match sees it, and nothing new goes over the wire: every page gets every death with its killer, and
   counts streaks itself (the game tells this file through scripts/streak-hooks.mjs). What shows:
     - the highest streak in the match (3 or more); on a tie, whoever got there first keeps the slot;
     - this player's own streak always, on top; a higher one (or an equal one reached first) by someone else under it.
       Never more than two plates.
   A streak of 3 or more ended by a kill adds "X ended Y's streak of N" to the feed, for everyone; a death with no
   killer (a fall, your own grenade) ends it quietly. Knife, grenade and barrel kills count like any other.
   A streak survives a reload in the same round (sessionStorage 'saltline.streak': room, player id, round, mode, and every
   streak this page counts), and resets on a new round, on leaving the match, or on changing team.
   Another player who goes keeps their streak on this page for a minute, hidden: back from a reload (their page load id,
   which every page already sends, is new) they have it again; back with the same page load, they left the match and
   joined again, so it starts over (as it does on their own page).

   The design is fixed (approved 4 Dec 2026): sizes, colours, the flame drawings and the motion table come from the
   preview of that day. Only transform and opacity are ever animated, by CSS keyframes (the flame's flicker, the glow, the
   embers) and the Web Animations API (entrance, bump, tier change, exit), started on events, never in a frame loop.
   Reduced motion (the system setting): no flicker, no travel, no growth; things fade.
   No sound. */
(() => {
  'use strict';
  if (window.__SALTLINE_STREAK) return;

  const EASE = 'cubic-bezier(.23, 1, .32, 1)';
  const KEY = 'saltline.streak';
  const KEEP_MS = 60000; // how long a player who went keeps their streak here (the game's own window for "the same player back")
  const tier = n => n >= 10 ? 3 : n >= 7 ? 2 : n >= 3 ? 1 : 0;
  const RING = ['', '#ffb347', '#b98cff', '#f0c8ff'];
  const isCss = a => typeof CSSAnimation !== 'undefined' && a instanceof CSSAnimation;
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  /* ------------------------------------------------------------------ the look (ported from the approved preview) */
  const CSS = `
/* kill streak banner (web/streak.js). It sits where the kill feed starts; while it shows, the feed steps down by
   --ks-shift (its height + 4 px) per plate. Its place follows the feed's own (.mp-kills in the game's CSS): keep the two in step */
.mp-ui { --ks-h: 30px; --ks-shift: 34px; --ember-rise: -16px; --ks-ease: ${EASE}; }
.mp-kills { transition: transform 240ms var(--ks-ease); }
.mp-kills.ks-n1 { transform: translateY(var(--ks-shift)); }
.mp-kills.ks-n2 { transform: translateY(calc(2 * var(--ks-shift))); }
.mp-ui.ks-rm .mp-kills { transition: none; }
.ks-slot { position: absolute; left: var(--gl); top: calc(128px + var(--sat)); width: 0; height: 0; }
.mp-ui:not(.live) .ks-slot { display: none; }
.mp-ui.touch .ks-slot { left: calc(var(--gl) + 116px); top: calc(98px + var(--sat)); }
@media (max-width: 760px) {
  .mp-ui { --ks-h: 28px; --ks-shift: 32px; --ember-rise: -9px; }
  .ks-slot { top: calc(182px + var(--sat)); }
  .mp-ui.touch .ks-slot { top: calc(162px + var(--sat)); }
}
.ks-row { position: absolute; left: 0; top: 0; transform: translateY(calc(var(--i, 0) * var(--ks-shift))); transition: transform 240ms var(--ks-ease); will-change: transform; }
.ks-rm .ks-row { transition: none; }

.ks { position: absolute; left: 0; top: 0; width: max-content; height: var(--ks-h); will-change: transform, opacity; }
.ks-plate { position: relative; display: flex; align-items: center; gap: 8px; height: 100%; padding: 0 11px 0 9px; transform-origin: 0 50%; will-change: transform;
  font: 700 14px/1 var(--f-label); letter-spacing: .09em; text-transform: uppercase; white-space: nowrap; color: var(--bone); }
/* plate: the feed's own dark plate, then one tint per tier on top (crossfaded with opacity only) */
.ks-base, .ks-tint { position: absolute; inset: 0; pointer-events: none; }
.ks-base { background: linear-gradient(90deg, rgba(11, 13, 15, .9), rgba(11, 13, 15, .64)); }
.ks-tint { opacity: 0; }
.ks-tint.t1 { background: linear-gradient(90deg, rgba(82, 50, 10, .94), rgba(11, 13, 15, 0) 92%); box-shadow: inset 3px 0 0 #ffb347, inset 0 0 0 1px rgba(255, 179, 71, .42); }
.ks-tint.t2 { background: linear-gradient(90deg, rgba(52, 24, 98, .94), rgba(11, 13, 15, 0) 92%); box-shadow: inset 3px 0 0 #a66bff, inset 0 0 0 1px rgba(166, 107, 255, .5); }
.ks-tint.t3 { background: linear-gradient(90deg, rgba(84, 28, 128, .96), rgba(40, 14, 66, .82) 22%, rgba(24, 12, 40, .5) 70%, rgba(11, 13, 15, 0)); box-shadow: inset 3px 0 0 #e7b8ff, inset 0 0 0 1px rgba(224, 176, 255, .72); }
.ks[data-tier="1"] .t1, .ks[data-tier="2"] .t2, .ks[data-tier="3"] .t3 { opacity: 1; }
.ks-plate > b, .ks-fire, .ks-num { position: relative; }
.ks-name { max-width: 150px; overflow: hidden; text-overflow: ellipsis; text-shadow: 0 1px 0 rgba(0, 0, 0, .7); }
/* the count: display face, room for two digits so 9 -> 10 never resizes the plate */
.ks-num { display: block; min-width: 2ch; height: 26px; overflow: hidden; font: 900 23px/26px var(--f-display); letter-spacing: .02em; font-variant-numeric: tabular-nums; color: var(--bone); text-shadow: 0 1px 0 rgba(0, 0, 0, .6); }
.ks-num .d { position: absolute; left: 0; top: 0; will-change: transform, opacity; }
.ks-num .sizer { visibility: hidden; }

/* the fire: three flame drawings per tier, each part an HTML layer so the flicker runs on the compositor */
.ks-fire { flex: none; width: 18px; height: 100%; will-change: transform; transform-origin: 50% 82%; }
.ks .fl { position: absolute; left: 50%; bottom: 5px; width: 14px; height: 18px; margin-left: -7px; display: none; transform-origin: 50% 100%; will-change: transform, opacity; }
.ks .fl3 { width: 18px; height: 23px; margin-left: -9px; bottom: 3px; }
.ks[data-tier="1"] .fl1, .ks[data-tier="2"] .fl2, .ks[data-tier="3"] .fl3, .ks .fl.leaving { display: block; }
.ks .fl i { position: absolute; inset: 0; transform-origin: 50% 100%; will-change: transform; }
.ks .fl svg { display: block; width: 100%; height: 100%; overflow: visible; }
.ks .fl .o path { stroke: rgba(0, 0, 0, .55); stroke-width: 1.3; paint-order: stroke; stroke-linejoin: round; }
.ks .fl1 .o { color: #ff6a1f; } .ks .fl1 .m { color: #ffb347; } .ks .fl1 .c { color: #fff3d1; }
.ks .fl2 .o { color: #8c4bff; } .ks .fl2 .m { color: #c48dff; } .ks .fl2 .c { color: #f7efff; }
.ks .fl3 .o { color: #b44bff; } .ks .fl3 .m { color: #eaa8ff; } .ks .fl3 .c { color: #ffffff; }
.ks .fl path { fill: currentColor; }

/* flicker: three layers on unrelated periods so the loop never visibly repeats */
.ks .fl .o { animation: ks-flk-o .74s ease-in-out infinite alternate; }
.ks .fl .m { animation: ks-flk-m .53s ease-in-out infinite alternate; }
.ks .fl .c { animation: ks-flk-c .39s ease-in-out infinite alternate; }
.ks .fl2 .o { animation-duration: .66s; } .ks .fl2 .m { animation-duration: .47s; } .ks .fl2 .c { animation-duration: .35s; }
.ks .fl3 .o { animation-name: ks-flk-o3; animation-duration: .5s; } .ks .fl3 .m { animation-name: ks-flk-m3; animation-duration: .37s; } .ks .fl3 .c { animation-duration: .29s; }
@keyframes ks-flk-o { 0% { transform: scale(1, 1) skewX(0deg); } 35% { transform: scale(.95, 1.06) skewX(-3deg); } 70% { transform: scale(1.03, .97) skewX(2deg); } 100% { transform: scale(.97, 1.04) skewX(-1deg); } }
@keyframes ks-flk-m { 0% { transform: scale(1, .96) skewX(2deg); } 45% { transform: scale(.94, 1.08) skewX(-2deg); } 100% { transform: scale(1.02, 1) skewX(3deg); } }
@keyframes ks-flk-c { 0% { transform: translateY(0) scale(1, 1); } 50% { transform: translateY(-.5px) scale(.9, 1.1); } 100% { transform: translateY(.3px) scale(1.05, .94); } }
@keyframes ks-flk-o3 { 0% { transform: scale(1, 1) skewX(0deg); } 30% { transform: scale(.93, 1.09) skewX(-4deg); } 65% { transform: scale(1.05, .95) skewX(3deg); } 100% { transform: scale(.96, 1.06) skewX(-2deg); } }
@keyframes ks-flk-m3 { 0% { transform: scale(1, .94) skewX(3deg); } 40% { transform: scale(.92, 1.1) skewX(-3deg); } 100% { transform: scale(1.04, 1) skewX(4deg); } }

/* tier 3 only: a soft glow and four embers (2 px squares, the HUD's own pip shape) */
.ks-glow { position: absolute; left: 50%; bottom: 0; width: 38px; height: 38px; margin-left: -19px; display: none; pointer-events: none; }
.ks-glow i { position: absolute; inset: 0; border-radius: 50%; background: radial-gradient(closest-side, rgba(208, 120, 255, .62), rgba(208, 120, 255, .18) 60%, rgba(208, 120, 255, 0)); animation: ks-glow 1.3s ease-in-out infinite alternate; will-change: transform, opacity; }
@keyframes ks-glow { from { opacity: .45; transform: scale(.92); } to { opacity: .85; transform: scale(1.06); } }
.ks[data-tier="3"] .ks-glow, .ks-glow.leaving { display: block; }
.ks .em { position: absolute; left: 50%; bottom: 18px; width: 2px; height: 2px; background: #f6dcff; box-shadow: 0 0 0 .5px rgba(0, 0, 0, .35); opacity: 0; display: none; will-change: transform, opacity; animation: ks-ember 1.1s linear infinite; }
.ks[data-tier="3"] .em { display: block; }
.ks .em:nth-of-type(1) { margin-left: -5px; animation-duration: 1.05s; animation-delay: .2s; --dx: -3px; }
.ks .em:nth-of-type(2) { margin-left: 2px; animation-duration: 1.35s; animation-delay: .55s; --dx: 3px; }
.ks .em:nth-of-type(3) { margin-left: -1px; animation-duration: .95s; animation-delay: .9s; --dx: 1px; }
.ks .em:nth-of-type(4) { margin-left: 4px; animation-duration: 1.2s; animation-delay: 1.2s; --dx: -2px; }
@keyframes ks-ember { 0% { opacity: 0; transform: translate(0, 0); } 12% { opacity: 1; } 70% { opacity: .8; } 100% { opacity: 0; transform: translate(var(--dx), var(--ember-rise)); } }
/* the burst at a tier change: a ring, scaled and faded */
.ks-ring { position: absolute; left: 50%; top: 50%; width: 26px; height: 26px; margin: -13px 0 0 -13px; border-radius: 50%; border: 2px solid currentColor; opacity: 0; pointer-events: none; will-change: transform, opacity; }

@media (max-width: 760px) {
  .ks-plate { gap: 7px; font-size: 13px; padding: 0 10px 0 8px; }
  .ks-name { max-width: 96px; }
  .ks-num { height: 24px; font-size: 21px; line-height: 24px; }
  .ks .fl { bottom: 4px; } .ks .fl3 { width: 17px; height: 22px; margin-left: -8.5px; bottom: 3px; }
  .ks-glow { width: 28px; height: 28px; margin-left: -14px; bottom: 1px; }
}

/* reduced motion: no flicker, no travel. The flame stands still, embers are two still pips, the glow holds */
.ks-rm .ks .fl i, .ks-rm .ks-glow i { animation: none; }
.ks-rm .ks .em { animation: none; opacity: .85; }
.ks-rm .ks .em:nth-of-type(1) { transform: translate(-2px, -6px); } .ks-rm .ks .em:nth-of-type(2) { transform: translate(3px, -9px); }
.ks-rm .ks .em:nth-of-type(3), .ks-rm .ks .em:nth-of-type(4) { display: none; }

/* "X ended Y's streak of N": a plain feed line, the possessive joined to the name */
.mp-kl.info .poss { margin-left: -9px; }
@media (max-width: 760px) { .mp-kl.info .poss { margin-left: -7px; } }
`;

  /* ------------------------------------------------------------------ flame drawings, viewBox 0 0 20 26, base at the bottom */
  const P = {
    o: 'M10 .6C11.9 4.2 16.6 7.6 16.6 14.6 16.6 20.8 13.6 25 10 25 6.4 25 3.4 21.4 3.4 16.2 3.4 12.6 5 10.4 6.6 8.4 6.9 10.6 7.6 11.8 8.7 12.3 8.2 8.2 8.6 4.2 10 .6Z',
    m: 'M10.6 7.4C12.2 10.4 14.4 12.8 14.4 17.2 14.4 21.6 12.5 24.2 10 24.2 7.6 24.2 5.7 22 5.7 18.8 5.7 16.2 6.9 14.6 8.1 13.1 8.4 14.6 8.9 15.4 9.7 15.8 9.3 12.8 9.7 9.8 10.6 7.4Z',
    c: 'M10 14.2C11.4 16.2 12.5 17.8 12.5 20.2 12.5 22.6 11.4 24 10 24 8.6 24 7.5 22.8 7.5 20.8 7.5 18.6 8.7 16.6 10 14.2Z',
    o3: 'M10 0C11.4 2.8 12.9 4.4 13.6 6.6 14.6 5.6 15.2 4.3 15.4 2.8 17.7 6.3 18.7 10 18.7 14.6 18.7 21 15 25.2 10 25.2 5 25.2 1.3 21 1.3 15.4 1.3 11.6 2.9 9 4.5 6.8 4.7 8.6 5.4 9.8 6.4 10.6 6.4 6.4 7.8 3 10 0Z',
    m3: 'M10.4 5.6C12.4 9 15.6 11.4 15.6 16.6 15.6 21.4 13.2 24.6 10 24.6 6.8 24.6 4.4 22 4.4 18.2 4.4 15.2 5.9 13.2 7.4 11.6 7.7 13.4 8.4 14.4 9.3 14.8 8.9 11.4 9.3 8.2 10.4 5.6Z',
    c3: 'M10 11.6C12 14.4 13.4 16.6 13.4 19.6 13.4 22.6 12 24.4 10 24.4 8 24.4 6.6 22.8 6.6 20.2 6.6 17.4 8.2 14.8 10 11.6Z',
  };
  const svg = d => `<svg viewBox="0 0 20 26" aria-hidden="true"><path d="${d}"/></svg>`;
  const flame = (t, o, m, c) => `<span class="fl fl${t}"><i class="o">${svg(o)}</i><i class="m">${svg(m)}</i><i class="c">${svg(c)}</i></span>`;
  const FIRE = '<span class="ks-glow"><i></i></span>' + flame(1, P.o, P.m, P.c) + flame(2, P.o, P.m, P.c) + flame(3, P.o3, P.m3, P.c3) +
    '<i class="em"></i><i class="em"></i><i class="em"></i><i class="em"></i><i class="ks-ring"></i>';

  /* ------------------------------------------------------------------ state */
  const game = () => window.__SALTLINE_STREAK_GAME;
  let ctx = null;                 // the match this page counts for: { code, mode, me, round }
  const tab = new Map();          // peer -> { n, tm, at (when n was reached), name, css, gone (when they went, 0 if here), ld (their page load, not kept over a reload of this page) }
  const plates = new Map();       // peer -> the plate on screen
  const leaving = new Set();      // plates on their way out
  let slot = null, ui = null, styled = false, shown = 0, feedT = 0, moveT = 0;
  const mq = matchMedia('(prefers-reduced-motion: reduce)');
  let rm = mq.matches;
  const onRm = () => { rm = mq.matches; if (ui) ui.classList.toggle('ks-rm', rm); };
  if (mq.addEventListener) mq.addEventListener('change', onRm); else if (mq.addListener) mq.addListener(onRm);

  function mount() {
    const G = game(); if (!G) return false;
    if (!styled) { const st = document.createElement('style'); st.id = 'saltline-streak'; st.textContent = CSS; document.head.appendChild(st); styled = true; }
    const u = G.ui();
    if (!slot || ui !== u) { ui = u; slot = mk('div', 'ks-slot'); slot.setAttribute('aria-hidden', 'true'); G.feedBox.after(slot); }
    ui.classList.toggle('ks-rm', rm);
    return true;
  }

  function save() {
    if (!ctx) return;
    const now = Date.now();
    for (const [p, e] of tab) if (e.gone && now - e.gone > KEEP_MS) tab.delete(p);
    const list = [...tab].map(([p, e]) => [p, e.n, e.tm, e.at, e.name || '', e.css || '', e.gone || 0]);
    try { sessionStorage.setItem(KEY, JSON.stringify({ code: ctx.code, me: ctx.me, rd: ctx.round, m: ctx.mode, list })); } catch { /* this page only */ }
  }
  function kept(st) { // this tab's streaks from earlier this round in this room, as the same player; otherwise null
    let o = null; try { o = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { o = null; }
    if (!o || o.code !== st.code || o.me !== st.me || o.rd !== st.roundNow || o.m !== st.mode || !Array.isArray(o.list)) return null;
    return o.list;
  }

  /* ------------------------------------------------------------------ what shows */
  function wanted() {
    const G = game(), me = ctx.me, all = [];
    for (const [p, e] of tab) if (e.n >= 3 && !e.gone && G.here(p)) all.push([p, e]);
    all.sort((a, b) => b[1].n - a[1].n || a[1].at - b[1].at);
    const lead = all.length ? all[0][0] : null;
    // your own on top; someone else's under it only when it is higher than yours
    const mine = tab.get(me);
    if (mine && mine.n >= 3) return lead && lead !== me && all[0][1].n > mine.n ? [me, lead] : [me];
    return lead ? [lead] : [];
  }

  function nameOf(peer) {
    const w = game().who(peer), e = tab.get(peer);
    if (w && e) { e.name = w.name; e.css = w.css; }
    return w || (e && e.name ? { name: e.name, css: e.css || '#e8e4da' } : { name: 'Someone', css: '#e8e4da' });
  }

  /* ------------------------------------------------------------------ one plate */
  function build(peer, n, i) {
    const row = mk('div', 'ks-row'); row.style.setProperty('--i', i);
    const ks = mk('div', 'ks'); ks.dataset.tier = tier(n);
    ks.innerHTML = '<div class="ks-plate"><i class="ks-base"></i><i class="ks-tint t1"></i><i class="ks-tint t2"></i><i class="ks-tint t3"></i>' +
      '<span class="ks-fire">' + FIRE + '</span><b class="ks-name"></b><span class="ks-num"><span class="sizer">00</span></span></div>';
    const d = mk('span', 'd', String(n)); ks.querySelector('.ks-num').appendChild(d);
    ks.querySelector('.ks-ring').style.color = RING[tier(n)];
    row.appendChild(ks);
    const p = { peer, n, i, row, ks, name: ks.querySelector('.ks-name'), plate: ks.querySelector('.ks-plate'), fire: ks.querySelector('.ks-fire'),
      num: ks.querySelector('.ks-num'), d, ring: ks.querySelector('.ks-ring'), glow: ks.querySelector('.ks-glow') };
    paint(p);
    return p;
  }
  function paint(p) { const w = nameOf(p.peer); if (p.name.textContent !== w.name) p.name.textContent = w.name; if (p.name.style.color !== w.css) p.name.style.color = w.css; }

  function enter(p) {
    const { ks } = p;
    if (rm) { ks.animate({ opacity: [0, 1] }, { duration: 160, easing: EASE, fill: 'backwards' }); return; }
    ks.animate({ opacity: [0, 1] }, { duration: 160, delay: 40, easing: EASE, fill: 'backwards' });
    p.plate.animate({ transform: ['translateX(-20px)', 'translateX(0)'] }, { duration: 280, delay: 40, easing: EASE, fill: 'backwards' });
    p.fire.animate({ transform: ['scale(.55)', 'scale(1)'] }, { duration: 300, delay: 110, easing: EASE, fill: 'backwards' });
    p.fire.animate({ opacity: [0, 1] }, { duration: 120, delay: 110, easing: EASE, fill: 'backwards' });
    p.d.animate({ transform: ['translateY(55%)', 'translateY(0)'], opacity: [0, 1] }, { duration: 220, delay: 140, easing: EASE, fill: 'backwards' });
  }
  // the count rolls up: the old number leaves upward, the new one comes up from below, clipped to the box
  function swapNumber(p, n) {
    const old = p.d;
    p.num.querySelectorAll('.d.gone').forEach(e => e.remove());
    old.classList.add('gone'); old.getAnimations().forEach(a => a.cancel());
    const d = mk('span', 'd', String(n)); p.num.appendChild(d); p.d = d;
    if (rm) {
      old.animate({ opacity: [1, 0] }, { duration: 100, easing: EASE, fill: 'forwards' }).onfinish = () => old.remove();
      d.animate({ opacity: [0, 1] }, { duration: 160, delay: 40, easing: EASE, fill: 'backwards' });
      return;
    }
    old.animate({ transform: ['translateY(0)', 'translateY(-60%)'], opacity: [1, 0] }, { duration: 140, easing: EASE, fill: 'forwards' }).onfinish = () => old.remove();
    d.animate({ transform: ['translateY(60%)', 'translateY(0)'], opacity: [0, 1] }, { duration: 220, delay: 40, easing: EASE, fill: 'backwards' });
  }
  // rest -> peak -> rest, starting from wherever a running bump has the plate now
  function pulse(p, el, peak, ms, key) {
    const from = getComputedStyle(el).transform;
    if (p[key]) p[key].cancel();
    p[key] = el.animate([
      { transform: from === 'none' ? 'scale(1)' : from, easing: 'cubic-bezier(.2, 0, .4, 1)' },
      { transform: `scale(${peak})`, offset: .3, easing: EASE },
      { transform: 'scale(1)' },
    ], { duration: ms });
  }
  function bump(p, n) {
    const was = tier(p.n), t = tier(n), newTier = t !== was ? t : 0;
    p.n = n;
    swapNumber(p, n);
    if (newTier) changeTier(p, newTier);
    if (rm) return;
    pulse(p, p.plate, newTier === 3 ? 1.1 : newTier === 2 ? 1.09 : 1.06, newTier === 3 ? 340 : newTier ? 320 : 260, 'pa');
    if (!newTier) {
      const from = getComputedStyle(p.fire).transform;
      if (p.fa) p.fa.cancel();
      p.fa = p.fire.animate([
        { transform: from === 'none' ? 'scale(1, 1)' : from },
        { transform: 'scale(.92, 1.3)', offset: .25 },
        { transform: 'scale(1, 1)' },
      ], { duration: 300, easing: EASE });
    }
  }
  function changeTier(p, t) {
    const { ks } = p, was = +ks.dataset.tier;
    const oldF = ks.querySelector('.fl' + was), newF = ks.querySelector('.fl' + t);
    const oldT = ks.querySelector('.t' + was), newT = ks.querySelector('.t' + t);
    ks.querySelectorAll('.fl.leaving').forEach(f => { f.classList.remove('leaving'); f.getAnimations().forEach(a => { if (!isCss(a)) a.cancel(); }); });
    if (oldF) oldF.classList.add('leaving');
    ks.dataset.tier = t;
    p.ring.style.color = RING[t];
    const fade = rm ? 240 : 320;
    if (oldT) oldT.animate({ opacity: [1, 0] }, { duration: fade, easing: EASE });
    newT.animate({ opacity: [0, 1] }, { duration: fade, easing: EASE, fill: 'backwards' });
    if (t === 3) p.glow.animate({ opacity: [0, 1] }, { duration: rm ? 240 : 400, delay: rm ? 0 : 60, easing: EASE, fill: 'backwards' });
    const settle = () => { if (!oldF) return; oldF.classList.remove('leaving'); oldF.getAnimations().forEach(a => { if (!isCss(a)) a.cancel(); }); };
    if (rm) {
      if (oldF) oldF.animate({ opacity: [1, 0] }, { duration: 240, easing: EASE, fill: 'forwards' }).onfinish = settle;
      newF.animate({ opacity: [0, 1] }, { duration: 240, easing: EASE, fill: 'backwards' });
      return;
    }
    if (oldF) oldF.animate({ transform: ['scale(1, 1)', 'scale(1.05, 1.35)'], opacity: [1, 0] }, { duration: 200, easing: EASE, fill: 'forwards' }).onfinish = settle;
    newF.animate({ transform: ['scale(.5)', 'scale(1)'], opacity: [0, 1] }, { duration: 340, delay: 60, easing: EASE, fill: 'backwards' });
    p.ring.animate({ transform: ['scale(.6)', 'scale(1.9)'], opacity: [.8, 0] }, { duration: 460, easing: EASE });
  }
  function exit(p) {
    const { ks } = p;
    leaving.add(p);
    // freeze where it is, then leave from there
    const plateNow = getComputedStyle(p.plate).transform, opNow = getComputedStyle(ks).opacity, fireNow = getComputedStyle(p.fire).transform, fireOp = getComputedStyle(p.fire).opacity;
    ks.getAnimations({ subtree: true }).forEach(a => { if (!isCss(a) && !(a.effect && a.effect.target && a.effect.target.classList.contains('d'))) a.cancel(); });
    const done = () => { p.row.remove(); leaving.delete(p); };
    if (rm) { ks.animate({ opacity: [opNow, 0] }, { duration: 160, easing: EASE, fill: 'forwards' }).onfinish = done; return; }
    p.fire.animate({ transform: [fireNow === 'none' ? 'scale(1, 1)' : fireNow, 'scale(1.1, .2)'], opacity: [fireOp, 0] }, { duration: 140, easing: EASE, fill: 'forwards' });
    p.plate.animate({ transform: [plateNow === 'none' ? 'translateX(0)' : plateNow, 'translateX(-14px)'] }, { duration: 200, easing: EASE, fill: 'forwards' });
    ks.animate({ opacity: [opNow, 0] }, { duration: 200, easing: EASE, fill: 'forwards' }).onfinish = done;
  }
  function drop(p) { p.ks.getAnimations({ subtree: true }).forEach(a => { if (!isCss(a)) a.cancel(); }); p.row.remove(); leaving.delete(p); }

  /* ------------------------------------------------------------------ the plates and the feed under them */
  // anim false: everything goes to its place at once (joining, leaving)
  function render(anim) {
    if (!mount()) return;
    const want = ctx ? wanted() : [];
    for (const [peer, p] of [...plates]) if (!want.includes(peer)) { plates.delete(peer); if (anim) exit(p); else drop(p); }
    if (!anim) for (const p of [...leaving]) drop(p);
    const later = []; // moves that wait for a fade to finish (reduced motion)
    want.forEach((peer, i) => {
      const e = tab.get(peer);
      let p = plates.get(peer);
      if (!p) {
        for (const q of [...leaving]) if (q.peer === peer) drop(q);
        p = build(peer, e.n, i); plates.set(peer, p); slot.appendChild(p.row);
        if (anim) enter(p);
        return;
      }
      paint(p);
      if (p.i !== i) {
        const rise = i < p.i; // a plate above it went: it moves up once that one has faded, as the feed does
        p.i = i;
        if (anim && rise && rm) later.push(() => p.row.style.setProperty('--i', i));
        else { p.row.style.transitionDelay = anim && rise ? '120ms' : '0ms'; p.row.style.setProperty('--i', i); }
      }
      if (e.n !== p.n) { if (anim) bump(p, e.n); else { drop(p); const q = build(peer, e.n, i); plates.set(peer, q); slot.appendChild(q.row); } }
    });
    // the feed steps down by one plate per plate shown, and back up when one goes (after the plate has faded)
    const box = game().feedBox, n = want.length;
    const step = () => { box.classList.toggle('ks-n1', n === 1); box.classList.toggle('ks-n2', n === 2); };
    clearTimeout(feedT); clearTimeout(moveT);
    if (!anim) { box.style.transition = 'none'; step(); void box.offsetWidth; box.style.transition = ''; box.style.transitionDelay = ''; }
    else if (n < shown && rm) { feedT = setTimeout(step, 160); }
    else if (n < shown) { box.style.transitionDelay = '120ms'; step(); feedT = setTimeout(() => { box.style.transitionDelay = ''; }, 400); }
    else { box.style.transitionDelay = ''; step(); }
    if (later.length) moveT = setTimeout(() => later.forEach(f => f()), 160);
    shown = n;
  }

  /* ------------------------------------------------------------------ "X ended Y's streak of N" */
  function endedLine(killer, victim, n) {
    const G = game(), K = nameOf(killer), V = nameOf(victim);
    const row = G.el('div', 'mp-kl info');
    row.appendChild(G.nameEl(K, 'kn')); row.appendChild(G.el('span', '', 'ended'));
    row.appendChild(G.nameEl(V, 'vn')); row.appendChild(G.el('span', 'poss', `'s streak of ${n}`));
    G.pushRow(row, 5500);
  }

  /* ------------------------------------------------------------------ what the game tells us */
  // the page is in a match, and ctx is that match (a page that loaded after joining catches up here)
  function sync() {
    const G = game(); if (!G) return false;
    const st = G.state();
    if (!st.live) { if (ctx) api.leave(); return false; }
    if (!ctx || ctx.code !== st.code || ctx.me !== st.me || ctx.mode !== st.mode) api.join();
    else if (ctx.round !== st.round) api.round();
    return true;
  }

  const api = {
    join() {
      const G = game(); if (!G) return;
      const st = G.state(); if (!st.live) return;
      ctx = { code: st.code, mode: st.mode, me: st.me, round: st.round };
      tab.clear();
      const list = kept(st), now = Date.now();
      if (list) for (const [p, n, tm, at, name, css, gone] of list) {
        if (typeof p !== 'string' || !(n > 0)) continue;
        const here = p === st.me || G.here(p);
        if (here && tm !== G.teamOf(p)) continue; // changed team: a fresh start
        tab.set(p, { n: n | 0, tm, at: +at || now, name: String(name || ''), css: String(css || ''), gone: here ? 0 : (+gone || now), ld: here && p !== st.me ? G.ldOf(p) : '' });
      }
      // the player's own streak stands at once; another player's comes in when their game is seen again
      save(); render(false);
    },
    leave() {
      ctx = null; tab.clear();
      try { sessionStorage.removeItem(KEY); } catch { /* fine */ }
      render(false);
    },
    round() {
      const G = game(); if (!G || !ctx) return;
      ctx.round = G.state().round; tab.clear(); save(); render(true);
    },
    down(killer, victim) {
      if (!sync()) return;
      const G = game(), v = tab.get(victim);
      if (killer === victim) killer = '';
      if (v && v.n >= 3 && killer) endedLine(killer, victim, v.n);
      tab.delete(victim);
      if (killer) {
        const tm = G.teamOf(killer);
        let e = tab.get(killer);
        if (!e || e.tm !== tm) e = { n: 0, tm, at: 0, name: '', css: '', gone: 0, ld: '' };
        e.n++; e.at = Date.now(); e.gone = 0; e.ld = G.ldOf(killer);
        tab.set(killer, e);
      }
      save(); render(true);
    },
    gone(peer) {
      if (!ctx) return;
      const e = tab.get(peer); if (!e) return;
      e.gone = Date.now(); save(); render(true);
    },
    back(peer) {
      // the game reads the newcomer's presence (their team) right after this; look once it has
      setTimeout(() => {
        if (!sync()) return;
        const e = tab.get(peer); if (!e) return;
        const G = game(), tm = G.teamOf(peer), ld = G.ldOf(peer);
        // too long away, back on the other side, or back from the same page load (they left the match and joined again)
        if ((e.gone && Date.now() - e.gone > KEEP_MS) || tm !== e.tm || (e.ld && ld && ld === e.ld)) tab.delete(peer);
        else { e.gone = 0; e.ld = ld; } // a reload (a new page load), or not known: the streak stands
        save(); render(true);
      }, 0);
    },
    // for checks: every streak this page counts, and what it shows
    debug() {
      return {
        ctx: ctx && { ...ctx }, streaks: Object.fromEntries([...tab].map(([p, e]) => [p, { n: e.n, tm: e.tm, gone: !!e.gone }])),
        plates: [...plates.values()].sort((a, b) => a.i - b.i).map(p => ({ peer: p.peer, n: p.n, tier: +p.ks.dataset.tier, name: p.name.textContent })),
        leaving: leaving.size, rm,
      };
    },
  };
  window.__SALTLINE_STREAK = api;
  // loaded after the page already joined (a quick reload straight back into the match)
  try { if (game() && game().state().live) api.join(); } catch (e) { console.error('[streak] ' + e); }
})();
