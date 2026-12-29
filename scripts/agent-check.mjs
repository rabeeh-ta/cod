// Agent mode, played for real, in a headless browser without a graphics card. Three rooms at once, two agents each:
//   fight    they get in, walk, kill, die, come back, and never shoot at what they cannot see
//   senses   an agent does not know of a silent player behind it, turns no faster than a person, takes a moment to shoot, does not
//            follow somebody who hides, hears steps only roughly, and does not shoot after stop
//   pace     the three ways to play, and an agent nobody told how to play picks one and changes it by itself
//   team     Team deathmatch, two against one in the real page: calls, a message, a plan and wait go to their side and not to the other
//   lead     five on a side: one commands, the others have their jobs, orders between mates are carried out and answered
//   orders   with no order it patrols; orders last over a reload; hold on holds; a lost target is given up
// and a normal page has nothing of agent mode. About a minute. Needs `npm run dev` running, Chrome and Node 22:
//   node scripts/agent-check.mjs [http://localhost:8787]     (CHROME=/path MAP=alpine; CHROME_ARGS=--no-sandbox where Linux needs it)
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';

const base = process.argv[2] || 'http://localhost:8787', map = process.env.MAP || 'alpine', sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = mkdtempSync(join(tmpdir(), 'saltline-agent-'));
const chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--mute-audio', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', ...(process.env.CHROME_ARGS || '').split(' ').filter(Boolean), 'about:blank'], { stdio: 'ignore' });
let failed = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) failed++; return c; };
const end = () => { chrome.kill('SIGKILL'); setTimeout(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* fine */ } process.exit(failed ? 1 : 0); }, 400); };
for (const e of ['uncaughtException', 'unhandledRejection']) process.on(e, x => { console.error(x); failed++; end(); });

