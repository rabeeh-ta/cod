// Voice channels check: three real browsers in one public Team deathmatch (A and B on Red, C on Blue), each with a
// fake microphone, press the real mic keys and read who each mic goes to and who each page lets through.
//   V on: A's mic goes to B, never to C; B hears A, C does not.
//   T (while on): the mic moves to everyone; C now gets it and hears it, tagged All.
//   V (while on all): back to the team; C is cut off at once.
//   V again: off; nobody gets it.
// Run against `npm run dev`:
//   node scripts/voice-check.mjs [http://localhost:8787]        (CHROME=/path/to/chrome to use another browser)
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = process.argv[2] || 'http://localhost:8787';
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0, passed = 0;
const ok = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (cond) passed++; else failed++; return !!cond; };

const browsers = [];
async function browser(name) {
  const profile = mkdtempSync(join(tmpdir(), 'saltline-voice-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=900,560', '--no-first-run', '--mute-audio',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
  browsers.push({ chrome, profile });
  let list = [], port = '';
  for (let i = 0; i < 120 && !list.some(t => t.type === 'page'); i++) { try { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; list = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch { /* not up yet */ } await sleep(250); }
  const target = list.find(t => t.type === 'page'); if (!target) throw new Error('Chrome did not start');
  const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const cdp = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => { cdp.onopen = r; });
  const bcdp = new WebSocket(ver.webSocketDebuggerUrl); await new Promise(r => { bcdp.onopen = r; });
  let cid = 0; const waiting = new Map(), errors = [];
  const onmsg = e => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(x => x.value || x.description || '').join(' '));
  };
  cdp.onmessage = onmsg; bcdp.onmessage = onmsg;
  const send = (method, params = {}, ws = cdp) => new Promise(r => { const i = ++cid; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Runtime.enable');
  await send('Browser.grantPermissions', { origin: new URL(base).origin, permissions: ['audioCapture'] }, bcdp);
  const t = {
    name, errors,
    async eval(expr) { const r = await Promise.race([send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }), sleep(20000).then(() => null)]); return r && r.result && r.result.result ? r.result.result.value : undefined; },
    async until(expr, ms = 30000) { for (let k = 0; k < ms; k += 250) { if (await t.eval(expr)) return true; await sleep(250); } return false; },
    async key(code) { const key = code.slice(3).toLowerCase(); await send('Input.dispatchKeyEvent', { type: 'keyDown', code, key }); await sleep(60); await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key }); },
    async quick(team) {
      await send('Page.navigate', { url: `${base}/?map=colosseum&play=tdm` }); await sleep(1500);
      if (!await t.until('!!window.__ready', 90000)) return false;
      await t.eval(`(async () => { for (let i = 0; i < 80 && !document.querySelector('.fe-join-team[data-team="${team}"]:not(:disabled)'); i++) await new Promise(r => setTimeout(r, 250)); document.querySelector('.fe-join-team[data-team="${team}"]').click(); })()`);
      return t.until('!!(window.__SALTLINE_MATCH && window.__SALTLINE_MATCH.live)', 60000);
    },
    peer: () => t.eval('window.__net.room().peers().find(p => p.sameTab).peer'),
    voice: async () => JSON.parse(await t.eval('JSON.stringify(window.__net.voice())') || 'null'),
    hud: () => t.eval(`(() => { const m = document.querySelector('.mp-mic'), a = document.querySelector('.mp-micbtn.all'); return { text: m && m.querySelector('em').textContent, key: m && m.querySelector('kbd').textContent, all: m && m.classList.contains('all'), btn: !!a, btnHidden: a ? a.hidden : null }; })()`),
  };
  return t;
}
const done = () => { for (const b of browsers) try { b.chrome.kill('SIGKILL'); } catch { /* gone */ } setTimeout(() => { for (const b of browsers) try { rmSync(b.profile, { recursive: true, force: true }); } catch { /* fine */ } console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); }, 600); };
process.on('uncaughtException', e => { console.error(e); failed++; done(); });
process.on('unhandledRejection', e => { console.error(e); failed++; done(); });

const [A, B, C] = [await browser('A'), await browser('B'), await browser('C')];
ok(await A.quick(0), 'A joins Red in a public Team deathmatch');
ok(await B.quick(0), 'B joins Red');
ok(await C.quick(1), 'C joins Blue');
const [a, b, c] = [await A.peer(), await B.peer(), await C.peer()];
ok(await A.until(`window.__net.room().peers().filter(p => !p.sameTab).length >= 2`, 20000), 'all three are in one room');
await A.eval(`document.querySelector('canvas') && document.querySelector('canvas').focus()`);
const toPeer = (v, p) => (v && v.peers || []).find(x => x.peer === p);
const sendingTo = async (T, p) => !!(toPeer(await T.voice(), p) || {}).sending;
const hearing = async (T, p) => { const x = toPeer(await T.voice(), p); return !!(x && x.state === 'connected' && !x.muted); };
const waitFor = async (fn, ms = 15000) => { for (let k = 0; k < ms; k += 250) { if (await fn()) return true; await sleep(250); } return false; };

