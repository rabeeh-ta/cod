// How good the agents' teamwork is and what it costs, measured in the arena of team-arena.mjs: this web/agent.js against
// another version of it. Nothing here passes or fails; it prints numbers to choose by. They are the arena's, not a real map's.
//   OLD=path/to/agent.js node scripts/team-bench.mjs          all of it
//   SET='heal: true' ONLY=fight …      only this of what a side does by itself (PLAYS in agent.js), to see what it is worth
//   TRY='[["under: 75", "under: 60"]]' …            with this text of agent.js changed, to try a number
//   ONLY=fight ROUNDS=48 SIZE=3 OLD=… node scripts/team-bench.mjs
// FRAGS=0: without grenades. MAP=yard: in the small yard instead of on Maram; MAPS=<folder> MAP=area51: another map (arena-maps.mjs). MODE=dm: Deathmatch, everybody against everybody
// fight: whole rounds, new against old, each pair of rounds from the same start with the sides changed over
// read:  what an AI that waits, reads and waits again gets to read in a round, and how often it is woken
// work:  the computer's time for a frame of each version, in turns
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { World, AGENT as MINE, reseed } from './team-arena.mjs';

const change = (code, l) => l.reduce((c, [a, b]) => { if (c.split(a).length !== 2) throw new Error('not there once: ' + a); return c.replace(a, () => b); }, code);
const AGENT = change(process.env.SET ? MINE.replace(/const PLAYS = \{[^}]*\}/, `const PLAYS = { ${process.env.SET} }`) : MINE, JSON.parse(process.env.TRY || '[]')), OLD = process.env.OLD ? readFileSync(process.env.OLD, 'utf8') : AGENT, ONLY = process.env.ONLY || '', ROUNDS = +process.env.ROUNDS || 48, SIZE = +process.env.SIZE || 3, MIN = +process.env.MINUTES || 4, SEED = +process.env.SEED || 1;
const GUNS = [['rifle', 'hardcore'], ['rifle', 'mid'], ['shotgun', 'mid'], ['sniper', 'steady'], ['rifle', 'steady']];
const MAP = process.env.MAP || 'maram', world = () => new World({ map: MAP, sides: true, mode: process.env.MODE || 'tdm' });
const teams = (W, ...codes) => codes.flatMap((code, tm) => Array.from({ length: SIZE }, (_, i) => { const [gun, how] = GUNS[i % GUNS.length], b = W.ph.bases[tm], p = b[i % b.length], a = W.agent('A' + tm + i, tm, p.x, p.z, { y: p.y, gun, how: process.env.HOW || how, code }); a.win.frags = a.win.fragsBack = process.env.FRAGS === '0' ? 0 : 4; a.code = code; return a; }));
const self = (env, id) => new Promise(done => { let out = ''; const c = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, ...env, CHILD: id }, stdio: ['ignore', 'pipe', 'inherit'] }); c.stdout.on('data', d => { out += d; }); c.on('close', () => { try { done(JSON.parse(out.trim().split('\n').pop())); } catch { done(null); } }); });
const pool = async (jobs, n) => { const out = []; await Promise.all(Array.from({ length: n }, async () => { while (jobs.length) out.push(await jobs.shift()()); })); return out.filter(Boolean); };

