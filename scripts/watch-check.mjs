// Watching a private room, played for real in a headless browser. Four stories at once:
//   story    a player in the lobby presses Watch, flies with real keys, follows two agents who fight, sees the kill feed and the
//            same scores as they do, pauses, stays through the end of a round, a change of map and a reload, and goes back to play
//   full     ten players: the room is full for playing and says it can be watched; the watcher sees all ten, follows them from Team
//            deathmatch to Deathmatch, and lets go of a player who leaves; nothing they do reaches the players
//   edges    on every map (one page each, in turn): thousands of steps at full speed never leave the map, the ceiling or enter a wall
//   beta     a Beta room is watched in Beta, with the new soldiers
// Two minutes or so. Needs `npm run dev` running, Chrome and Node 22:
//   node scripts/watch-check.mjs [http://localhost:8787]     (CHROME=/path  ONLY=story,full,edges,beta  SHOTS=folder for pictures)
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = process.argv[2] || 'http://localhost:8787', sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = mkdtempSync(join(tmpdir(), 'saltline-watch-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--mute-audio', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', ...(process.env.CHROME_ARGS || '').split(' ').filter(Boolean), 'about:blank'], { stdio: 'ignore' });
let failed = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) failed++; return c; };
const end = () => { chrome.kill('SIGKILL'); setTimeout(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* fine */ } process.exit(failed ? 1 : 0); }, 400); };
for (const e of ['uncaughtException', 'unhandledRejection']) process.on(e, x => { console.error(x); failed++; end(); });
let port = ''; for (let i = 0; i < 80 && !port; i++) { try { port = readFileSync(join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { await sleep(250); } }
if (!port) throw new Error('Chrome did not start: set CHROME');

// every page's clock is moved on so that a round has just begun (net.js sets it by the room's hello, so that is moved too). A
// story can move its pages on again, to the end of the round, with to(seconds into the round)
const SHIFT = 312000 - Date.now() % 310000;
async function tab(url, { w = 640, h = 360, storage = '' } = {}) {
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json(), ws = new WebSocket(t.webSocketDebuggerUrl), wait = new Map(), errors = []; let n = 0;
  await new Promise(r => { ws.onopen = r; });
  ws.onmessage = e => { const m = JSON.parse(e.data); if (wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console: ' + m.params.args.map(a => a.value || a.description).join(' ')); };
  const send = (method, params = {}) => new Promise(r => { wait.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  await send('Runtime.enable'); await send('Page.enable'); await send('Emulation.setFocusEmulationEnabled', { enabled: true }); await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `{ let more = 0; try { more = +sessionStorage.getItem('check.shift') || 0; } catch {} window.__shift = ${SHIFT} + more; const now = Date.now.bind(Date); Date.now = () => now() + window.__shift; const parse = JSON.parse; JSON.parse = function (...a) { const m = parse.apply(this, a); if (m && m.t === 'hello' && typeof m.now === 'number') m.now += window.__shift; return m; }; ${storage} }` });
  await send('Page.navigate', { url });
  const js = async x => { const r = (await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, userGesture: true })).result; if (r?.exceptionDetails) errors.push('check: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r?.result?.value; };
  const vk = { KeyW: 87, KeyE: 69, KeyQ: 81, KeyC: 67, KeyP: 80, Space: 32, Tab: 9 }, key = (type, code) => send('Input.dispatchKeyEvent', { type, code, key: code === 'Space' ? ' ' : code.replace('Key', '').toLowerCase(), windowsVirtualKeyCode: vk[code] || 0 });
  const frames = n => js(`new Promise(r => { let n = ${n}; const f = () => (n-- > 0 ? requestAnimationFrame(f) : r(1)); f(); })`);   // by the page's own frames and the game's own seconds: a slow computer misses nothing
  const until = async (x, s) => { for (let i = 0; i < s * 4; i++) { let v = false; try { v = await js(x); } catch { /* reloading */ } if (v) return true; await sleep(250); } return false; };
  return { errors, js, send, until, close: () => send('Page.close'), reload: () => send('Page.reload'), frames, hold: async (code, s) => { await key('keyDown', code); await js(`new Promise(r => { const t = __G.time.t, f = () => (__G.time.t - t >= ${s} ? r(1) : requestAnimationFrame(f)); f(); })`); await key('keyUp', code); await frames(2); }, press: async code => { await key('keyDown', code); await frames(3); await key('keyUp', code); await frames(3); },
    click: async sel => { const p = await js(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) return null; const r = b.getBoundingClientRect(); return r.width ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`); if (!p) return false; for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', clickCount: 1 }); return true; },
    shot: async name => { if (!process.env.SHOTS) return; const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 86 }); writeFileSync(join(process.env.SHOTS, name + '.jpg'), Buffer.from(r.result.data, 'base64')); } };
}
const room = async (body) => (await (await fetch(base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()).code, info = async code => (await fetch(`${base}/api/rooms/${code}`)).json();
const WATCHING = `!!(window.__SALTLINE_MATCH && __SALTLINE_MATCH.watching && __G.game.state === 'playing')`, PLAYING = `!!(window.__SALTLINE_MATCH && __SALTLINE_MATCH.live)`, at = `__SALTLINE_WATCH.state()`, seen = `[...__SALTLINE_MATCH.players()].filter(R => R.visible).length`;
const QUIET = `(window.__draw = window.__draw || __G.render.frame, __G.render.frame = () => {}, 1)`, DRAW = `(window.__draw && (__G.render.frame = window.__draw), 1)`;
const text = sel => `((document.querySelector(${JSON.stringify(sel)}) || {}).textContent || '')`, shown = sel => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; })()`;
const clean = (name, l) => { const e = l.flatMap(t => t.errors); ok(!e.length, `${name}: no page threw or logged an error` + (e.length ? ':\n     ' + [...new Set(e)].slice(0, 5).join('\n     ') : '')); };

// a player without a browser: a socket that says where it stands, ten times a second
async function stand(code, i, d) {
  const peer = 'stand' + String(i).padStart(4, '0'), ws = new WebSocket(`${base.replace(/^http/, 'ws')}/api/rooms/${code}/ws?peer=${peer}&uid=stand-${i}`, { headers: { 'cf-connecting-ip': '192.0.2.' + (10 + i) } }), got = [];
  await new Promise(r => { ws.onmessage = e => { if (e.data !== 'pong') { const m = JSON.parse(e.data); got.push(m); if (m.t === 'hello') r(); } }; });
  const say = x => ws.send(JSON.stringify({ t: 'p', d: x })); say({ ln: 0, st: 1, w: 0, hp: 100, k: 0, d: 0, r: [0, 0], ...d }); let a = i; const T = setInterval(() => { a += .05; if (d.p) say({ p: [+(d.p[0] + Math.cos(a)).toFixed(2), d.p[1], +(d.p[2] + Math.sin(a)).toFixed(2)], r: [+a.toFixed(2), 0] }); }, 100);
  return { peer, got, say, close: () => { clearInterval(T); ws.close(); } };
}

const stories = {
  async story() {
    const code = await room({ map: 'alpine', mode: 'dm' }), link = `${base}/r/${code}`;
    const me = await tab(link, { w: 1280, h: 720 }), [a, b] = await Promise.all(['Hunter', 'Walker'].map(n => tab(`${link}?agent=1&name=${n}`)));
    const in_ = await Promise.all([a, b].map(t => t.until(PLAYING, 60)));
    if (!ok(in_.every(Boolean) && await me.until(shown('[data-act="watch"]'), 30), `two agents play in room ${code}; a third player is in its lobby`)) return [me, a, b];
    const id = await me.js(`sessionStorage.getItem('saltline.peer')`);
    ok((await me.js(`document.querySelector('[data-fe="r-agent"]').getAttribute('href')`)) === `/r/${code}?agent=1`, `the lobby has a way in for agents, to this room`);
    await me.shot('lobby'); await me.click('[data-act="watch"]');
    if (!ok(await me.until(WATCHING, 60), 'Watch in the lobby: the match is on the screen')) return [me, a, b];
    let i = await info(code); for (let k = 0; k < 20 && i.players !== 2; k++) { await sleep(250); i = await info(code); } ok(i.players === 2 && i.watching === 1, `the watcher's place among the players is free again (${i.players} players, ${i.watching} watching)`);
    ok(await a.js(`[...__SALTLINE_MATCH.players()].length`) === 1 && await a.until(`/2 in this match · 1 watching/.test(${text('.net-online')})`, 5), 'the players see each other only, and "1 watching"');
    ok(await me.until(`${seen} === 2`, 10) && await me.until(`document.querySelectorAll('.mp-tag.on.ally').length === 2`, 15), 'the watcher sees both, each with a name and health');
    ok(!await me.js(`${shown('.h-ammo')} || ${shown('.h-health')} || ${shown('.mp-frag')} || ${shown('.mp-knife')} || !!__G.weapon.root.visible`), 'no gun, health, grenades or knife of its own');
    await me.shot('free');
    // real keys. Without a graphics card a picture takes half a second: none are drawn meanwhile
    await me.js(QUIET); const p0 = await me.js(at); await me.hold('KeyW', 1.2); const p1 = await me.js(at); await me.hold('Space', 1); const p2 = await me.js(at); await me.hold('KeyC', 1); const p3 = await me.js(at);
    ok(Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z) > 4 && p2.y > p1.y + 1 && p3.y < p2.y - 1, `W flies, Space goes up, C goes down (${Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z).toFixed(1)} m, +${(p2.y - p1.y).toFixed(1)}, ${(p3.y - p2.y).toFixed(1)})`);
    await me.press('KeyE'); const t1 = (await me.js(at)).target; await me.press('KeyE'); const t2 = (await me.js(at)).target; await me.press('KeyQ'); const t3 = (await me.js(at)).target;
    ok(t1 && t2 && t1 !== t2 && t3 === t1, `E and Q go through the players (${t1}, ${t2}, ${t3})`);
    ok(await me.until(`(() => { const s = ${at}, R = [...__SALTLINE_MATCH.players()].find(q => q.name === s.target); return R && R.alive && Math.hypot(R.pos.x - s.x, R.pos.y + 1.6 - s.y, R.pos.z - s.z) < 5; })()`, 12), 'the camera stays behind the player it follows');
    await me.js(DRAW); await sleep(1500); await me.shot('follow'); await me.js(QUIET); await me.hold('KeyW', .5); ok((await me.js(at)).target === null, 'moving flies off from there');
    // the fight, as everybody counts it. Nothing the watcher does is a shot
    await me.js(`(window.__fired = 0, __G.events.on('weapon:fire', () => window.__fired++), 1)`); const click = async () => { for (const type of ['mousePressed', 'mouseReleased']) { await me.send('Input.dispatchMouseEvent', { type, x: 640, y: 300, button: 'left', clickCount: 1 }); await me.frames(3); } return (await me.js(at)).target; };
    const c1 = await click(), c2 = await click(), c3 = await click(); ok(c1 === null && c2 && c3 && c3 !== c2, `the first click takes the mouse; the next ones follow a player (${c1}, ${c2}, ${c3})`);
    await a.js(`agent.do('attack')`); await b.js(`agent.do('hold on')`);
    ok(await a.until(`agent.status().kills > 0`, 75) && await me.until(`/Hunter/.test(${text('.mp-kills')})`, 8), 'a kill shows in the feed'); await a.js(`(agent.do('hold on'), agent.do('stop'))`); await sleep(1200);
    const mine = JSON.parse(await me.js(`JSON.stringify([...__SALTLINE_MATCH.players()].map(R => [R.name, R.k, R.d]).sort())`)), theirs = [[a, 'Hunter [AI]'], [b, 'Walker [AI]']], own = []; for (const [t, n] of theirs) { const s = await t.js(`(({ kills, deaths }) => [kills, deaths])(agent.status())`); own.push([n, ...s]); }
    ok(JSON.stringify(mine) === JSON.stringify(own.sort()), `the same scores as the players count (${JSON.stringify(mine)})`);
    ok(await me.js(`window.__fired`) === 0 && await me.js(`__G.player.health`) === 100, 'a click fires nothing, and nothing hurts the watcher');
    // pause
    await me.js(DRAW); await me.press('KeyP'); await sleep(1500); ok(await me.js(`__G.game.state`) === 'paused' && await me.js(`/watching/i.test(${text('#ui [data-s="paused"] .mp-pause-note:not(.mp-stat)')}) && /watch link/i.test(${text('.net-invite small')}) && !${shown('[data-net-switch]')} && !${shown('.net-colors.pause')} && !${shown('.wt.on')}`), 'the pause screen says so, with a link to watch, and nothing about a team or a colour'); await me.shot('pause');
    await me.press('KeyP'); await me.until(WATCHING, 5);
    // the end of the round: every page six seconds before it
    const jump = 294000 - await me.js(`Date.now() % 310000`), r0 = await me.js(`__SALTLINE_MATCH.round`); for (const t of [me, a, b]) await t.js(`(window.__shift += ${jump}, sessionStorage.setItem('check.shift', ${jump}), 1)`);
    ok(await me.until(shown('.mp-board.on'), 15) && await me.js(`document.querySelectorAll('.mp-board .mp-row').length >= 2 && !/\\(you\\)/.test(${text('.mp-board')})`), 'the round ends: the board, with the players and nobody called you'); await me.shot('board');
    await me.js(QUIET); const f0 = await me.js(at); await me.hold('KeyW', .8); const f1 = await me.js(at); ok(Math.hypot(f1.x - f0.x, f1.z - f0.z) > 1, 'the camera still flies in the break');
    ok(await me.until(`__SALTLINE_MATCH.round > ${r0} && ${WATCHING}`, 20) && await me.until(`[...__SALTLINE_MATCH.players()].every(R => !R.k)`, 8), 'the next round starts from nothing, still watched');
    // another map, chosen by a player; then a reload
    await me.js(DRAW);
    await a.js(`__net.room().setMap('colosseum')`); ok(await me.until(`!!window.__saltlineMaps && __saltlineMaps.id === 'colosseum' && ${WATCHING}`, 60) && await me.js(`location.search`) === '?watch=1', 'the room moves to another map: the watcher goes along, still watching');
    await me.reload(); await sleep(800); ok(await me.until(WATCHING, 60), 'a reload goes on watching');
    // back: into the lobby as the player it was, and into the match
    await me.press('KeyP'); await sleep(500); await me.js(`[...document.querySelectorAll('#ui [data-s="paused"] .m-actions button')].find(x => /Back to the room/.test(x.textContent)).click()`);
    ok(await me.until(`!${WATCHING} && !location.search && ${shown('[data-act="join"]')} && !document.querySelector('[data-act="join"]').disabled`, 60) && await me.js(`sessionStorage.getItem('saltline.peer')`) === id, 'Back to the room: its lobby, as the same player as before');
    ok(await me.until(`/^\\d+\\/10$/.test(${text('[data-fe="count"]')})`, 8), 'nobody is watching now'); i = await info(code); ok(i.watching === 0, 'nor does the room say so');
    return [me, a, b];
  },

  async full() {
    const code = await room({ map: 'colosseum', mode: 'tdm' }), P = []; for (let i = 0; i < 10; i++) P.push(await stand(code, i, { m: 'tdm', tm: i % 2, n: 'Player ' + i, p: [(i - 5) * 2.5, 0, (i % 3 - 1) * 4], hp: 100 - i * 5, c: '#c9b28a' }));
    const me = await tab(`${base}/r/${code}`, { w: 960, h: 540 }); ok(await me.until(`/is full/.test(${text('.fe-screen[data-s="home"] .fe-status')})`, 30), 'a full room says so');
    await me.shot('full'); await me.click('.fe-status a'); if (!ok(await me.until(WATCHING, 60), 'and "Watch it instead" opens it')) return [me];
    ok(await me.until(`${seen} === 10`, 15) && await me.js(`__SALTLINE_MATCH.mode`) === 'tdm', 'all ten are on the screen, in Team deathmatch'); await sleep(1500); await me.shot('full-watch');
    ok(await me.js(`[...__SALTLINE_MATCH.players()].some(R => R.hp === 55)`), 'with the health they have');
    const n = P.map(p => p.got.filter(m => m.peer && !m.peer.startsWith('stand')).length); ok(n.every(x => x === 0), 'the ten players were sent nothing about the watcher but the count');
    await me.js(`(__SALTLINE_WATCH.follow(1), 1)`); const who = (await me.js(at)).target, one = P[+who.slice(-1)]; one.close(); ok(await me.until(`${at}.target === null && ${seen} === 9`, 15), `${who} leaves while followed: the camera lets go`);
    for (const p of P) if (p !== one) p.say({ m: 'dm', tm: -1 }); ok(await me.until(`__SALTLINE_MATCH.mode === 'dm' && ${seen} === 9`, 15), 'the players change to Deathmatch: so does the watcher');
    for (const p of P) p.close(); return [me];
  },

  async edges() {
    const PROBE = `(() => { const W = __SALTLINE_WATCH, P = __G.player, I = __G.input; __G.render.frame = () => {};
      const solid = __G.physics.boxes.filter(q => !q.playerOnly && !q.noShot && q.min && q.max), inBox = (x, y, z, e = .02) => solid.some(q => x > q.min.x + e && x < q.max.x - e && y > q.min.y + e && y < q.max.y - e && z > q.min.z + e && z < q.max.z - e);
      const s = W.state(); let out = 0, high = 0, wall = 0, steps = 0, seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (let n = 0; n < 60; n++) { let x, y, z, t = 0; do { x = s.cx + (rnd() * 2 - 1) * s.r; z = s.cz + (rnd() * 2 - 1) * s.r; y = s.floor + 1 + rnd() * (s.top - s.floor - 2); } while ((W.depth(x, z) < 2 || inBox(x, y, z, -.35)) && ++t < 400); if (t >= 400) continue; W.place(x, y, z);
        for (let k = 0; k < 160; k++) { if (k % 80 === 0) W.look(rnd() * 6.283, (rnd() * 2 - 1) * 1.4); I.move.x = n % 5 ? 0 : .7; I.move.y = 1; I.sprint = n % 2 === 0; I.look.dx = I.look.dy = 0; P.update(1 / 40); const q = W.state(); steps++; if (!(q.inside > .5)) out++; if (!(q.y <= s.top + .01 && q.y > -3)) high++; if (inBox(q.x, q.y, q.z)) wall++; } }
      I.move.x = I.move.y = 0; return { steps, out, high, wall, r: Math.round(s.r) }; })()`;
    const all = []; for (const map of ['terminal', 'colosseum', 'alpine', 'alpinebeta', 'maram', 'area51']) { const t = await tab(`${base}/r/${await room({ map })}?watch=1`, { w: 320, h: 180 }); all.push(t); const r = (await t.until(WATCHING, 80)) && await t.js(PROBE); ok(r && r.steps > 5000 && !r.out && !r.high && !r.wall, `${map}: ${r ? `${r.steps} steps; past the edge ${r.out}, over the ceiling ${r.high}, in a wall ${r.wall}` : 'did not open'}`); await t.close(); }
    return all;
  },

  async beta() {
    const code = await room({ map: 'alpinebeta', mode: 'dm', build: 'beta' }), P = []; for (let i = 0; i < 3; i++) P.push(await stand(code, 40 + i, { m: 'dm', tm: -1, n: 'Beta ' + i, p: [-4 + i * 2, 0, -2], c: '#7fb2e5' }));
    const me = await tab(`${base}/r/${code}?watch=1`, { w: 960, h: 540 }); if (!ok(await me.until(`${WATCHING} && __saltlineMaps.build === 'beta' && location.search.includes('watch=1')`, 80), 'a Beta room is watched in Beta')) return [me];
    ok(await me.until(`${seen} === 3`, 10), 'its players are there'); await me.js(`(__SALTLINE_WATCH.follow(1), 1)`); await sleep(6000); await me.shot('beta');
    for (const p of P) p.close(); return [me];
  },
};
const pick = (process.env.ONLY || Object.keys(stories).join(',')).split(',');
await Promise.all(pick.map(async (s, i) => { await sleep(i * 1500); clean(s, (await stories[s]()) || []); }));
console.log(failed ? `\n${failed} failed` : '\nall passed'); end();
