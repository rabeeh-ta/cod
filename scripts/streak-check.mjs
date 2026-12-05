// Streak check: the kill streak banner (web/streak.js, scripts/streak-hooks.mjs) with two real game tabs in one headless
// Chrome (a desktop tab and a phone-sized touch tab) and scripted players in the same private room, in Deathmatch and in
// Team deathmatch. Needs `npm run dev` running and Google Chrome.
//
//   node scripts/streak-check.mjs [http://localhost:8787]        (CHROME=/path/to/chrome to use another browser)
//   SHOTS=/some/folder to also save screenshots (desktop 1920 x 1080 and the phone) at a few moments
//
// The scripted players only send what a real page sends (their presence over the room socket): a scripted player's
// death names its killer, which may be a tab, another scripted player or nobody, and its cause (rifle, knife, frag).
// A tab goes down to a scripted player's hit. Every page counts streaks from those deaths alone; the check reads what
// each tab shows (window.__SALTLINE_STREAK.debug(), the plates in the page, the feed) after every step. The phone tab asks
// for reduced motion, so both versions of every movement are checked. Each part waits for a fresh round before joining (a
// round is five minutes of the room's clock), so a run takes 15 to 25 minutes; most of it is waiting.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = process.argv[2] || 'http://localhost:8787', wsBase = base.replace(/^http/, 'ws');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = process.env.SHOTS || '';
const CYCLE = 310000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0, passed = 0;
const ok = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (cond) passed++; else failed++; return !!cond; };

/* ---------------------------------------------------------------- one browser, a window per tab (so neither is hidden) */
const profile = mkdtempSync(join(tmpdir(), 'saltline-streak-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1100,640', '--no-first-run', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
const done = () => { try { chrome.kill('SIGKILL'); } catch { /* gone */ } setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch { /* fine */ } console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); }, 600); };
process.on('uncaughtException', e => { console.error(e); failed++; done(); });
process.on('unhandledRejection', e => { console.error(e); failed++; done(); });

let port = 0;
for (let i = 0; i < 120 && !port; i++) { try { port = +readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { /* not up yet */ } if (!port) await sleep(250); }
const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const bws = new WebSocket(version.webSocketDebuggerUrl); await new Promise(r => { bws.onopen = r; });
let bid = 0; const bwait = new Map();
bws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && bwait.has(m.id)) { bwait.get(m.id)(m); bwait.delete(m.id); } };
const bsend = (method, params = {}) => new Promise(r => { const i = ++bid; bwait.set(i, r); bws.send(JSON.stringify({ id: i, method, params })); });

async function tabOf({ w, h, mobile = false, first = false }) {
  let targetId;
  if (first) { const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); targetId = list.find(t => t.type === 'page').id; }
  else targetId = (await bsend('Target.createTarget', { url: 'about:blank', newWindow: true })).result.targetId;
  let info = null;
  for (let i = 0; i < 40 && !info; i++) { info = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.id === targetId); if (!info) await sleep(100); }
  const cdp = new WebSocket(info.webSocketDebuggerUrl); await new Promise(r => { cdp.onopen = r; });
  let cid = 0; const waiting = new Map(), errors = [];
  cdp.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(x => x.value || x.description || '').join(' '));
  };
  const send = (method, params = {}) => new Promise(r => { const i = ++cid; waiting.set(i, r); cdp.send(JSON.stringify({ id: i, method, params })); });
  await send('Runtime.enable'); await send('Page.enable'); await send('Performance.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const t = {
    send, errors, w, h, mobile,
    async size(W, H, mob = false) { t.w = W; t.h = H; await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: mob }); },
    async eval(expr) { const r = await Promise.race([send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }), sleep(10000).then(() => null)]); if (r && r.result && r.result.exceptionDetails) { const d = r.result.exceptionDetails; console.log('     (page threw: ' + String(d.exception ? d.exception.description : d.text).split('\n')[0] + ')'); return undefined; } return r && r.result && r.result.result ? r.result.result.value : undefined; },
    async until(expr, ms = 30000) { const end = Date.now() + ms; while (Date.now() < end) { if (await t.eval(expr)) return true; await sleep(200); } return false; },
    async open(url) { await send('Page.navigate', { url }); await sleep(1500); const r = await t.until('!!window.__ready', 300000); await t.eval('window.__SALTLINE_NEWS && window.__SALTLINE_NEWS.close()'); return r; },
    async shot(name) { if (!SHOTS) return; await t.eval('window.__SALTLINE_NEWS && window.__SALTLINE_NEWS.close()'); await sleep(400); const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64')); console.log('     (screenshot ' + name + ')'); },
    debug: async () => { const s = await t.eval('JSON.stringify(window.__SALTLINE_STREAK && window.__SALTLINE_STREAK.debug())'); return s ? JSON.parse(s) : null; },
    feed: () => t.eval(`[...document.querySelectorAll('.mp-kills > *')].map(e => e.textContent.trim().replace(/\\s+/g, ' ')).join(' | ')`),
    // what is on screen: the plates (name, count, tier, where), and how far the feed has stepped down
    screen: async () => JSON.parse(await t.eval(`JSON.stringify((() => {
      const box = document.querySelector('.mp-kills'), m = new DOMMatrix(getComputedStyle(box).transform);
      const plates = [...document.querySelectorAll('.ks-slot .ks-row')].map(r => { const ks = r.querySelector('.ks'), b = ks.getBoundingClientRect(), n = r.querySelector('.ks-name');
        return { name: n.textContent, color: getComputedStyle(n).color, n: [...r.querySelectorAll('.ks-num .d')].pop().textContent, tier: +ks.dataset.tier, x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), op: +getComputedStyle(ks).opacity }; });
      return { plates, shift: Math.round(m.f), feedTop: Math.round(box.getBoundingClientRect().top - m.f), feedLeft: Math.round(box.getBoundingClientRect().left) };
    })())`)),
  };
  await t.size(w, h, mobile);
  if (mobile) { await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); }
  return t;
}