if (process.env.CHILD === 'fight') {
  // one start, twice: new as red, then as blue. Four rounds on end each time: looking the map over at the start costs as much as a round
  // row: how many went down within ten metres and twelve seconds of a mate who had just gone down; alone: with no mate within 15 m; lead: of the new side's commander, how much of the time it had one, its kills and deaths
  const res = []; for (const swap of [0, 1]) {
    reseed(SEED); const W = world(), l = teams(W, ...(swap ? [OLD, AGENT] : [AGENT, OLD])); let down = [], lead = { on: 0, all: 0, k: 0, d: 0, in: 0, up: 0 }, at = 0; const boss = () => l.find(a => a.R.tm === swap && a.chief); W.onKill = a => { if (a.chief) lead.k++; };
    W.onDown = a => { if (a.chief) lead.d++; down.push({ tm: a.R.tm, t: W.now, x: a.R.pos.x, z: a.R.pos.z, near: l.some(m => m !== a && m.R.tm === a.R.tm && m.R.alive && Math.hypot(m.R.pos.x - a.R.pos.x, m.R.pos.z - a.R.pos.z) < 15) }); };
    const look = () => { if (W.now < at) return; at = W.now + 1000; lead.all++; for (const a of l) if (a.R.tm === swap) a.chief = a.status().commander === 'you'; if (boss()) { lead.on++; const b = boss(); if (b.R.alive) { lead.in++; if (b.R.pos.y > floor + 2.4) lead.up++; } } }, floor = W.ph.spawns.map(s => s.y).sort((a, b) => a - b)[W.ph.spawns.length >> 1], count = tm => { const d = down.filter(x => x.tm === tm); return { d: d.length, row: d.filter(x => d.some(y => y !== x && y.t <= x.t && x.t - y.t < 12000 && Math.hypot(x.x - y.x, x.z - y.z) < 10)).length, alone: d.filter(x => !x.near).length }; }, sum = tm => l.reduce((s, a) => s + (a.R.tm === tm ? a.R.k : 0), 0); for (let b = 0, n = 0, o = 0; b < 4; b++) { down = []; lead = { on: 0, all: 0, k: 0, d: 0, in: 0, up: 0 }; await W.run(MIN * 60, look); const sn = [swap, 1 - swap].flatMap(tm => { const s = l.find(a => a.R.tm === tm && a.g.weapon.current === 'sniper'); return s ? [s.R.k - (s.k0 || 0), s.R.d - (s.d0 || 0)] : [0, 0]; }); for (const a of l) { a.k0 = a.R.k; a.d0 = a.R.d; } res.push({ sn, a: count(swap), b: count(1 - swap), lead, lost: W.lostWords || 0, f: W.fragged || 0, n: sum(swap) - n, o: sum(1 - swap) - o, bad: W.faults() }); n = sum(swap); o = sum(1 - swap); } }
  console.log(JSON.stringify(res)); process.exit(0);
}
if (process.env.CHILD === 'read') {
  // every agent's AI: waits (as long as this version lets it), reads, thinks for four seconds, waits again
  reseed(SEED); const code = process.env.WHICH === 'old' ? OLD : AGENT, W = world(), l = teams(W, code, code), got = l.map(() => ({ n: 0, chars: 0, why: {} })); await W.run(1);
  for (const [i, a] of l.entries()) { const again = () => { const p = a.do(process.env.WAIT || 'wait 25'); p.then(s => { got[i].n++; got[i].chars += s.length; const w = /woke: (.*)/.exec(s), k = (w ? w[1] : 'nothing to decide').replace(/A\d\d \[AI\]/g, 'X')
      .replace(/, after \d+ s$/, '').replace(/-?\d+(\.\d+)?/g, '#'); got[i].why[k] = (got[i].why[k] || 0) + 1; W.later(again, 4000); }); }; again(); }
  await W.run(MIN * 60); const why = {}; for (const g of got) for (const [k, n] of Object.entries(g.why)) why[k] = (why[k] || 0) + n / l.length;
  const stat = l[0].do('status').length; console.log(JSON.stringify({ wakes: got.reduce((s, g) => s + g.n, 0) / l.length / MIN, chars: got.reduce((s, g) => s + g.chars, 0) / l.length / MIN, stat, why })); process.exit(0);
}
if (process.env.CHILD === 'work') {
  // the two in turns, one second of play each, so that whatever else the computer does falls on both
  const sides = [OLD, AGENT].map(code => { reseed(SEED); const W = world(); return { W, l: teams(W, code, code), us: 0 }; }); for (const s of sides) await s.W.run(5);
  for (let i = 0; i < MIN * 60; i++) for (const s of i % 2 ? sides : sides.slice().reverse()) { const c = process.cpuUsage(); await s.W.run(1); const d = process.cpuUsage(c); s.us += d.user + d.system; }
  console.log(JSON.stringify(sides.map(s => s.us / (MIN * 60 * 30 * s.l.length)))); process.exit(0);
}