const hud0 = await A.hud();
ok(hud0.btn && hud0.btnHidden === false, `the ALL button is made and, in Team deathmatch, not hidden (it shows only on touch screens) (${JSON.stringify(hud0)})`);

console.log('\nV: the mic to the team');
await A.key('KeyV');
ok(await A.until(`window.__net.voice().mic === true && window.__net.voice().channel === 'team'`, 10000), 'A\'s mic is on, on the team channel');
ok(await waitFor(() => sendingTo(A, b)), 'A sends the mic to B (same team)');
ok(await waitFor(() => hearing(B, a)), 'B hears A');
await sleep(2500);
ok(!(await sendingTo(A, c)), 'A sends nothing to C (the other team)');
ok(!(await hearing(C, a)), 'C does not hear A');
const h1 = await A.hud(); ok(h1.text === 'Team' && h1.key === 'V' && !h1.all, `A's mic line says Team, key V (${JSON.stringify(h1)})`);

console.log('\nT: the mic to everyone');
await A.key('KeyT');
ok(await A.until(`window.__net.voice().mic === true && window.__net.voice().channel === 'all'`, 5000), 'A\'s mic stays on and moves to the all channel');
ok(await waitFor(() => sendingTo(A, c)), 'A now sends the mic to C');
ok(await waitFor(() => hearing(C, a)), 'C hears A');
ok(await sendingTo(A, b) && await hearing(B, a), 'B still gets and hears A');
ok(await C.until(`[...document.querySelectorAll('.net-talk div.all.foe')].length > 0`, 10000), 'C sees A in the talking list, tagged All, marked as the other team');
const h2 = await A.hud(); ok(h2.text === 'Everyone' && h2.key === 'T' && h2.all, `A's mic line says Everyone, key T, in the signal colour (${JSON.stringify(h2)})`);

console.log('\nV while on all: back to the team');
await A.key('KeyV');
ok(await A.until(`window.__net.voice().channel === 'team' && window.__net.voice().mic === true`, 3000), 'A\'s mic stays on, on the team channel');
ok(await waitFor(() => sendingTo(A, c).then(x => !x), 1000), 'A stops sending to C within a second');
ok(await waitFor(() => hearing(C, a).then(x => !x), 3000), 'C no longer lets A through');
ok(await sendingTo(A, b), 'B still gets A');

console.log('\nV again: off');
await A.key('KeyV');
ok(await A.until(`window.__net.voice().mic === false`, 3000), 'A\'s mic is off');
ok(await waitFor(async () => !(await sendingTo(A, b)) && !(await sendingTo(A, c)), 2000), 'A sends to nobody');

console.log('\nC on all: Red hears Blue');
await C.key('KeyT');
ok(await waitFor(() => sendingTo(C, a)) && await waitFor(() => sendingTo(C, b)), 'C sends to A and B');
ok(await waitFor(() => hearing(A, c)) && await waitFor(() => hearing(B, c)), 'A and B hear C');
await C.key('KeyT');
ok(await C.until(`window.__net.voice().mic === false`, 3000), 'T again: C\'s mic is off');

console.log('\nDeathmatch: both keys reach everyone');
const dm = async T => { await T.eval(`location.assign('${base}/?map=colosseum&play=dm')`); await sleep(2000); return T.until('!!(window.__SALTLINE_MATCH && window.__SALTLINE_MATCH.live)', 90000); };
ok(await dm(A) && await dm(C), 'A and C join a public Deathmatch');
const [a2, c2] = [await A.peer(), await C.peer()];
ok(await A.until(`window.__net.room().peers().some(p => p.peer === ${JSON.stringify(c2)})`, 20000), 'they are in one room');
ok((await A.hud()).btnHidden === true, 'the ALL button is hidden in Deathmatch');
await A.key('KeyV');
ok(await waitFor(() => sendingTo(A, c2)) && await waitFor(() => hearing(C, a2)), 'V: A sends to C and C hears A');
ok((await A.hud()).text === 'On', 'the mic line says On (no channel in Deathmatch)');
await A.key('KeyT');
ok(await A.until(`window.__net.voice().mic === false`, 3000), 'T while on: the mic goes off (the two channels are one here)');
await A.key('KeyT');
ok(await waitFor(() => sendingTo(A, c2)) && await waitFor(() => hearing(C, a2)), 'T: A sends to C and C hears A');
ok(!(await C.eval(`[...document.querySelectorAll('.net-talk div.all, .net-talk div.foe')].length`)), 'no All or other-team tag in Deathmatch');
await A.key('KeyT');

for (const T of [A, B, C]) ok(T.errors.length === 0, `${T.name}: no errors on the page` + (T.errors.length ? ': ' + T.errors.slice(0, 3).join(' | ') : ''));
done();