async function newRoom(mode) { return (await (await fetch(base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode }) })).json()).code; }
const live = t => t.until('!!(window.__SALTLINE_MATCH && window.__SALTLINE_MATCH.live && window.__SALTLINE_STREAK)', 150000);
async function joinDm(t) {
  await t.eval(`(async () => { for (let i = 0; i < 60 && !document.querySelector('[data-act="join"]:not(:disabled)'); i++) await new Promise(r => setTimeout(r, 250));
    const m = document.querySelector('.fe-mode[data-mode="dm"]'); if (m) m.click(); await new Promise(r => setTimeout(r, 300)); document.querySelector('[data-act="join"]').click(); })()`);
  return live(t);
}
async function joinTeam(t, i) {
  await t.eval(`(async () => { for (let k = 0; k < 60 && !document.querySelector('.fe-join-team[data-team="${i}"]:not(:disabled)'); k++) await new Promise(r => setTimeout(r, 250)); document.querySelector('.fe-join-team[data-team="${i}"]').click(); })()`);
  return live(t);
}
const leaveMatch = async t => { await t.eval(`window.__G.game.state = 'title'`); return t.until('!window.__SALTLINE_MATCH.live', 10000); };
async function touchOn(t) { await t.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 600, id: 9 }] }); await sleep(80); await t.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(500); }
// every Web Animations call on the banner, logged by the page (only transform and opacity may move)
const LOG_ANIMS = `(() => { if (window.__ksLog) return; window.__ksLog = []; const a = Element.prototype.animate;
  Element.prototype.animate = function (k, o) { if (this.closest && this.closest('.ks-slot')) { const kf = Array.isArray(k) ? k : [k]; const props = new Set(); for (const f of kf) for (const p of Object.keys(f)) if (!['offset', 'easing', 'composite'].includes(p)) props.add(p); if (!Array.isArray(k)) for (const p of Object.keys(k)) props.add(p);
    window.__ksLog.push({ el: this.className && this.className.baseVal === undefined ? String(this.className) : 'svg', props: [...props], dur: o && o.duration, peak: JSON.stringify(k).match(/scale\\(([\\d.]+)\\)/g) }); } return a.call(this, k, o); }; })()`;
const takeLog = t => t.eval('JSON.stringify((window.__ksLog || []).splice(0))').then(s => JSON.parse(s || '[]'));
// every animation running in the banner and the feed touches only transform and opacity
const audit = t => t.eval(`JSON.stringify((() => { const bad = new Set(), props = new Set(); let n = 0;
  for (const a of document.getAnimations()) { const tg = a.effect && a.effect.target; if (!tg || !tg.closest || !(tg.closest('.ks-slot') || tg.closest('.mp-kills'))) continue; n++;
    for (const k of a.effect.getKeyframes()) for (const p of Object.keys(k)) { if (['offset', 'computedOffset', 'easing', 'composite'].includes(p)) continue; props.add(p); if (p !== 'transform' && p !== 'opacity') bad.add(p); } }
  return { n, props: [...props], bad: [...bad] }; })())`).then(s => JSON.parse(s));