if (!ONLY || ONLY === 'fight') {
  const l = (await pool(Array.from({ length: ROUNDS / 8 }, (_, i) => () => self({ SEED: String(SEED + i * 7) }, 'fight')), +process.env.JOBS || 4)).flat(), n = l.reduce((s, r) => s + r.n, 0), o = l.reduce((s, r) => s + r.o, 0), won = l.filter(r => r.n > r.o).length, lost = l.filter(r => r.n < r.o).length;
  // how sure: the share of kills, its spread taken from round to round
  const x = l.map(r => r.n - r.o), m = x.reduce((a, b) => a + b, 0) / x.length, sd = Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, x.length - 1)), se = sd / Math.sqrt(x.length);
  console.log(`fight  ${SIZE} against ${SIZE}, ${l.length} rounds of ${MIN} min: new ${n} kills, old ${o} (${(n / Math.max(1, o)).toFixed(2)} to 1); rounds won ${won}, lost ${lost}; ahead by ${m.toFixed(1)} a round, give or take ${(2 * se).toFixed(1)}; ${Math.round(l.reduce((s, r, i) => s + (i % 4 === 3 ? r.f : 0), 0) / Math.max(1, n + o) * 100)}% of the kills by grenade`);
  if (process.env.RAW) console.log('raw ' + JSON.stringify(l.map(r => [r.n, r.o, r.a.d, r.b.d, r.a.row, r.b.row, r.a.alone, r.b.alone, Math.round(r.lead.on / Math.max(1, r.lead.all) * 100), r.lead.k, r.lead.d, r.lost, ...r.sn, r.lead.in, r.lead.up])));
  const part = (s, k) => `${Math.round(l.reduce((n, r) => n + r[s][k], 0) / Math.max(1, l.reduce((n, r) => n + r[s].d, 0)) * 100)}%`; console.log(`       down where a mate had just gone down: new ${part('a', 'row')}, old ${part('b', 'row')}; with no mate near: new ${part('a', 'alone')}, old ${part('b', 'alone')}`); const bad = l.flatMap(r => r.bad); if (bad.length) console.log('faults:', bad[0]);
}
if (!ONLY || ONLY === 'read') for (const [which, wait] of [['old', 'wait 25'], ['new', 'wait 25'], ['new', 'wait 120']]) { const l = await pool([1, 2, 3].map(i => () => self({ WHICH: which, WAIT: wait, SEED: String(SEED + i) }, 'read')), 3), av = k => l.reduce((s, r) => s + r[k], 0) / l.length, why = {}; for (const r of l) for (const [k, n] of Object.entries(r.why)) why[k] = (why[k] || 0) + n / l.length; console.log(`read   ${which}, ${wait}: ${av('wakes').toFixed(1)} answers a minute, ${Math.round(av('chars'))} characters a minute, a status ${Math.round(av('stat'))}`); console.log('       woken by: ' + Object.entries(why).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k} ${n.toFixed(1)}`).join(', ')); }
if (!ONLY || ONLY === 'work') { const l = await pool([1, 2, 3].map(i => () => self({ SEED: String(SEED + i), MINUTES: '1' }, 'work')), 1), o = l.map(r => r[0]), n = l.map(r => r[1]), av = l => l.reduce((a, b) => a + b, 0) / l.length; console.log(`work   a frame of one agent: old ${av(o).toFixed(0)} µs, new ${av(n).toFixed(0)} µs (the arena's own part is in both)`); }