let port = ''; for (let i = 0; i < 80 && !port; i++) { try { port = readFileSync(join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { await sleep(250); } }
if (!port) throw new Error('Chrome did not start: set CHROME');
// every page's clock is moved on so that a round has just begun: no waiting for one, and no break in the middle (it sends everybody
// somewhere new). net.js sets the clock by the room's hello, so that is moved on as well
const shift = 312000 - Date.now() % 310000;
async function tab(url, before = '') {
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json(), ws = new WebSocket(t.webSocketDebuggerUrl), wait = new Map(), errors = []; let n = 0;
  await new Promise(r => { ws.onopen = r; });
  ws.onmessage = e => { const m = JSON.parse(e.data); if (wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); };
  const send = (method, params = {}) => new Promise(r => { wait.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  await send('Runtime.enable'); await send('Page.enable'); await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const now = Date.now.bind(Date); Date.now = () => now() + ${shift}; const parse = JSON.parse; JSON.parse = function (...a) { const m = parse.apply(this, a); if (m && (m.t === 'hello' || m.t === 'team') && typeof m.now === 'number') m.now += ${shift}; if (m && m.t === 'team' && m.d && m.d.at) m.d.at += ${shift}; return m; }; }` + before });
  await send('Page.navigate', { url });
  const js = async x => { const r = (await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true })).result; if (r?.exceptionDetails) errors.push('check: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r?.result?.value; };
  return { errors, js, reload: () => send('Page.reload'), close: () => send('Page.close'), until: async (x, s) => { for (let i = 0; i < s * 4; i++) { if (await js(x)) return true; await sleep(250); } return false; } };
}
const PLAYING = `!!window.agent && agent.status().state === 'playing'`;
// two agents in a new room; watched: every shot, whether anybody was in sight of it, and the fastest turn
async function pair(names) {
  const { code } = await (await fetch(base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ map, mode: 'dm' }) })).json();
  const l = await Promise.all(names.map(n => tab(`${base}/r/${code}?agent=1&name=${n}`))), into = await Promise.all(l.map(async t => (await t.until(PLAYING, 45)) && (await t.js(`agent.do('play hardcore')`), t.js(WATCH))));     // watched from its first moment: the first in may shoot the second as they arrive
  return { code, l, in: into.every(Boolean) };
}
const WATCH = `(() => {
  const g = __G, P = g.player, w = window.__w = { shots: 0, blind: 0, turn: 0, first: 0, gap: 0, last: performance.now() }, V = (x, y, z) => new g.THREE.Vector3(x, y, z);
  const open = R => { const d = R.crouchT * .45; return [V(R.pos.x + (R.lsx || 0), R.pos.y + 1.05 - d, R.pos.z + (R.lsz || 0)), V(R.pos.x + Math.cos(R.yaw) * R.lean * .7, R.pos.y + 1.63 - d, R.pos.z - Math.sin(R.yaw) * R.lean * .7)].some(p => g.physics.lineOfSight(P.eye, p)); };
  g.events.on('weapon:fire', () => { w.shots++; w.first = w.first || g.time.t; if ([...__SALTLINE_MATCH.players()].some(open)) w.seen1 = g.time.t; else if (!(g.time.t - w.seen1 < .1)) w.blind++; });      // (its own step in the frame of the shot may hide them: that shot was at somebody in sight)
  const update = g.input.update; g.input.update = function (dt) {
    // the check moves players from place to place at once; the game would draw that as a very fast run, with its steps
    for (const R of __SALTLINE_MATCH.players()) if (Math.hypot(R.tx - R.pos.x, R.tz - R.pos.z) > 6) { R.pos.set(R.tx, R.ty, R.tz); R.speed = 0; }
    const now = performance.now(); w.gap = Math.max(w.gap, now - w.last); w.last = now;
    if ([...__SALTLINE_MATCH.players()].some(open)) w.seen1 = g.time.t; const y = P.yaw; update.call(this, dt); if (dt > 0 && P.alive) w.turn = Math.max(w.turn, Math.abs(Math.atan2(Math.sin(P.yaw - y), Math.cos(P.yaw - y))) / dt); };
  // a player is put somewhere at once, and stands still
  window.__put = (x, y, z) => { P.pos.set(x, y, z); P.vel.set(0, 0, 0); };
  // a place 9 to 14 m from here with a clear view, and one 35 m or more away without
  window.__near = () => { for (let i = 0; i < 4000; i++) { const a = Math.random() * 6.283, r = 9 + Math.random() * 5, x = P.pos.x + Math.cos(a) * r, z = P.pos.z + Math.sin(a) * r, y = g.physics.groundHeight(x, z, P.pos.y + .5); if (Math.abs(y - P.pos.y) < .3 && g.physics.nav.isWalkable(x, z) && [.4, 1.05, 1.63].every(h => [-.4, 0, .4].every(s => g.physics.lineOfSight(P.eye, V(x - Math.sin(a) * s, y + h, z + Math.cos(a) * s))))) return { x, y, z }; } return null; };
  window.__hidden = () => { const l = g.level.enemySpawns.filter(s => s.type === 'ground').map(s => ({ x: s.pos.x, y: s.pos.y, z: s.pos.z })); return l.filter(s => Math.hypot(s.x - P.pos.x, s.z - P.pos.z) > 35 && ![1.05, 1.63].some(h => g.physics.lineOfSight(P.eye, V(s.x, s.y + h, s.z))))[0] || null; };
  window.__face = (p, back) => { P.yaw = Math.atan2(-(p.x - P.pos.x), -(p.z - P.pos.z)) + (back ? Math.PI : 0); P.pitch = 0; };
  return true;
})()`;
const alive = `__SALTLINE_MATCH.alive`, spot = p => `${p.x}, ${p.y}, ${p.z}`;

async function fight() {
  const { code, l: [a, b], in: joined } = await pair(['Hunter', 'Walker']);
  if (!ok(joined, `two agents join room ${code} on ${map}`)) return [a, b];
  ok(await a.js(`agent.status().name`) === 'Hunter [AI]' && await a.until(`[...__SALTLINE_MATCH.players()].some(R => R.name === 'Walker [AI]')`, 15), 'each carries [AI] after its name, and the other sees it');
  ok(/No command/.test(await b.js(`agent.do('fly')`)) && /off the map/.test(await b.js(`agent.do('goto 9999 0')`)), 'an order that makes no sense gets an answer');
  const clock = await a.js(`new Promise(r => { const t = __G.time.t, w = performance.now(); setTimeout(() => r((__G.time.t - t) / (performance.now() - w) * 1000), 2000); })`);
  ok(clock > .8, `the game keeps real time without drawing (${(clock * 100).toFixed(0)}%)`);
  await b.js(`(agent.hold('on'), __w.shots = 0, window.__from = { x: __G.player.pos.x, z: __G.player.pos.z }, agent.do('goto random'))`);
  await a.js(`agent.do('attack')`);
  ok(await b.until(`Math.hypot(__G.player.pos.x - __from.x, __G.player.pos.z - __from.z) > 4`, 10), 'goto walks');
  ok(await a.until(`agent.status().kills > 0`, 75), 'attack finds the other agent and kills it');
  ok(await b.until(`agent.status().deaths > 0`, 3), 'the other counts the death');
  ok(await b.until(PLAYING, 12), 'and comes back');
  ok(await b.js(`__w.shots`) === 0, 'hold on: the other never fired');
  const w = await a.js(`__w`); ok(w.shots > 0 && w.blind === 0, `no shot at anybody out of sight (${w.shots} shots, ${w.blind} blind)`);
  ok(w.turn < 5.3, `it turns no faster than a hand (${(w.turn * 57.3).toFixed(0)} degrees a second at most)`);
  const into = await a.js(`Date.now() % 310000`); ok(into < 200000, `no round break fell into it (${Math.round(into / 1000)} s into the round)`);
  const gap = Math.max(w.gap, await b.js(`__w.gap`)); ok(gap < 2500, `neither page froze, also while down (${Math.round(gap)} ms at most)`);
  ok(await b.js(`__SALTLINE_FAIR.refused`) === 0, 'fair play refused nothing');
  return [a, b];
}

async function senses() {
  const { l: [a, b], in: into } = await pair(['Eyes', 'Shadow']);
  if (!ok(into, 'two agents for the senses')) return [a, b];
  await Promise.all([a, b].map(async t => { await t.js(`(agent.hold('on'), agent.do('stop'))`); await t.until(PLAYING, 10); await sleep(500); await t.js(`__w.shots = 0`); }));      // (they may have met, and fought, on the way in)
  let near = null, hide = null;                 // a place in the open to stand: where the player came in, else other places players come in
  for (let i = 0; i < 12 && !(near && hide); i++) { if (i) await a.js(`(s => __put(s.pos.x, s.pos.y, s.pos.z))(__G.level.enemySpawns.filter(s => s.type === 'ground')[${i}])`), await sleep(400); near = await a.js(`__near()`); hide = await a.js(`__hidden()`); }
  if (!ok(near && hide, 'a place to try them')) return [a, b];
  const known = `agent.status().opponents.length`;
  await b.js(`__put(${spot(hide)})`); await sleep(9000);                       // longer than it remembers, and than the protection after coming in
  ok(await a.js(known) === 0, 'it does not know of a player it cannot see');
  await a.js(`__face(${JSON.stringify(near)}, true)`); await sleep(300); await b.js(`__put(${spot(near)})`); await sleep(2500);
  ok(await a.js(known) === 0, 'nor of one in the open behind it');
  await a.js(`agent.do('look back')`);
  ok(await a.until(`agent.status().opponents.some(o => o.known === 'in sight')`, 3), 'look back: now it sees them');
  await sleep(1500); ok(await a.js(`__w.shots`) === 0, 'after stop it does not shoot, even at somebody in sight');
  await b.js(`__put(${spot(hide)})`); await sleep(1500);
  const o = (await a.js(`agent.status().opponents`))[0];
  ok(o && /last seen/.test(o.known) && Math.hypot(o.x - near.x, o.z - near.z) < 1.5, 'they hide: it knows where it last saw them, not where they are');
  await sleep(8000); ok(await a.js(known) === 0, 'and forgets it after a while');
  // somebody comes into view in front of it: how long to the first shot
  await a.js(`(__face(${JSON.stringify(near)}), agent.do('attack'), agent.do('stop'), __face(${JSON.stringify(near)}), __w.first = 0)`); await sleep(300);
  await a.js(`(() => { const g = __G, w = __w; w.seen = 0; const i = setInterval(() => { for (const R of __SALTLINE_MATCH.players()) if (Math.hypot(R.pos.x - ${near.x}, R.pos.z - ${near.z}) < 1) { w.seen = g.time.t; agent.do('attack'); clearInterval(i); } }, 10); })()`);
  await b.js(`__put(${spot(near)})`); await a.until(`__w.first > 0`, 6);
  const w = await a.js(`__w`), took = w.first - w.seen; ok(w.first > 0 && took > .25 && took < 3, `it takes a moment to shoot (${took.toFixed(2)} s after they came into view)`);
  // steps behind it: heard, roughly, without a name
  await a.js(`agent.do('stop')`); await b.until(alive, 8); await b.js(`__put(${spot(near)})`); await sleep(300); await a.js(`__face(${JSON.stringify(near)}, true)`);
  await b.js(`(agent.hold('on'), agent.do('goto random'))`);
  ok(await a.until(`agent.status().heard.some(h => h.sound === 'footsteps')`, 6), 'it hears steps');
  const h = await a.js(`agent.status().heard`); ok(h.length && h.every(x => !('name' in x) && !('x' in x) && /^about \d+0? m$/.test(x.distance)), `but not whose, and only about where (${h[0] && h[0].direction + ', ' + h[0].distance})`);
  return [a, b];
}

async function orders() {
  const { l: [a, b], in: into } = await pair(['Orders', 'Early']);
  if (!ok(into, 'two agents for the orders')) return [a, b];
  await a.js(`(agent.hold('on'), window.__from = { x: __G.player.pos.x, z: __G.player.pos.z })`);
  ok(await a.until(`Math.hypot(__G.player.pos.x - __from.x, __G.player.pos.z - __from.z) > 6`, 10) && /patrol/.test(await a.js(`agent.status().order`)), 'with no order it patrols');
  const again = async (t, early) => { await t.reload(); await sleep(800); if (early) { await t.until(`!!window.agent`, 20); await t.js(early); } return t.until(PLAYING, 45); };
  await Promise.all([(async () => {
    await a.js(`agent.do('stop')`); const back = await again(a); const p = await a.js(`({ x: __G.player.pos.x, z: __G.player.pos.z })`); await sleep(4000); const q = await a.js(`({ x: __G.player.pos.x, z: __G.player.pos.z })`);
    ok(back && await a.js(`agent.status().order`) === 'stop' && Math.hypot(p.x - q.x, p.z - q.z) < .3, 'stop stands still, also after a reload');
    ok(await a.js(`agent.status().holdFire`) === 'on', 'hold on is kept too');
    await a.js(`agent.do('attack nobody')`); ok(await a.until(`agent.status().order === 'attack nearest'`, 35), 'a target it never finds is given up for whoever is nearest');
  })(), (async () => {
    ok(await again(b, `agent.do('attack')`) && await b.js(`agent.status().order`) === 'attack nearest', 'an attack sent while the page still loads is carried out');
    await b.js(`agent.do('goto ammo')`); ok(await b.until(`agent.status().events.some(e => /at the ammo pile/.test(e)) || !__SALTLINE_GUNS.ammo.every(s => s.pile.visible !== false)`, 45), 'goto ammo takes the ammo');
  })()]);
  return [a, b];
}
// each gun is played its own way: the shotgun runs in close, the sniper stands off, still, and backs away; the rifle fights in between
const GUN = id => `{ let guns; Object.defineProperty(window, '__SALTLINE_GUNS', { get: () => guns, set(v) { guns = v; v.choice = () => '${id}'; } }); }`;
const OPEN = far => `(() => { const g = __G, V = (x, y, z) => new g.THREE.Vector3(x, y, z); for (const s of g.level.enemySpawns.filter(s => s.type === 'ground')) for (let i = 0; i < 48; i++) { const a = i / 48 * 6.283, at = d => { const x = s.pos.x + Math.cos(a) * d, z = s.pos.z + Math.sin(a) * d; return { x, y: g.physics.groundHeight(x, z, s.pos.y + 1), z }; }, l = []; for (let d = 1; d <= ${far}; d += 1) l.push(at(d)); if (l.every(p => Math.abs(p.y - s.pos.y) < .5 && g.physics.nav.isWalkable(p.x, p.z)) && [.4, 1.05, 1.63].every(h => g.physics.lineOfSight(V(s.pos.x, s.pos.y + 1.63, s.pos.z), V(l[${far} - 1].x, l[${far} - 1].y + h, l[${far} - 1].z)))) return { from: { x: s.pos.x, y: s.pos.y, z: s.pos.z }, l }; } return null; })()`;
async function guns() {
  const go = async (gun, far, first, look) => {
    const { code } = await (await fetch(base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ map: 'area51', mode: 'dm' }) })).json();
    const t = await tab(`${base}/r/${code}?agent=1&name=${gun}`, GUN(gun));
    if (!ok(await t.until(PLAYING, 45) && await t.js(WATCH) && /hardcore/.test(await t.js(`agent.do('play hardcore')`)) && await t.js(`agent.status().gun`) === gun, `an agent with the ${gun}`)) return t;
    await t.js(`agent.do('stop')`); const o = await t.js(OPEN(far)); if (!ok(o, `an open place of ${far} m for the ${gun}`)) return t;
    let at = o.l[first - 1]; const ws = new WebSocket(`${base.replace('http', 'ws')}/api/rooms/${code}/ws?peer=stand${gun}1&uid=stand-${gun}`); await new Promise(r => { ws.onopen = r; });
    const tick = setInterval(() => ws.send(JSON.stringify({ t: 'p', d: { m: 'dm', tm: -1, n: 'Stand', p: [at.x, at.y, at.z], r: [0, 0], st: 1, hp: 100, w: 0, ln: 0, k: 0, d: 0, c: '#7fb2e5' } })), 60);
    const put = async (d, back = 0) => { at = o.l[back + d - 1]; await t.js(`agent.do('stop'), __put(${spot(back ? o.l[back - 1] : o.from)}), __face(${JSON.stringify(at)}), __w.shots = 0`); await sleep(1500); await t.js(`agent.do('attack')`); };
    const away = () => t.js(`Math.hypot(__G.player.pos.x - (${at.x}), __G.player.pos.z - (${at.z}))`);
    await look({ t, put, away, watch: async s => { const l = []; for (let i = 0; i < s * 4; i++) { l.push(await away()); await sleep(250); } return l; } });
    clearInterval(tick); ws.close(); return t;
  };
  return Promise.all([
    go('shotgun', 25, 25, async ({ t, put, watch }) => { await put(25); const l = await watch(13), n = Math.min(...l), e = l.slice(-12).reduce((a, b) => a + b) / 12; ok(n < 7.5 && e < 11, `the shotgun runs in from 25 m (to ${n.toFixed(1)} m, then about ${e.toFixed(1)} m)`); ok(await t.js(`__w.shots`) > 2, 'and shoots there'); }),
    go('sniper', 36, 36, async ({ t, put, watch }) => {
      await put(36); const l = await watch(12), n = Math.min(...l), m = Math.max(...l); ok(n > 28 && m < 48, `the sniper stands off at 36 m (${n.toFixed(0)} to ${m.toFixed(0)} m)`); ok(await t.js(`__w.shots`) > 1, 'and shoots from there');
      await put(8, 24); const k = await watch(9); ok(k.at(-1) > 13, `and backs away from somebody 8 m off (to ${k.at(-1).toFixed(0)} m)`); }),
    go('rifle', 25, 20, async ({ t, put, watch }) => { await put(20); const l = await watch(12), n = Math.min(...l), m = Math.max(...l); ok(n > 5 && m < 40, `the rifle fights in between (from 20 m: ${n.toFixed(0)} to ${m.toFixed(0)} m)`); ok(await t.js(`__w.shots`) > 5 && /middle range/.test(await t.js(`agent.status().gunStyle`)) && /close range/.test(await t.js(`agent.do('gun shotgun')`)), 'and an agent is told how its gun is played'); }),
  ]);
}
// how an agent that was not told makes up its mind: many draws of think() itself, without a browser
function minds() {
  const box = {}; vm.runInNewContext(readFileSync(new URL('../web/agent.js', import.meta.url), 'utf8'), box);
  const draw = s => { const n = { hardcore: 0, mid: 0, steady: 0 }; for (let i = 0; i < 20000; i++) n[box.__AGENT_THINK(s).way]++; for (const k in n) n[k] = Math.round(n[k] / 200); return n; }, said = n => `hardcore ${n.hardcore}%, mid ${n.mid}%, steady ${n.steady}%`;
  const first = draw(); ok(Object.values(first).every(p => p > 30 && p < 37), `the first pick is random: ${said(first)}`);
  const half = ['hardcore', 'mid', 'steady'].map(now => draw({ now, gun: 'rifle', left: 150 })); ok(half.every(n => Object.values(n).every(p => p > 15)) && half[0].mid > 35 && half[2].mid > 35, `in the middle of a match it often turns to mid, and to any other: ${half.map(said).join(' | ')}`);
  const behind = draw({ now: 'steady', gun: 'rifle', behind: 5, left: 150 }), ahead = draw({ now: 'hardcore', gun: 'rifle', behind: -4, left: 150 }), downs = draw({ now: 'steady', gun: 'rifle', downs: 3, left: 150 });
  ok(behind.hardcore > 45, `behind, it mostly goes hunting: ${said(behind)}`); ok(ahead.steady > ahead.hardcore + 10, `ahead, it takes it slower: ${said(ahead)}`); ok(downs.steady < 12, `it drops a way that got it killed: ${said(downs)}`);
}
// the ways to play: steady holds a spot for a while and moves on, gets onto roofs, shoots round corners, and throws frags at who hides
async function pace() {
  const enter = async (name, before = '') => {
    const { code } = await (await fetch(base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ map: 'area51', mode: 'dm' }) })).json();
    const t = await tab(`${base}/r/${code}?agent=1&name=${name}`, before); if (!ok(await t.until(PLAYING, 45) && await t.js(WATCH), `an agent for ${name.toLowerCase()}`)) return null;
    let at = null; const ws = new WebSocket(`${base.replace('http', 'ws')}/api/rooms/${code}/ws?peer=stand${name.toLowerCase()}1&uid=stand-${name.toLowerCase()}`); await new Promise(r => { ws.onopen = r; });
    const tick = setInterval(() => at && ws.send(JSON.stringify({ t: 'p', d: { m: 'dm', tm: -1, n: 'Stand', p: [at.x, at.y, at.z], r: [0, 0], st: 1, hp: 100, w: 0, ln: 0, k: at.k || 0, d: 0, rd: Math.floor((Date.now() + shift) / 310000), c: '#7fb2e5' } })), 60);
    return { t, stand: p => { at = p; }, end: () => { clearInterval(tick); ws.close(); } };
  };
  const camping = async () => {
    const e = await enter('Camping'); if (!e) return []; const { t } = e; await t.js(`agent.do('play steady')`); const holds = []; let on = null;
    for (let i = 0; i < 400 && !(holds.length > 1); i++) { const s = await t.js(`(() => { const s = agent.status(); return { h: /^holding/.test(s.doing), t: __G.time.t, x: s.position.x, z: s.position.z }; })()`); if (s.h && !on) on = s; else if (!s.h && on) { holds.push({ s: s.t - on.t, x: on.x, z: on.z }); on = null; } await sleep(250); }
    ok(holds.length > 1 && holds.every(h => h.s > 7 && h.s < 27), `steady holds a spot, but not for long (${holds.map(h => h.s.toFixed(0) + ' s').join(', ')})`);
    ok(holds.length > 1 && Math.hypot(holds[0].x - holds[1].x, holds[0].z - holds[1].z) > 8, 'and the next one is somewhere else'); e.end(); return [t];
  };
  const climbing = async () => {
    const e = await enter('Climbing'); if (!e) return []; const { t } = e; let r = ''; for (let i = 0; i < 20 && !/^On|^Going/.test(r); i++) { r = await t.js(`agent.do('goto high')`); if (/Still/.test(r)) await sleep(1500); else break; }
    const up = await t.until(`__G.player.pos.y > 2.4 && __G.player.onGround && agent.status().events.some(e => /arrived at a high place/.test(e))`, 58); ok(up, `goto high gets onto a roof (${r}; at ${await t.js(`__G.player.pos.y.toFixed(1)`)} m)`); e.end(); return [t];
  };
  const peeking = async () => {
    const e = await enter('Peeking', GUN('rifle')); if (!e) return []; const { t } = e;
    await t.js(`(() => { window.__lean = window.__still = 0; __G.events.on('weapon:fire', () => { if (__SALTLINE_PEEK(__G)) __lean++; else __still++; }); agent.do('stop'); })()`); let hit = false, met = 0;
    // a corner: nothing but a wall ahead, a clear line of 11 m from half a metre to one side, and somebody standing on that line
    const CORNER = `(() => { const g = __G, B = g.physics.bounds, V = (x, y, z) => new g.THREE.Vector3(x, y, z), ray = (x, y, z, dx, dz, far) => { const h = g.physics.raycast(V(x, y, z), V(dx, 0, dz), far); return h ? h.dist : far; };
      for (let i = 0; i < 40000; i++) { const x = B.min.x + 2 + Math.random() * (B.max.x - B.min.x - 4), z = B.min.z + 2 + Math.random() * (B.max.z - B.min.z - 4), y = g.physics.groundHeight(x, z, .5), a = Math.floor(Math.random() * 16) * Math.PI / 8, s = Math.random() < .5 ? 1 : -1; if (y > .3 || !g.physics.nav.isWalkable(x, z)) continue;
        const f = [-Math.sin(a), -Math.cos(a)], r = [Math.cos(a) * s, -Math.sin(a) * s]; if (ray(x, 1.55, z, f[0], f[1], 3) > 2.2 || ray(x, 1.55, z, r[0], r[1], .9) < .9 || ray(x + r[0] * .5, 1.55, z + r[1] * .5, f[0], f[1], 13) < 13) continue;
        const X = x + r[0] * .5 + f[0] * 11, Z = z + r[1] * .5 + f[1] * 11; if (!g.physics.nav.isWalkable(X, Z) || [1.05, 1.63].some(h => g.physics.lineOfSight(V(x, 1.63, z), V(X, h, Z)))) continue; return { me: { x, y, z }, a, p: { x: X, y: g.physics.groundHeight(X, Z, .5), z: Z } }; } return null; })()`;
    for (let i = 0; i < 4 && !hit; i++) {
      const c = await t.js(CORNER); if (!c) break; met++; await t.js(`__put(${spot(c.me)}), __G.player.yaw = ${c.a}, agent.do('camp here')`); e.stand(c.p); hit = await t.until(`__lean > 1`, 12); e.stand({ ...c.p, y: -40 }); await t.js(`agent.do('stop')`); await sleep(300);
    }
    ok(hit, `camp here at a corner: it shoots while it leans round it (${met} tried, ${await t.js('__lean')} shots leaning)`); await sleep(400);
    await t.js(`agent.do('peek left')`); const l = await t.until(`__SALTLINE_PEEK(__G) === -1`, 1.5); await sleep(2600); ok(l && await t.js(`__SALTLINE_PEEK(__G) === 0 && agent.status().events.some(e => /^peeked left/.test(e))`), 'peek left leans out and back, and says who was there'); e.end(); return [t];
  };
  const frags = async () => {
    const e = await enter('Frags', GUN('rifle')); if (!e) return []; const { t } = e; const o = await t.js(OPEN(17)); if (!ok(o, 'an open place for the frags')) return [t]; await t.js(`agent.do('play steady')`); let thrown = 0;
    for (let i = 0; i < 7 && thrown < 2; i++) {   // somebody at 16 m, and then gone
      await t.js(`__put(${spot(o.from)}), __face(${JSON.stringify(o.l[15])}), agent.do('play steady')`); e.stand(o.l[15]); await t.until(`agent.status().opponents.some(o => o.known === 'in sight')`, 3); await t.js(`(__put(${spot(o.from)}), 1)`); e.stand({ ...o.l[15], y: -40 });
      if (await t.until(`agent.status().events.some(e => /threw a grenade/.test(e))`, 5.5)) { thrown++; await sleep(4200); }
    }
    ok(thrown > 0, `a frag at who just hid (${thrown} thrown)`); ok(await t.js(`agent.status().deaths`) === 0, 'and never one that kills the thrower');
    await t.js(`agent.do('stop')`); ok(/Too close|in the way/.test(await t.js(`agent.do('grenade ' + (__G.player.pos.x + 3) + ' ' + __G.player.pos.z)`)), 'nor one thrown at its own feet when told to'); e.end(); return [t];
  };
  // mid: short holds and hunts in turns; kept over a reload
  const middle = async () => {
    const e = await enter('Middle'); if (!e) return []; const { t } = e; await t.js(`agent.do('play mid')`); const holds = [], hunts = []; let was = null;
    for (let i = 0; i < 380 && !(holds.length > 1 && hunts.length); i++) {
      const s = await t.js(`(() => { const s = agent.status(); return { k: /^holding/.test(s.doing) ? 'hold' : /to hold/.test(s.doing) ? 'way' : 'hunt', t: __G.time.t }; })()`);
      if (!was || s.k !== was.k) { if (was && was.k === 'hold') holds.push(s.t - was.t); if (was && was.k === 'hunt' && holds.length) hunts.push(s.t - was.t); was = s; } await sleep(250);
    }
    ok(holds.length > 1 && holds.every(s => s > 3 && s < 14), `mid holds a spot for a shorter time (${holds.map(s => s.toFixed(0) + ' s').join(', ')})`); ok(hunts.some(s => s > 7), `and hunts in between (${hunts.map(s => s.toFixed(0) + ' s').join(', ')})`);
    await t.reload(); await sleep(1500); ok(await t.until(PLAYING, 45) && await t.js(`agent.status().pace`) === 'mid', 'told to play mid, it still does after a reload'); e.end(); return [t];
  };
  // nobody told it: it begins with any of them, and nine kills behind with nobody about it does not stay steady. One that was told never changes
  const own = async () => {
    const [e, f] = await Promise.all([enter('Own'), enter('Told')]); if (!e || !f) return []; const { t } = e, began = await t.js(`(() => { const s = agent.status(); return { pace: s.pace, told: s.events.find(e => /nobody told you/.test(e)) || '' }; })()`);
    ok(/^(hardcore|mid|steady) \(your own choice: picked at random\)$/.test(began.pace), `not told how to play, it picks one: ${began.pace}`);
    const seen = await t.js(`(() => { const l = {}; for (let i = 0; i < 60; i++) { agent.do('play own'); const p = agent.status().pace.split(' ')[0]; l[p] = (l[p] || 0) + 1; } for (let i = 0; i < 60 && !/^steady/.test(agent.status().pace); i++) agent.do('play own'); return l; })()`); ok(Object.keys(seen).length === 3, `any of the three (${JSON.stringify(seen)})`);
    for (const x of [e, f]) x.stand({ x: 0, y: -40, z: 0, k: 9 }); await f.t.js(`agent.do('play steady')`);
    let said = ''; for (let i = 0; i < 230 && !said; i++) { said = await t.js(`agent.status().events.find(e => /^now playing/.test(e)) || ''`); await sleep(500); }
    ok(/^now playing (hardcore|mid), by your own choice: (9 kills behind|nobody met for a while|the middle of the match)/.test(said), `it changes by itself in the middle of a match: "${said}"`); ok(/^(hardcore|mid) \(your own choice/.test(await t.js(`agent.status().pace`)), 'and the status says so');
    ok(await f.t.js(`agent.status().pace`) === 'steady' && !await f.t.js(`agent.status().events.some(e => /^now playing/.test(e))`), 'one that was told how to play keeps to it'); e.end(); f.end(); return [t, f.t];
  };
  minds();
  return (await Promise.all([camping(), climbing(), peeking(), frags(), middle(), own()])).flat();
}
// the agents' teamwork is checked without a browser (scripts/team-check.mjs); here only that the real page and room carry it
async function crew() {
  const { code } = await (await fetch(base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ map, mode: 'tdm' }) })).json();
  const enter = (name, side) => tab(`${base}/r/${code}?agent=1&play=tdm&team=${side}&name=${name}`), l = await Promise.all([enter('Ana', 'red'), enter('Ben', 'red'), enter('Eve', 'blue')]), [ana, ben, eve] = l;
  if (!ok((await Promise.all(l.map(t => t.until(PLAYING, 45)))).every(Boolean) && await ana.until('agent.status().teammates.length === 1', 10), 'three agents are in, two of them on one side')) return l;
  ok(await ana.js(`agent.status().team`) === 'red' && await eve.js(`agent.status().team`) === 'blue', 'each on the side its link asked for'); await eve.js(`agent.do('stop')`);
  const woke = ben.js(`(async () => { for (let i = 0; i < 4; i++) { const r = await agent.wait(20); if (/^woke: a message/.test(r)) return r; } return null; })()`); await sleep(600);
  ok(await ana.js(`agent.do('say hold the roof; I go in')`) === 'Said to 1 team mate.', 'a message goes out'); const r = await woke; ok(r && r.includes('message from Ana [AI]: "hold the roof; I go in"'), 'it wakes the mate, who has it word for word');
  const plan = await ana.js(`(() => { const p = agent.status().position; return agent.do('plan hold ' + p.x + ' ' + p.z); })()`); ok(/^Your side holds/.test(plan), plan); ok(await ben.until(`/^hold .* by Ana \\[AI\\]/.test(agent.status().plan) && /^(with the team|fighting|holding|going to a spot)/.test(agent.status().doing)`, 5), 'the mate follows the plan');
  ok(await eve.js(`(() => { const s = agent.status(); return s.plan === 'none' && !s.messages.length && !s.called.length; })()`), 'the other side has none of it');
  await ben.js(`(() => { const b = document.querySelector('#agent-command'); b.value = 'wait 2'; b.form.requestSubmit(); })()`); ok(await ben.until(`/woke: |nothing to decide in/.test(document.querySelector('#agent-answer').textContent)`, 6), 'wait answers in the text box too');
  return l;
}
// orders to mates, the jobs and the commander, in the real page: five of one side and one to be found
async function lead() {
  const { code } = await (await fetch(base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ map, mode: 'tdm' }) })).json();
  const enter = (name, side) => tab(`${base}/r/${code}?agent=1&play=tdm&team=${side}&name=${name}`), red = await Promise.all(['Ana', 'Ben', 'Cleo', 'Dan', 'Finn'].map(n => enter(n, 'red'))), eve = await enter('Eve', 'blue'), l = [...red, eve];
  if (!ok((await Promise.all(l.map(t => t.until(PLAYING, 60)))).every(Boolean) && await red[0].until('agent.status().teammates.length === 4', 15), 'five agents of one side are in')) return l; await eve.js(`agent.do('hold on; camp here')`);
  const who = async () => (await Promise.all(red.map(t => t.js('agent.status().commander || ""')))), all = async f => { for (let i = 0; i < 80; i++) { const w = await who(); if (f(w)) return w; await sleep(250); } return who(); };
  const w = await all(w => w.filter(x => x === 'you').length === 1 && new Set(w.filter(x => x !== 'you')).size === 1 && w.every(Boolean)), c = w.indexOf('you'); if (!ok(c >= 0 && w.filter(x => x === 'you').length === 1 && new Set(w).size === 2, `one of them commands, and all know who (${w.join(', ')})`)) return l;
  ok(await red[c].js(`/you command/.test(agent.status().pace)`), 'it plays as the commander'); const jobs = await Promise.all(red.map(t => t.js('agent.status().job || ""'))); ok(jobs.filter(Boolean).length === 4 && !jobs[c], `the others have their jobs (${jobs.filter(Boolean).join(', ')})`);
  const at = await eve.js(`(() => { const p = agent.status().position; return p.x + ' ' + p.z; })()`), o = red.filter((_, i) => i !== c), told = Promise.all(o.map(t => t.until(`/ told you: (push|flank|cover)/.test(agent.status().doing || '')`, 12))); await o[0].js(`agent.do('call enemy ${at}')`); const n = (await told).filter(Boolean).length; ok(n >= 2, `somebody is called out, and it sends them there (${n} of 4)`);
  // by hand, with an answer
  const [x, y] = [o[1], o[2]], name = await y.js('agent.status().name'); const r = await x.js(`agent.do('tell ${name.replace(' [AI]', '').toLowerCase()} regroup')`); ok(/^Told /.test(r), r); ok(await y.until(`/told you: regroup/.test(agent.status().doing || '') || /told you|fighting|healing/.test(agent.status().doing || '')`, 6), 'the mate does it'); ok(await x.until(`(window.__ev = (window.__ev || '') + agent.status().events.join('|')).includes('on it (regroup)')`, 8), 'and answers');
  // the sniper, from its next life, unless it had one; the knife, for somebody right on top of it with the gun empty; and the gun again after
  const C = red[c]; if (await C.js(`agent.status().gun`) !== 'sniper') await C.until(`(__G.player.damage(500), agent.status().state === 'down')`, 12); /* nothing hurts one that has just come in */ ok(await C.until(`agent.status().state === 'playing' && agent.status().gun === 'sniper'`, 12), 'the commander has a sniper, at the latest from its next life'); ok(await C.until(`agent.status().commander === 'you'`, 5), 'and still commands');
  await eve.js(`agent.do('hold on; stop')`); await Promise.all(red.filter(t => t !== C).map(t => t.js(`agent.do('hold on; stop')`))); ok(await C.until(`[...__SALTLINE_MATCH.players()].some(R => /^Eve/.test(R.name) && R.alive && !R.prot)`, 15), 'Eve is there and can be hurt'); let knife = false, back = false; const e0 = await eve.js(`(() => { const p = __G.player.pos; return [p.x, p.y, p.z]; })()`);
  await C.js(`(() => { const g = __G, P = g.player, e = ${JSON.stringify(e0)}; for (let a = 0; a < 6.28; a += .39) { const x = e[0] + Math.cos(a) * 1.6, z = e[2] + Math.sin(a) * 1.6, y = g.physics.groundHeight(x, z, e[1] + .5); if (Math.abs(y - e[1]) < .3 && g.physics.lineOfSight(new g.THREE.Vector3(x, y + 1.5, z), new g.THREE.Vector3(e[0], e[1] + 1.2, e[2]))) { P.pos.set(x, y, z); P.vel.set(0, 0, 0); P.yaw = Math.atan2(-(e[0] - x), -(e[2] - z)); break; } } g.weapon.rigs[g.weapon.current].slot.ammo = 0; })()`);
  for (let i = 0; i < 60 && !back; i++) { const g = await C.js(`agent.status().gun`); if (g === 'knife') knife = true; if (knife && g !== 'knife') back = true; await sleep(100); } ok(knife && back, `somebody right on top of it and the gun empty: the knife${knife ? ', and then the gun again' : ''}`); await Promise.all(red.map(t => t.js(`agent.do('hold off; attack; play own')`)));      // (play own: no order of its own any more)
  // and the time it spends high up is told, not judged: it depends on the map
  if (process.env.LONG) { let up = 0, n1 = 0; const y0 = await red[c].js(`(() => { const l = __G.level.enemySpawns.filter(s => s && s.pos && s.type === 'ground').map(s => s.pos.y).sort((a, b) => a - b); return l[l.length >> 1]; })()`); await eve.js(`agent.do('hold off; play hardcore')`); for (let i = 0; i < +process.env.LONG; i++) { const s = await red[c].js(`(() => { const s = agent.status(); return s.position ? [s.state, s.position.y, s.gun, s.doing] : null; })()`); if (s && s[0] === 'playing') { n1++; if (s[1] > y0 + 2.4) up++; } if (i % 10 === 0) console.log('     ', JSON.stringify(s)); await sleep(1000); } console.log(`      the commander was high up ${Math.round(up / Math.max(1, n1) * 100)}% of ${n1} s on ${map}`); }
  return l;
}
async function plain() { const n = await tab(base + '/?old=1'); ok(await n.until('!!window.__saltlineMaps', 20) && await n.js(`!window.agent && !document.querySelector('#agent') && !window.__SALTLINE_AGENT_BOOT`), 'a normal page has nothing of agent mode'); n.close(); return [n]; }      // closed at once: it draws the whole game, on several processor cores where there is no graphics card

const only = (process.env.ONLY || 'fight,senses,orders,guns,pace,team,lead,plain').split(','), parts = { fight, senses, orders, guns, pace, team: crew, lead, plain };
for (const [k, l] of await Promise.all(only.map(async k => [k, await parts[k]()]))) { const errors = l.flatMap(t => t.errors).concat(k === 'plain' ? [] : (await Promise.all(l.map(t => t.js(`agent.status().problem`)))).filter(Boolean)); if (errors.length) ok(false, 'errors on a page' + [...new Set(errors)].slice(0, 5).map(e => '\n     ' + e).join('')); }
console.log(failed ? `${failed} failed` : 'all right');
end();