/* ---------------------------------------------------------------- scripted players */
let ghostN = 0, seqv = 0;
const seq = () => (seqv = Math.max(seqv + 1, Date.now()));
function ghost(code, name, color) {
  const n = ++ghostN, peer = 'ghost' + String(n).padStart(5, '0'), uid = 'ghost-uid-' + n;
  const ws = new WebSocket(`${wsBase}/api/rooms/${code}/ws?peer=${peer}&uid=${uid}`);
  const g = { ws, peer, msgs: [], dl: [], hits: [], deaths: 0, name };
  ws.onmessage = e => { if (e.data === 'pong') return; g.msgs.push(JSON.parse(e.data)); };
  g.ready = new Promise(r => { ws.onopen = r; });
  g.hello = async () => { for (let i = 0; i < 100 && !g.msgs.some(m => m.t === 'hello'); i++) await sleep(50); };
  g.send = (d, full) => ws.send(JSON.stringify({ t: 'p', d, ...(full ? { full: true } : {}) }));
  g.join = (mode, rd, tm = -1) => { g.dl = []; g.hits = []; g.send({ m: mode, tm, p: [40 + n * 3, 0, 40], r: [0, 0], st: 1, hp: 100, w: 0, n: name, k: 0, d: 0, sh: null, h: [], dl: [], bx: [], g: [], c: color, uid, ld: 'ghostload' + n, rd, kt: mode === 'tdm' ? [[0, 0], [0, 0]] : null }, true); };
  // this scripted player goes down: killer '' is nobody (a fall)
  g.die = async (killer, cause = 'rifle', rd) => { g.dl = [...g.dl, [seq(), killer, cause, 0]].slice(-4); g.deaths++; g.send({ st: 0, d: g.deaths, dl: g.dl, rd }); await sleep(900); g.send({ st: 1 }); await sleep(250); };
  // a shot and its hit go out in one message, as a real page sends them (fair play takes a gun's hit only with a shot)
  g.hit = tabPeer => { const n = seq(); g.hits = [...g.hits, [n, tabPeer, 150, 0, 0]].slice(-6); g.send({ sh: [n, 60, 1.2, 59, 0], h: g.hits }); };
  return g;
}

// it costs nothing per frame: the same idle second with and without the banner
async function idleCost(t) {
  const get = async () => Object.fromEntries((await t.send('Performance.getMetrics')).result.metrics.map(m => [m.name, m.value]));
  const a = await get(); await sleep(3000); const b = await get();
  return { recalc: b.RecalcStyleCount - a.RecalcStyleCount, layout: b.LayoutCount - a.LayoutCount, script: Math.round((b.ScriptDuration - a.ScriptDuration) * 1000), task: Math.round((b.TaskDuration - a.TaskDuration) * 1000) };
}
/* ================================================================ */
const A = await tabOf({ w: 1100, h: 640, first: true });              // desktop
const B = await tabOf({ w: 390, h: 844, mobile: true });              // a phone, touch layout
const tabs = [A, B];
const shotsSize = async (t, fn) => { if (!SHOTS) return; const W = t.w, H = t.h; await t.size(1920, 1080); await sleep(900); await fn(); await t.size(W, H); };
const both = async fn => { const r = []; for (const t of tabs) r.push(await fn(t)); return r; };
const plates = async t => (await t.screen()).plates;
// both tabs have taken in the death that made this count (the machine may be busy: a frame can come late)
const counted = async (peer, n) => {
  for (const t of tabs) if (!await t.until(`(() => { const s = window.__SALTLINE_STREAK.debug().streaks[${JSON.stringify(peer)}]; return ${n} ? s && s.n === ${n} : !s; })()`, 25000))
    console.log(`     (${t === A ? 'A' : 'B'} has not counted ${peer} at ${n} after 25 s: ${JSON.stringify(await t.debug())}, round ${await t.eval('window.__SALTLINE_MATCH.round')})`);
  await sleep(150);
};
// rounds follow the room's clock (five minutes, then a ten second break): wait for the next one to begin before joining, so
// every step after it falls in one round (and a reload comes within the ten minutes in which net.js takes a tab back into its match)
async function freshRound(t) {
  const x = await t.eval(`Date.now() % ${CYCLE}`);
  const wait = CYCLE - x + 3000;
  console.log(`     (waiting ${Math.round(wait / 1000)} s for the next round, so the steps below fall in one)`);
  await sleep(wait);
}
const desc = ps => ps.map(p => `${p.name} ${p.n} t${p.tier}`).join(', ') || 'none';

