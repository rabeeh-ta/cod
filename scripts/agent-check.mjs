// Agent mode, played for real: two agents in two tabs of a headless browser without a graphics card join one room, one
// hunts the other. Checks that they get in, walk, kill, die, come back, and that a normal page has nothing of agent mode.
// Needs `npm run dev` running, Chrome and Node 22:   node scripts/agent-check.mjs [http://localhost:8787]     (CHROME=/path MAP=alpine; CHROME_ARGS=--no-sandbox where Linux needs it)
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = process.argv[2] || 'http://localhost:8787', map = process.env.MAP || 'alpine', sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = mkdtempSync(join(tmpdir(), 'saltline-agent-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--mute-audio', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', ...(process.env.CHROME_ARGS || '').split(' ').filter(Boolean), 'about:blank'], { stdio: 'ignore' });
let failed = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) failed++; return c; };
const end = () => { chrome.kill('SIGKILL'); setTimeout(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* fine */ } process.exit(failed ? 1 : 0); }, 400); };
for (const e of ['uncaughtException', 'unhandledRejection']) process.on(e, x => { console.error(x); failed++; end(); });

let port = ''; for (let i = 0; i < 80 && !port; i++) { try { port = readFileSync(join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { await sleep(250); } }
if (!port) throw new Error('Chrome did not start: set CHROME');
async function tab(url) {
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json(), ws = new WebSocket(t.webSocketDebuggerUrl), wait = new Map(), errors = []; let n = 0;
  await new Promise(r => { ws.onopen = r; });
  ws.onmessage = e => { const m = JSON.parse(e.data); if (wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); };
  const send = (method, params = {}) => new Promise(r => { wait.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  await send('Runtime.enable'); await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const js = async x => (await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true })).result?.result?.value;
  return { errors, js, close: () => send('Page.close'), until: async (x, s) => { for (let i = 0; i < s * 4; i++) { if (await js(x)) return true; await sleep(250); } return false; } };
}

const { code } = await (await fetch(base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ map, mode: 'dm' }) })).json();
const into = Date.now() % 310000; if (into > 225000) { console.log(`     (waiting ${Math.ceil((312000 - into) / 1000)} s for a new round)`); await sleep(312000 - into); }
const [a, b] = await Promise.all(['Hunter', 'Walker'].map(n => tab(`${base}/r/${code}?agent=1&name=${n}`)));
const inA = await a.until(`window.agent && agent.status().state === 'playing'`, 40), inB = await b.until(`window.agent && agent.status().state === 'playing'`, 40);
if (ok(inA && inB, `two agents join room ${code} on ${map}`)) {
  ok(await a.js(`agent.status().name`) === 'Hunter [AI]' && await a.until(`[...__SALTLINE_MATCH.players()].some(R => R.name === 'Walker [AI]')`, 15), 'each carries [AI] after its name, and the other sees it');
  ok(/No command/.test(await b.js(`agent.do('fly')`)) && /off the map/.test(await b.js(`agent.do('goto 9999 0')`)), 'an order that makes no sense gets an answer');
  const clock = await a.js(`new Promise(r => { const t = __G.time.t, w = performance.now(); setTimeout(() => r((__G.time.t - t) / (performance.now() - w) * 1000), 2000); })`);
  ok(clock > .8, `the game keeps real time without drawing (${(clock * 100).toFixed(0)}%)`);
  await b.js(`(agent.hold('on'), window.__from = { x: __G.player.pos.x, z: __G.player.pos.z }, agent.do('goto random'))`);
  await a.js(`agent.do('attack')`);
  ok(await b.until(`Math.hypot(__G.player.pos.x - __from.x, __G.player.pos.z - __from.z) > 4`, 15), 'goto walks');
  ok(await a.until(`agent.status().kills > 0`, 60), 'attack finds the other agent and kills it');
  ok(await b.js(`agent.status().deaths`) > 0, 'the other counts the death');
  ok(await b.until(`agent.status().state === 'playing'`, 12), 'and comes back');
  ok(await b.js(`__SALTLINE_FAIR.refused`) === 0, 'fair play refused nothing');
}
ok(!a.errors.length && !b.errors.length, 'no errors on either page' + [...a.errors, ...b.errors].map(e => '\n     ' + e).join(''));
await Promise.all([a.close(), b.close()]);
const n = await tab(base + '/?old=1'); ok(await n.until('!!window.__saltlineMaps', 10) && await n.js(`!window.agent && !document.querySelector('#agent') && !window.__SALTLINE_AGENT_BOOT`), 'a normal page has nothing of agent mode');
end();
