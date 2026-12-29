// Takes the collision of the maps out of the game's own page, for the agents' arena (team-arena.mjs), which itself knows only
// Maram and a small yard. How much a roof overlooks, and so what a commander is worth, is different on every map: measure on all.
//   node scripts/arena-maps.mjs <folder> [http://localhost:8787] [map ...]      (needs `npm run dev`; CHROME=/path)
//   MAPS=<folder> MAP=area51 OLD=<another agent.js> node scripts/team-bench.mjs
// The page is an agent's, which draws nothing. Do it again when a map has changed; the files are not kept in the repo
import { spawn } from 'node:child_process'; import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
const [out, base = 'http://localhost:8787', ...names] = process.argv.slice(2), sleep = ms => new Promise(r => setTimeout(r, ms)); if (!out) { console.error('Say where to: node scripts/arena-maps.mjs <folder>'); process.exit(2); } mkdirSync(out, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'saltline-maps-')), chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--mute-audio', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: 'ignore' });
const end = c => { chrome.kill('SIGKILL'); setTimeout(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* fine */ } process.exit(c); }, 400); }; for (const e of ['uncaughtException', 'unhandledRejection']) process.on(e, x => { console.error(x); end(1); });
let port = ''; for (let i = 0; i < 80 && !port; i++) { try { port = readFileSync(join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { await sleep(250); } } if (!port) throw new Error('Chrome did not start: set CHROME');
for (const map of names.length ? names : ['area51', 'alpine', 'colosseum']) {
  const { code } = await (await fetch(base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ map, mode: 'tdm' }) })).json();
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json(), ws = new WebSocket(t.webSocketDebuggerUrl), wait = new Map(); let n = 0; await new Promise(r => { ws.onopen = r; });
  ws.onmessage = e => { const m = JSON.parse(e.data); if (wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } }; const send = (method, params = {}) => new Promise(r => { wait.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); }), js = async x => (await send('Runtime.evaluate', { expression: x, returnByValue: true })).result?.result?.value;
  await send('Page.navigate', { url: `${base}/r/${code}?agent=1&play=tdm&team=red&name=Map` }); let ok = false; for (let i = 0; i < 240 && !(ok = await js(`!!window.agent && agent.status().state === 'playing'`)); i++) await sleep(250); if (!ok) throw new Error(`${map} did not start`);
  const s = await js(`(() => { const g = __G, r = v => Math.round(v * 1000) / 1000, a = v => [r(v.x), r(v.y), r(v.z)]; return JSON.stringify({ bounds: [a(g.physics.bounds.min), a(g.physics.bounds.max)], spawns: g.level.enemySpawns.filter(s => s && s.pos && s.type === 'ground').map(s => a(s.pos)), boxes: g.physics.boxes.map(b => [...a(b.min), ...a(b.max), (b.playerOnly ? 1 : 0) + (b.bulletOnly ? 2 : 0)]) }); })()`);
  writeFileSync(join(out, map + '.json'), s); console.log(`${map}: ${JSON.parse(s).boxes.length} boxes`); await send('Page.close');
}
end(0);