console.log('\nDeathmatch');
const dm = await newRoom('dm');
ok(await A.open(`${base}/r/${dm}`), `the desktop tab loads room ${dm}`);
ok(await B.open(`${base}/r/${dm}`), 'and so does the phone tab');
await freshRound(A);
ok(await joinDm(A), 'the desktop tab joins the Deathmatch');
ok(await joinDm(B), 'and so does the phone tab');
await touchOn(B);
ok(await B.eval(`document.querySelector('.mp-ui').classList.contains('touch')`), 'the phone tab is in its touch layout');
ok(await both(t => t.eval('document.visibilityState')).then(v => v.every(x => x === 'visible')), 'both tabs are visible (the game ignores hits on a hidden tab)');
await both(t => t.eval(LOG_ANIMS));
// the phone tab asks for reduced motion (the system setting), the desktop tab does not
await B.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }); await sleep(300);
ok(await B.until('window.__SALTLINE_STREAK.debug().rm === true', 10000) && (await A.debug()).rm === false, 'the phone tab follows its reduced-motion setting, the desktop tab moves');
const still = log => log.every(l => l.props.every(p => p === 'opacity'));
const rd = await A.eval('window.__SALTLINE_MATCH.round');
const peerA = await A.eval('window.__SALTLINE_MATCH.peer'), peerB = await B.eval('window.__SALTLINE_MATCH.peer');
const g1 = ghost(dm, 'Kestrel', '#6fa8ff'), g2 = ghost(dm, 'Vasquez', '#ff6b5e');
await g1.ready; await g2.ready; await g1.hello(); await g2.hello();
g1.join('dm', rd); g2.join('dm', rd); await sleep(1500);
ok(await A.until('[...window.__SALTLINE_MATCH.players()].length >= 3', 90000) && await B.until('[...window.__SALTLINE_MATCH.players()].length >= 3', 90000), 'each tab sees the other tab and both scripted players');

// nothing below 3
await g1.die(peerA); await g1.die(peerA);
let pa = await plates(A), pb = await plates(B);
ok(!pa.length && !pb.length, `two kills: no banner anywhere (A: ${desc(pa)}; B: ${desc(pb)})`);
ok((await A.screen()).shift === 0, 'and the feed has not moved');
{ const da = await A.debug(), db = await B.debug(); ok(da.streaks[peerA] && da.streaks[peerA].n === 2 && db.streaks[peerA] && db.streaks[peerA].n === 2, `both tabs count A at 2 all the same (${JSON.stringify(da.streaks)} / ${JSON.stringify(db.streaks)})`);
  if (!da.streaks[peerA]) console.log('     feed A: ' + await A.feed() + '\n     remotes A: ' + await A.eval(`JSON.stringify([...__SALTLINE_MATCH.players()].map(R => [R.peer, R.rd, R.dSeq, R.tm]))`) + ' round ' + await A.eval('__SALTLINE_MATCH.round') + ' ctx ' + JSON.stringify(da.ctx)); }

