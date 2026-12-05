/* Saltline's ping and frame rate: a small line in the corner of the match HUD, "PING 23 MS   FPS 60".

   Shown only in a match, while playing (not on the menus or the pause screen). It sits under the minimap: at the right on a
   mouse and keyboard, at the left on a touch screen, where the minimap is.

   Ping is the real round trip to the room's server. The room answers the text "ping" with "pong" by itself, without
   waking (src/worker.js, setWebSocketAutoResponse), and web/net.js sends one every 20 s to keep the line open. This
   file finds the room's socket as net.js uses it (the first message net.js sends through it, so nothing in net.js
   changes), sends a ping every 2.5 s while a match is on, and times each pong. Pongs come back in order, so every ping
   sent through that socket, net.js's included, is timed against its own pong. net.js already drops "pong" before it
   reads a message, so the game never sees one.

   The frame rate counts this page's animation frames over the last second, read twice a second. Nothing here runs per
   frame but a counter; the text is written at most twice a second, and only when it changes. Loaded by web/net.js. */
(() => {
  'use strict';
  const PING_EVERY = 2500, GIVE_UP = 10000, TICK = 500;
  // good, fair, poor: the game's own bone, amber and red
  const pingLevel = ms => (ms < 80 ? 0 : ms < 150 ? 1 : 2), fpsLevel = f => (f >= 50 ? 0 : f >= 30 ? 1 : 2);

  /* ------------------------------------------------------------------ the room's socket, and its round trips */
  let sock = null, sent = [], rtt = null, lastPing = 0;
  const isRoom = ws => typeof ws.url === 'string' && /\/api\/rooms\/[^/?]+\/ws/.test(ws.url);
  function adopt(ws) {
    sock = ws; sent = []; rtt = null;
    ws.addEventListener('message', e => {
      if (e.data !== 'pong' || ws !== sock) return;
      const t0 = sent.shift(); if (t0 != null) rtt = performance.now() - t0;
    });
  }
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    if (this !== sock && isRoom(this)) adopt(this);
    if (this === sock && data === 'ping') sent.push(performance.now());
    return send.apply(this, arguments);
  };
  function ping(now) {
    if (!sock || sock.readyState !== 1) { rtt = null; return; }
    if (sent.length && now - sent[0] > GIVE_UP) { sent = []; rtt = null; }        // lost on the way: start again
    if (sent.length || now - lastPing < PING_EVERY) return;
    lastPing = now;
    try { sock.send('ping'); } catch { /* the socket is closing: a new one is taken up on its first message */ }
  }

  /* ------------------------------------------------------------------ frames */
  let frames = 0;
  const count = () => { frames++; requestAnimationFrame(count); };
  requestAnimationFrame(count);
  const win = [];                                                                 // [time, frames] at each tick, the last second of them

  /* ------------------------------------------------------------------ the line */
  const css = `
    .hs { position: absolute; right: var(--gr); top: calc(170px + var(--sat)); display: none; gap: 14px; pointer-events: none;
      font: 600 11px/1 var(--f-label); letter-spacing: .26em; text-transform: uppercase; color: rgba(232, 228, 218, .72); text-shadow: var(--shadow); white-space: nowrap; }
    .hs.on { display: flex; }
    .hs span { display: flex; align-items: baseline; gap: 6px; }
    .hs b { font: 500 11px/1 var(--f-mono); font-variant-numeric: tabular-nums; letter-spacing: .04em; color: var(--bone); min-width: 3ch; text-align: right; }
    .hs b.l1 { color: var(--signal); } .hs b.l2 { color: var(--alarm); }
    .hs i { font-style: normal; letter-spacing: .1em; color: var(--bone-dim); margin-left: -2px; }
    /* where the line goes before the minimap is there to place it by (see place): under it, at the right or, on a touch screen, at the left */
    .hs.hs-touch { right: auto; left: var(--gl); top: calc(208px + var(--sat)); flex-direction: column; gap: 6px; }   /* one under the other: the kill feed starts just right of the minimap's column */`;
  let el = null, pingB = null, fpsB = null, shown = false, touch = null, txt = { p: '', f: '', pl: -1, fl: -1 };
  function build() {
    const ui = document.getElementById('ui'); if (!ui) return false;
    const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);
    el = document.createElement('div'); el.className = 'hs'; el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<span>Ping<b>-</b><i>ms</i></span><span>FPS<b>-</b></span>';
    [pingB, fpsB] = el.querySelectorAll('b');
    ui.appendChild(el);
    return true;
  }
  /* Under the minimap, wherever the HUD's rules put it for this screen. Its box is read only when that can change (a new
     window size, a switch between touch and mouse), never every tick; the CSS above is the fallback. */
  let placed = false;
  addEventListener('resize', () => { placed = false; });
  function place() {
    const map = document.querySelector('.mp-map'), r = map && map.getBoundingClientRect();
    if (!r || r.height < 20) { el.style.top = el.style.left = el.style.right = ''; return; }     // not laid out yet: the next tick tries again
    placed = true;
    el.style.top = Math.round(r.bottom + 8) + 'px';
    if (touch) { el.style.left = Math.round(r.left) + 'px'; el.style.right = 'auto'; } else { el.style.right = Math.round(innerWidth - r.right) + 'px'; el.style.left = 'auto'; }
  }
  function inMatch() {
    try { const M = window.__SALTLINE_MATCH, G = window.__G; return !!(M && M.live && G && G.game && G.game.state === 'playing'); } catch { return false; }
  }
  function tick() {
    const now = performance.now(), on = inMatch();
    if (on) ping(now);
    win.push([now, frames]); while (win.length > 3) win.shift();                // three ticks: the last second
    if (!el && !build()) return;
    if (on !== shown) { shown = on; el.classList.toggle('on', on); }
    if (!on) return;
    const t = !!(window.__G && window.__G.input && window.__G.input.touch);
    if (t !== touch) { touch = t; el.classList.toggle('hs-touch', t); placed = false; }
    if (!placed) place();
    const [t0, f0] = win[0], fps = now > t0 ? Math.round(((frames - f0) * 1000) / (now - t0)) : 0;
    const p = rtt == null ? '-' : String(Math.round(rtt)), f = win.length > 1 ? String(fps) : '-';
    const pl = rtt == null ? 0 : pingLevel(rtt), fl = win.length > 1 ? fpsLevel(fps) : 0;
    if (p !== txt.p) { txt.p = p; pingB.textContent = p; }
    if (f !== txt.f) { txt.f = f; fpsB.textContent = f; }
    if (pl !== txt.pl) { txt.pl = pl; pingB.className = pl ? 'l' + pl : ''; }
    if (fl !== txt.fl) { txt.fl = fl; fpsB.className = fl ? 'l' + fl : ''; }
  }
  setInterval(tick, TICK);
  window.__SALTLINE_HUDSTATS = { get ping() { return rtt == null ? null : Math.round(rtt); }, get fps() { return txt.f === '-' ? null : +txt.f; } };
})();