// the banner at 3 (a knife kill)
await takeLog(A);
await g1.die(peerA, 'knife'); await counted(peerA, 3);
pa = await plates(A); pb = await plates(B);
ok(pa.length === 1 && pa[0].n === '3' && pa[0].tier === 1, `a knife kill makes 3: A shows its own banner (${desc(pa)})`);
ok(pb.length === 1 && pb[0].n === '3' && pb[0].name === pa[0].name, `and B shows A's (${desc(pb)})`);
const nameA = pa[0] ? pa[0].name : '?';
let log = await takeLog(A);
ok(log.some(l => /ks-plate/.test(l.el) && l.dur === 280) && log.some(l => /ks-fire/.test(l.el) && l.dur === 300), `the entrance ran: plate 280 ms, flame 300 ms (${log.map(l => l.el.split(' ')[0] + ' ' + l.dur).join(', ')})`);
ok(log.every(l => l.props.every(p => p === 'transform' || p === 'opacity')), 'only transform and opacity were animated');
const logB3 = await takeLog(B);
ok(still(logB3) && logB3.some(l => l.el === 'ks' && l.dur === 160), `reduced motion: the banner only fades in, 160 ms (${logB3.map(l => l.el.split(' ')[0] + ' ' + l.props + ' ' + l.dur).join(', ')})`);
let sa = await A.screen(), sb = await B.screen();
ok(sa.shift === 34 && sb.shift === 32, `the feed stepped down 34 px on the desktop and 32 px on the phone (${sa.shift}, ${sb.shift})`);
ok(sa.plates[0].x === sa.feedLeft && sa.plates[0].y === sa.feedTop && sa.plates[0].h === 30, `desktop: the banner sits where the feed starts (${sa.plates[0].x}, ${sa.plates[0].y} vs ${sa.feedLeft}, ${sa.feedTop}), 30 px tall`);
ok(sb.plates[0].x === sb.feedLeft && sb.plates[0].y === sb.feedTop && sb.plates[0].h === 28, `phone: the banner sits where the feed starts (${sb.plates[0].x}, ${sb.plates[0].y} vs ${sb.feedLeft}, ${sb.feedTop}), 28 px tall`);

// the bump at 4 to 6 (a grenade kill among them)
for (const [i, cause] of [[4, 'rifle'], [5, 'frag'], [6, 'rifle']]) {
  await g1.die(peerA, cause); await counted(peerA, i);
  log = await takeLog(A);
  pa = await plates(A); pb = await plates(B);
  ok(pa[0] && pa[0].n === String(i) && pb[0] && pb[0].n === String(i) && pa[0].tier === 1, `kill ${i} (${cause}): both tabs show ${i}, orange (A: ${desc(pa)}; B: ${desc(pb)})`);
  ok(log.some(l => /ks-plate/.test(l.el) && l.dur === 260 && l.peak && l.peak.includes('scale(1.06)')) && log.some(l => /ks-fire/.test(l.el) && l.dur === 300), `  the bump ran: plate to 1.06 over 260 ms, the flame flared`);
  const lb = await takeLog(B);
  ok(still(lb) && lb.some(l => l.el.startsWith('d') && l.dur === 100) && lb.some(l => l.el === 'd' && l.dur === 160), `  reduced motion: no bump, the count fades over (${lb.map(l => l.el.split(' ')[0] + ' ' + l.dur).join(', ')})`);
}
// the colour change at 7
await g1.die(peerA); await counted(peerA, 7);
log = await takeLog(A); pa = await plates(A); pb = await plates(B);
ok(pa[0].n === '7' && pa[0].tier === 2 && pb[0].tier === 2, `7: the flame turns violet on both tabs (A: ${desc(pa)}; B: ${desc(pb)})`);
ok(log.some(l => /ks-plate/.test(l.el) && l.dur === 320 && l.peak && l.peak.includes('scale(1.09)')) && log.some(l => /ks-ring/.test(l.el) && l.dur === 460), '  the tier change ran: plate to 1.09 over 320 ms, the burst ring');
const lb7 = await takeLog(B);
ok(still(lb7) && lb7.some(l => /fl /.test(l.el + ' ') && l.dur === 240) && !lb7.some(l => /ks-ring/.test(l.el)), `  reduced motion: the flames and tints crossfade in 240 ms, no burst (${lb7.map(l => l.el.split(' ')[0] + ' ' + l.dur).join(', ')})`);
ok(await B.eval(`getComputedStyle(document.querySelector('.ks .fl2 .o')).animationName === 'none'`) && await A.eval(`getComputedStyle(document.querySelector('.ks .fl2 .o')).animationName !== 'none'`), '  reduced motion: the flame stands still (it flickers on the desktop tab)');
await shotsSize(A, () => A.shot('desktop-tier2'));
await B.shot('phone-tier2');
await g1.die(peerA); await g1.die(peerA); await g1.die(peerA); await counted(peerA, 10);
log = await takeLog(A); pa = await plates(A); pb = await plates(B);
ok(pa[0].n === '10' && pa[0].tier === 3 && pb[0].tier === 3, `10: the intense flame on both tabs (A: ${desc(pa)}; B: ${desc(pb)})`);
ok(log.some(l => /ks-plate/.test(l.el) && l.dur === 340 && l.peak && l.peak.includes('scale(1.1)')) && log.some(l => /ks-glow/.test(l.el) && l.dur === 400), '  plate to 1.1 over 340 ms, the glow came in');
ok(await A.eval(`getComputedStyle(document.querySelector('.ks-glow')).display === 'block' && [...document.querySelectorAll('.ks .em')].every(e => getComputedStyle(e).display === 'block')`), '  the glow and the four embers show');
ok(await B.eval(`[...document.querySelectorAll('.ks .em')].filter(e => getComputedStyle(e).display === 'block' && getComputedStyle(e).animationName === 'none').length === 2`), '  reduced motion: two still ember pips');
ok(sa.plates[0].w === (await plates(A))[0].w, `  the plate kept its width from 3 to 10 (${sa.plates[0].w} px)`);
await shotsSize(A, () => A.shot('desktop-tier3'));
await B.shot('phone-tier3');

// the same quiet moment, the tier 3 banner shown and then taken out of the page (display: none), twice over, once the feed's lines have gone
await sleep(7000);
const hideKs = on => A.eval(`(() => { let s = document.getElementById('ks-check-hide'); if (!s) { s = document.createElement('style'); s.id = 'ks-check-hide'; document.head.appendChild(s); } s.textContent = ${on} ? '.ks-slot { display: none !important; }' : ''; })()`);
const cost = { shown: [], hidden: [] };
for (let k = 0; k < 2; k++) { await hideKs(false); await sleep(500); cost.shown.push(await idleCost(A)); await hideKs(true); await sleep(500); cost.hidden.push(await idleCost(A)); }
await hideKs(false);
const au = await audit(A);
ok(!au.bad.length && au.n > 0, `every running animation in the banner touches only transform and opacity (${au.n} running: ${au.props.join(', ')})`);

// a reload in the middle of a streak keeps it (A reloads at 10)
await A.send('Page.reload'); await sleep(1500);
ok(await A.until('!!window.__ready', 300000) && await live(A), 'A reloads straight back into the match');
await sleep(2500);
pa = await plates(A); pb = await plates(B);
ok(pa.length === 1 && pa[0].n === '10' && pa[0].tier === 3 && pa[0].name === nameA, `after the reload A still shows its streak of 10 (${desc(pa)})`);
ok(pb.length === 1 && pb[0].n === '10' && pb[0].name === nameA, `and B kept A's streak through the reload (${desc(pb)})`);
await A.eval(LOG_ANIMS);

// two streaks at once: Vasquez (g2) takes 11 kills off Kestrel (g1)
for (let i = 0; i < 11; i++) await g1.die(g2.peer, i === 3 ? 'knife' : 'rifle');
await counted(g2.peer, 11);
pa = await plates(A); pb = await plates(B);
ok(pa.length === 2 && pa[0].n === '10' && pa[1].name.toUpperCase() === 'VASQUEZ' && pa[1].n === '11', `A shows its own 10 on top and Vasquez's higher 11 under it (${desc(pa)})`);
ok(pb.length === 1 && pb[0].name.toUpperCase() === 'VASQUEZ' && pb[0].n === '11', `B shows only the highest, Vasquez 11 (${desc(pb)})`);
sa = await A.screen();
ok(sa.shift === 68 && sa.plates[1].y - sa.plates[0].y === 34, `A's feed stepped down two plates (${sa.shift} px), the second plate 34 px under the first`);
await shotsSize(A, () => A.shot('desktop-two-plates'));
// a tie goes to whoever got there first: A makes 11 too, Vasquez got there first and stays (only A's own on A's screen)
await g1.die(peerA); await counted(peerA, 11); await sleep(400);
pa = await plates(A); pb = await plates(B);
ok(pa.length === 1 && pa[0].n === '11' && pa[0].name === nameA, `A at 11 ties Vasquez: A shows only its own (${desc(pa)})`);
ok(pb.length === 1 && pb[0].name.toUpperCase() === 'VASQUEZ', `B keeps Vasquez, who reached 11 first (${desc(pb)})`);

// the "ended" line: A ends Vasquez's 11
await g2.die(peerA, 'rifle'); await counted(peerA, 12); await counted(g2.peer, 0);
const fa = await A.feed(), fb = await B.feed();
ok(/ended\s*Vasquez's streak of 11/i.test(fa) && /ended\s*Vasquez's streak of 11/i.test(fb), `both feeds say "… ended Vasquez's streak of 11"`);
pa = await plates(A); pb = await plates(B);
ok(pa.length === 1 && pa[0].n === '12' && pb.length === 1 && pb[0].n === '12', `Vasquez's plate went; A is at 12 on both tabs (A: ${desc(pa)}; B: ${desc(pb)})`);
await sleep(600);
ok((await A.screen()).shift === 34, 'A\'s feed stepped back up to one plate');

// a silent end: Kestrel (g1) makes 3 on Vasquez, then falls with nobody to blame
for (let i = 0; i < 3; i++) await g2.die(g1.peer);
await counted(g1.peer, 3);
pb = await plates(B);
ok(pb.length === 1 && pb[0].n === '12', `B still shows the highest (A at 12), not Kestrel's 3 (${desc(pb)})`);
const dbg = await B.debug();
ok(dbg.streaks[g1.peer] && dbg.streaks[g1.peer].n === 3, 'B counts Kestrel at 3 all the same');
await g1.die(''); await counted(g1.peer, 0);
const fb2 = await B.feed();
ok(!/ended\s*Kestrel/i.test(fb2) && !(await B.debug()).streaks[g1.peer], 'Kestrel\'s fall ends the streak with no "ended" line');

// a tab goes down to a scripted player: the end shows on its own page and on the other
await A.until('!window.__G.player.invulnerable && window.__SALTLINE_MATCH.alive', 9000);
await takeLog(A); await takeLog(B);
g1.hit(peerA); await counted(peerA, 0); await sleep(600);
const fa3 = await A.feed(), fb3 = await B.feed();
ok(/ended\s*\S+.*streak of 12/i.test(fa3) && /Kestrel\s*ended/i.test(fa3) && /Kestrel\s*ended/i.test(fb3), 'A goes down to Kestrel: both feeds say "Kestrel ended …\'s streak of 12"');
await sleep(500);
pa = await plates(A); pb = await plates(B);
ok(!pa.length && !pb.length, `and the banner is gone on both (A: ${desc(pa)}; B: ${desc(pb)})`);
{ const la = await takeLog(A), lb = await takeLog(B);
  ok(la.some(l => /ks-fire/.test(l.el) && l.dur === 140) && la.some(l => /ks-plate/.test(l.el) && l.dur === 200) && la.some(l => l.el === 'ks' && l.dur === 200), `the exit ran: flame snuffed in 140 ms, plate and banner out in 200 ms (${la.map(l => l.el.split(' ')[0] + ' ' + l.dur).join(', ')})`);
  ok(still(lb) && lb.some(l => l.el === 'ks' && l.dur === 160), `reduced motion: the banner only fades out, 160 ms (${lb.map(l => l.el.split(' ')[0] + ' ' + l.props + ' ' + l.dur).join(', ')})`); }
ok((await A.screen()).shift === 0 && (await B.screen()).shift === 0, 'both feeds stepped back up');

// a new round resets every streak
for (let i = 0; i < 3; i++) await g1.die(peerB);
await counted(peerB, 3); await sleep(300);
pb = await plates(B);
ok(pb.length === 1 && pb[0].n === '3', `B makes 3 (${desc(pb)})`);
await both(t => t.eval(`(() => { const o = Date.now, c = ${CYCLE}, d = c - o() % c + 2000; Date.now = () => o() + d; })()`));
await sleep(2500);
pa = await plates(A); pb = await plates(B);
ok(!pa.length && !pb.length && !Object.keys((await B.debug()).streaks).length, `a new round: no banner, nothing counted (A: ${desc(pa)}; B: ${desc(pb)})`);
const errsDm = tabs.flatMap(t => t.errors.splice(0));
ok(!errsDm.length, 'Deathmatch: the pages threw nothing' + (errsDm.length ? ':\n  ' + [...new Set(errsDm)].slice(0, 8).join('\n  ') : ''));
g1.ws.close(); g2.ws.close();

/* ================================================================ Team deathmatch */
console.log('\nTeam deathmatch');
await leaveMatch(A); await leaveMatch(B);
const tdm = await newRoom('tdm');
ok(await A.open(`${base}/r/${tdm}`) && await B.open(`${base}/r/${tdm}`), `both tabs load room ${tdm}`);
await freshRound(A);
ok(await joinTeam(A, 0) && await joinTeam(B, 1), 'A joins Red, B joins Blue');
await touchOn(B);
const rd2 = await A.eval('window.__SALTLINE_MATCH.round');
const g3 = ghost(tdm, 'Halyard', '#ff9f43'); await g3.ready; await g3.hello(); g3.join('tdm', rd2, 1); await sleep(1500);
ok(await A.until('[...window.__SALTLINE_MATCH.players()].length >= 2', 90000), 'A sees B and the scripted Blue player');
for (let i = 0; i < 3; i++) await g3.die(peerA, i === 1 ? 'frag' : 'rifle', rd2);
await counted(peerA, 3);
pa = await plates(A); pb = await plates(B);
const red = await A.eval(`getComputedStyle(document.querySelector('.mp-kl.mine b.kn')).color`);
ok(pa.length === 1 && pa[0].n === '3' && pb.length === 1 && pb[0].n === '3', `A makes 3 for Red: both tabs show it (A: ${desc(pa)}; B: ${desc(pb)})`);
ok(pa[0].color === red && pb[0].color === red, `the name takes Red's colour, as in the kill lines (${pa[0].color}, ${pb[0].color})`);
await shotsSize(A, () => A.shot('desktop-tdm'));
await B.shot('phone-tdm');
// a reload in Team deathmatch keeps it
await A.send('Page.reload'); await sleep(1500);
ok(await A.until('!!window.__ready', 300000) && await live(A), 'A reloads back into the match'); await sleep(2500);
pa = await plates(A); pb = await plates(B);
ok(pa.length === 1 && pa[0].n === '3' && pb.length === 1 && pb[0].n === '3', `the streak survives it on both tabs (A: ${desc(pa)}; B: ${desc(pb)})`);
// leaving the match and joining it again (the same page) resets it, on both tabs
ok(await leaveMatch(A), 'A leaves the match');
await sleep(800);
ok(!(await plates(A)).length, 'leaving takes the banner away at once');
ok(await joinTeam(A, 0), 'and joins Red again'); await sleep(3000);
pa = await plates(A); pb = await plates(B);
ok(!pa.length && !pb.length && !(await B.debug()).streaks[peerA], `back on Red: the streak is gone on both tabs (A: ${desc(pa)}; B: ${desc(pb)})`);
for (let i = 0; i < 3; i++) await g3.die(peerA, 'rifle', rd2);
await counted(peerA, 3);
ok((await plates(A)).length === 1 && (await plates(B)).length === 1, 'A makes 3 for Red again');
// a change of team resets it
ok(await leaveMatch(A), 'A leaves the match');
await sleep(800);
ok(await joinTeam(A, 1), 'and joins Blue'); await sleep(3000);
pa = await plates(A); pb = await plates(B);
ok(!pa.length && !pb.length, `on Blue: no streak on either tab (A: ${desc(pa)}; B: ${desc(pb)})`);
const errsTdm = tabs.flatMap(t => t.errors.splice(0));
ok(!errsTdm.length, 'Team deathmatch: the pages threw nothing' + (errsTdm.length ? ':\n  ' + [...new Set(errsTdm)].slice(0, 8).join('\n  ') : ''));
g3.ws.close();

/* ================================================================ cost */
// the idle cost with a tier 3 banner showing, against the same match with none (both measured above)
// the game's own HUD restyles itself every frame; the banner may add nothing to that
const sum = (list, k) => list.reduce((a, x) => a + x[k], 0);
console.log(`     idle 2 x 3 s, tier 3 banner shown: ${JSON.stringify(cost.shown)}; taken out: ${JSON.stringify(cost.hidden)}`);
ok(sum(cost.shown, 'layout') <= sum(cost.hidden, 'layout') + 2 && sum(cost.shown, 'recalc') <= sum(cost.hidden, 'recalc') * 1.1 + 4, `the banner adds no layouts or style recalculations per frame while idle (recalc ${sum(cost.shown, 'recalc')} shown / ${sum(cost.hidden, 'recalc')} out, layout ${sum(cost.shown, 'layout')} / ${sum(cost.hidden, 'layout')})`);

try { bws.close(); } catch { /* fine */ }
done();
