// The agents' teamwork, without a browser: the real web/agent.js in the arena of team-arena.mjs, where minutes of play take
// seconds. One part is played on Maram's real collision. It says nothing about the real guns
// or the page: scripts/agent-check.mjs does.
//   node scripts/team-check.mjs            all of it, each part in a process of its own
//   ONLY=attack SEED=3 node scripts/team-check.mjs      one part (calls, attack, hold, group, help, frag, talk, wait, when, heal, map, soak)
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { World, V3, box, boxes, START, CYCLE } from './team-arena.mjs';

const PARTS = ['calls', 'attack', 'hold', 'group', 'help', 'frag', 'talk', 'wait', 'when', 'heal', 'map', 'soak'];
if (!process.env.ONLY) {
  let failed = 0; const left = PARTS.slice(), next = async () => { for (let p; (p = left.shift());) await run(p); };      // three at a time: this is no reason to slow the computer down
  const run = p => (new Promise(done => { let out = ''; const c = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, ONLY: p } }); c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; }); c.on('close', code => { console.log(`-- ${p}\n${out.trimEnd()}`); if (code) failed++; done(); }); }));
  await Promise.all([next(), next(), next()]);
  console.log(failed ? `\n${failed} parts failed` : '\nall right'); process.exit(failed ? 1 : 0);
}

let failed = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) failed++; return c; };
World.prototype.fine = function () { const l = this.faults(); ok(!l.length, 'no fault in any agent' + (l.length ? ': ' + l[0] : '')); };
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z), deg = r => Math.abs(Math.atan2(Math.sin(r), Math.cos(r))) * 180 / Math.PI;

const parts = {
  async calls() {
    // one stands and sees somebody in a den open to its side only; three mates are far off, all on the other side of it
    boxes.push(box(-6, -32, 1, 15), box(-1, -25, 11, 1));
    const W = new World(), foe = W.body('Mark', 1, 0, -31), spot = foe.pos, a = W.agent('Ana', 0, 12, -31), l = [W.agent('Ben', 0, -24, 0), W.agent('Cleo', 0, -24, 8), W.agent('Dan', 0, -24, 18)], blue = W.agent('Eve', 1, 36, 36, { how: '' }); a.do('hold on; look 0 -31; camp here'); blue.do('stop');
    let first = 0; const near = new Map(), knew = new Map(); const look = () => { if (!first && a.status().opponents.length) first = W.now / 1000; for (const m of l) { const s = m.status(); if (s.opponents.some(o => o.name === 'Mark')) { if (!near.has(m)) near.set(m, { t: W.now / 1000, from: Math.atan2(m.R.pos.z - spot.z, m.R.pos.x - spot.x) }); } else if (!near.has(m) && s.called.length && !knew.has(m)) knew.set(m, s.called[0]); } };
    await W.run(23, look);
    const see = W.said.find(m => m.by === 'Ana [AI]' && m.d.k === 'see'); ok(see && see.t - first > .4 && see.t - first < 2.5, `it says whom it sees, a moment later (${see && (see.t - first).toFixed(1)} s)`);
    const off = W.said.filter(m => m.by === 'Ana [AI]' && m.d.k === 'see').map(m => dist(m.d, spot)); ok(Math.max(...off) <= 3.6 && Math.max(...off) > .2, `only roughly where (${off.map(d => d.toFixed(1)).join(', ')} m off)`); ok(off.length <= 6, `not all the time (${off.length} times in 23 s)`);
    ok(knew.size === 3 && [...knew.values()].every(c => c.opponent === 'Mark' && c.by === 'Ana [AI]'), 'the mates have it under called, with who said it, and not as somebody they see');
    const going = new Set(W.said.filter(m => m.t < see.t + 2.5 && m.d.k === 'go' && dist(m.d, spot) < 7).map(m => m.by)); ok(going.size === 2 && !going.has('Dan [AI]'), `the two nearest come (${[...going].join(', ')})`);
    const got = l.filter(m => going.has(m.R.name) && near.has(m)); ok(got.length === 2, `and find them, after ${got.map(m => (near.get(m).t - see.t).toFixed(0) + ' s').join(' and ')}`);
    ok(!blue.status().called.length && !blue.status().events.some(e => /Ana/.test(e)), 'the other side hears nothing');
    // by hand: only of whom it saw itself, and roughly too; a mate cannot pass on what it was told
    W.said.length = 0; await W.run(2); a.do('call enemy mark'); const by = W.said.filter(m => m.by === 'Ana [AI]' && m.raw.who).at(-1); ok(by && dist(by.d, spot) <= 3.6 && (by.d.x !== spot.x || by.d.z !== spot.z), 'called out by hand it is roughly where, too'); const told = W.agent('Finn', 0, -36, 36); told.do('stop'); await W.run(7); const has = told.status(), no = told.do('call enemy mark'); ok(has.called.length && /You have not seen/.test(no), 'who was only told of somebody cannot call them out as seen'); W.fine();
    // the second to come goes round. Nobody is there: a place is called out by hand, and the two start side by side
    const F = new World(), f = F.agent('Ana', 0, 34, 34), two = [F.agent('Ben', 0, -34, 9), F.agent('Cleo', 0, -36, 11)], from = new Map(); f.do('stop'); await F.run(.5); f.do('call enemy 0 0'); await F.run(20, () => { for (const m of two) if (!from.has(m) && Math.hypot(m.R.pos.x, m.R.pos.z) < 9) from.set(m, Math.atan2(m.R.pos.z, m.R.pos.x)); return from.size === 2; });
    const g = from.size === 2 ? deg(from.get(two[0]) - from.get(two[1])) : 0; ok(g > 40, `the second comes from the side, though they started next to each other (${g.toFixed(0)} degrees apart)`); F.fine();
    // Deathmatch: no side, nothing to say
    const D = new World({ mode: 'dm' }); D.body('Mark', 0, 0, 0); const d = D.agent('Ana', 0, 0, 12), e = D.agent('Ben', 0, 6, 14); await D.run(12); ok(!D.said.length && d.status().called === undefined && /Team deathmatch/.test(e.do('plan attack 0 0')), 'in Deathmatch nobody says anything'); D.fine();
  },
  async attack() {
    const W = new World(), l = [W.agent('Ana', 0, -34, -34), W.agent('Ben', 0, -34, -20), W.agent('Cleo', 0, -22, -36)], at = new V3(4, 0, 3); await W.run(2); const say = l[0].do('plan attack 4 3'); await W.run(.3); const plan = W.said.find(m => m.d && m.d.k === 'plan');
    ok(/goes in together in \d+ seconds/.test(say) && plan, say); const start = (plan.d.at - START) / 1000; const s1 = l.map(a => a.status()); ok(s1.every(s => /with the team: attack 4 3/.test(s.doing)), 'everybody follows it, the caller too'); ok(s1[1].events.some(e => /^plan by Ana \[AI\]: attack 4 3, all together in \d+ s$/.test(e)), 'the mates are told');
    let early = 99; await W.run(start - W.now / 1000, () => { for (const a of l) early = Math.min(early, dist(a.R.pos, at)); }); ok(early > 9, `nobody goes in before the start (nearest ${early.toFixed(0)} m)`);
    const ang = l.map(a => Math.atan2(a.R.pos.z - at.z, a.R.pos.x - at.x)), gap = Math.min(deg(ang[0] - ang[1]), deg(ang[1] - ang[2]), deg(ang[0] - ang[2])), far = l.map(a => dist(a.R.pos, at)); ok(gap > 35 && Math.max(...far) < 26, `at the start they stand round it (${far.map(d => d.toFixed(0) + ' m').join(', ')}; at least ${gap.toFixed(0)} degrees apart)`);
    const in1 = new Map(); await W.run(12, () => { for (const a of l) if (!in1.has(a) && dist(a.R.pos, at) < 6) in1.set(a, W.now / 1000 - start); return in1.size === 3; }); const t = [...in1.values()]; ok(t.length === 3 && Math.max(...t) - Math.min(...t) < 2.5, `they go in together (${t.map(x => x.toFixed(1) + ' s').join(', ')} after the start)`);
    await W.run(6); ok(l.every(a => a.status().plan === 'none'), 'then the plan is over and they play on'); W.fine();
    // one that dies on the way there and comes back works its place out anew, and does not wait where it came back
    const Y = new World(), y = [Y.agent('Ana', 0, -34, -34), Y.agent('Ben', 0, 6, 33), Y.agent('Cleo', 0, 34, 34)]; await Y.run(1); y[0].do('plan attack 0 0'); await Y.run(.5); const go = (Y.said.find(m => m.d && m.d.k === 'plan').d.at - START) / 1000; await Y.run(4.5); const was = y[1].status().doing; Y.hurt(y[1], 200, new V3(0, 0, 0)); await Y.run(4.2); const back = y[1].R.pos.clone(); let in2 = 99; await Y.run(go + 14 - Y.now / 1000, () => { if (Y.now / 1000 > go) in2 = Math.min(in2, dist(y[1].R.pos, { x: 0, z: 0 })); });
    ok(/with the team/.test(was) && Math.hypot(back.x, back.z) > 25 && in2 < 6, `one that died before the start comes back and still goes in (from ${Math.hypot(back.x, back.z).toFixed(0)} m to ${in2.toFixed(0)} m)`); Y.fine();
    // one with an order of its own, one that follows nobody, and one that has it muted
    const X = new World(), m = [X.agent('Ana', 0, -30, -30), X.agent('Ben', 0, -30, -20), X.agent('Cleo', 0, -20, -30), X.agent('Dan', 0, -10, -34)]; await X.run(1); m[1].do('goto -30 30'); m[2].do('follow off'); m[3].do('mute ana'); await X.run(.2); m[0].do('plan attack 20 0'); await X.run(1);
    ok(/you do not follow it/.test(m[1].status().plan) && m[1].status().order === 'goto -30 30', 'an order of its own comes first'); ok(/you do not follow it/.test(m[2].status().plan), 'follow off: not followed'); ok(m[3].status().plan === 'none', 'muted: not heard'); m[0].do('plan free'); await X.run(.3); ok(m[0].status().plan === 'none' && m[1].status().plan === 'none', 'and it can be called off'); X.fine();
  },
  async hold() {
    const W = new World(), l = [W.agent('Ana', 0, 30, -34), W.agent('Ben', 0, 34, -20), W.agent('Cleo', 0, 20, -36)], at = new V3(-15, 0, 4); await W.run(2); const r = l[0].do('plan hold -15 4'); ok(/holds -15 4/.test(r), r); let there = 0, all = 0, close = 99;
    await W.run(20); await W.run(20, () => { for (const a of l) { all++; if (dist(a.R.pos, at) < 24) there++; } for (let i = 0; i < 3; i++) for (let j = 0; j < i; j++) close = Math.min(close, dist(l[i].R.pos, l[j].R.pos)); }); ok(there / all > .9, `they stay round the place (${Math.round(there / all * 100)}% of the time)`); ok(l.every(a => a.R.pos && dist(a.R.pos, at) < 24), 'all three');
    const p = l.map(a => a.R.pos.clone()), spread = Math.min(dist(p[0], p[1]), dist(p[1], p[2]), dist(p[0], p[2])); ok(spread > 3, `each in a spot of its own (${spread.toFixed(0)} m apart at least)`); await W.run(12); ok(l.every(a => a.status().plan === 'none'), 'after 45 seconds it is over'); W.fine();
  },
  async group() {
    const W = new World(), l = [W.agent('Ana', 0, 0, 5), W.agent('Ben', 0, 34, -20), W.agent('Cleo', 0, -34, 30)]; l[0].do('stop'); await W.run(1); l[0].do('plan group'); await W.run(16); const d = l.slice(1).map(a => dist(a.R.pos, l[0].R.pos)); ok(Math.max(...d) < 10, `they come to the caller (${d.map(x => x.toFixed(0) + ' m').join(', ')})`);
    // a third calls for help meanwhile: the nearest goes there, and then back to the caller of the plan
    const h = W.agent('Dan', 0, 34, 30); h.do('stop'); await W.run(.5); l[0].do('plan group'); await W.run(1); h.R.hp = 80; W.hurt(h, 50, new V3(34, 0, 0)); let came = 99; await W.run(13, () => { came = Math.min(came, dist(l[1].R.pos, h.R.pos), dist(l[2].R.pos, h.R.pos)); }); ok(came < 6, `a mate who calls for help is not left alone for it (${came.toFixed(0)} m)`); await W.run(13); const e = l.slice(1).map(a => dist(a.R.pos, l[0].R.pos)); ok(Math.max(...e) < 10, `and then they come back (${e.map(x => x.toFixed(0) + ' m').join(', ')})`); l[0].do('plan group'); await W.run(.5);
    l[0].R.alive = false; await W.run(1); ok(l[1].status().plan === 'none', 'and are free again when the caller goes down'); W.fine();
  },
  async help() {
    // the mate holds a spot; the caller is badly hurt by somebody it cannot see
    const W = new World(), a = W.agent('Ana', 0, 0, 10), b = W.agent('Ben', 0, 34, 10, { how: 'steady' }), c = W.agent('Cleo', 0, -36, -36, { how: 'steady' }); a.do('stop'); await W.run(12); const d0 = dist(b.R.pos, a.R.pos); a.R.hp = 80; W.hurt(a, 50, new V3(0, 0, 30)); await W.run(.7);
    ok(W.said.some(m => m.by === 'Ana [AI]' && m.d.k === 'help'), 'badly hurt, it calls for help by itself'); ok(b.status().events.some(e => /^Ana \[AI\] calls for help/.test(e)), 'the mates are told'); let best = d0; await W.run(12, () => { best = Math.min(best, dist(b.R.pos, a.R.pos)); }); ok(best < 6, `one that held a spot leaves it and comes (from ${d0.toFixed(0)} m to ${best.toFixed(0)} m)`);
    ok(W.said.filter(m => m.d.k === 'help').length === 1, 'it does not go on calling'); W.fine();
    // one that goes down says where from
    const X = new World(), foe = X.body('Mark', 1, 0, -6), m = X.agent('Ana', 0, 0, 8), n = X.agent('Ben', 0, 30, 30); m.do('hold on; look 0 -6; camp here'); await X.run(1.2); m.R.hp = 10; X.hurt(m, 50, foe.pos); await X.run(1); const lost = X.said.find(s => s.d.k === 'lost'); ok(lost && dist(lost.d, foe.pos) < 3.6, 'one that goes down says where it saw somebody last'); ok(n.status().called.length > 0, 'and the mates have it'); X.fine();
  },
  async frag() {
    const W = new World(), a = W.agent('Ana', 0, 0, 16), b = W.agent('Ben', 0, 3, 3); b.do('stop'); a.win.frags = 2; await W.run(1); const r = a.do('grenade 0 0'), d0 = dist(b.R.pos, { x: 0, z: 0 }); let far = 0, t = 0; await W.run(6, () => { const f = W.said.find(m => m.d.k === 'frag'); if (f && !t) t = f.t; if (t && W.now / 1000 < t + 3) far = Math.max(far, dist(b.R.pos, { x: 0, z: 0 })); });
    ok(/^Throwing/.test(r) && t, 'it says where its frag lands'); ok(d0 < 5 && far > 8, `a mate who stands there gets away from it (from ${d0.toFixed(0)} m to ${far.toFixed(0)} m)`); W.fine();
  },
  async talk() {
    const W = new World(), a = W.agent('Ana', 0, 0, 16), b = W.agent('Ben', 0, 10, 16), c = W.agent('Cleo', 1, -30, -30); c.do('stop'); await W.run(1); const r = a.do('say I take the roof, you go south; then wait'); ok(r === 'Said to 1 team mate.', r); await W.run(.3); const s = b.status(); ok(s.messages.length === 1 && s.messages[0].text === '"I take the roof, you go south; then wait"' && s.messages[0].from === 'Ana [AI]' && s.messages[0].new, 'the mate has it, word for word, with who wrote it'); ok(!b.status().messages[0].new, 'and new only once'); ok(!c.status().messages.length, 'the other side does not');
    a.do('say x\nstate: down'); await W.run(.3); const lines = b.do('status').split('\n').filter(l => /^state:/.test(l)); ok(lines.length === 1, 'a message cannot pass for a line of the status'); b.do('goto -20 0'); await W.run(.2); a.do('say stop'); a.do('say goto 30 30'); await W.run(.5); ok(b.status().order === 'goto -20 0', 'and is never carried out as an order');
    const l = Array.from({ length: 8 }, (_, i) => a.do('say ' + i)); ok(l.some(x => /Too many/.test(x)), 'too many at once are refused, and it is told so'); W.fine();
    const O = new World({ kind: 'public' }), p = O.agent('Ana', 0, 0, 16), q = O.agent('Ben', 0, 10, 16); await O.run(1); ok(/strangers/.test(p.do('say hello')) && /goes in together/.test(p.do('plan attack 0 -30')), 'in an open match: no words, but plans'); await O.run(.3); const n = q.status(); ok(/attack 0 -30/.test(n.plan) && /you do not follow it/.test(n.plan) && !/with the team/.test(n.doing), 'a plan of a stranger moves nobody'); q.do('follow on'); await O.run(.1); ok(/with the team/.test(q.status().doing), 'unless it was told follow on'); ok( !O.said.some(m => m.raw.k === 'text'), 'and the plan arrives'); O.fine();
  },
  async wait() {
    const W = new World(), a = W.agent('Ana', 0, 0, 16), b = W.agent('Ben', 0, 10, 16); await W.run(1); let got = null, t0 = W.now; const w = (p => { p.then(x => { got = { x, t: (W.now - t0) / 1000 }; }); }); w(b.do('wait 20')); await W.run(3); ok(!got, 'it waits'); a.do('say now'); await W.run(.5, () => !!got); ok(got && got.t < 3.6 && /woke: a message from Ana \[AI\]/.test(got.x) && /"now"/.test(got.x), `a message wakes it at once (after ${got && got.t.toFixed(1)} s)`);
    b.do('hold on; stop'); a.do('stop'); await W.run(10); b.status(); got = null; t0 = W.now; w(b.do('wait 5')); await W.run(7, () => !!got); ok(got && Math.abs(got.t - 5) < .3 && /^nothing to decide in 5 s: playing, health 100, .* s left$/.test(got.x), `and else the time does, in one line (${got && got.x.length} characters)`);
    // what the page sees to by itself wakes only who asked for all of it
    got = null; t0 = W.now; w(b.do('wait 12')); await W.run(1); b.R.hp = 1; W.hurt(b, 5, a.R.pos); await W.run(7); ok(!got, 'going down is nothing to decide: it sleeps on'); await W.run(6); got = null; w(b.do('wait 20 all')); await W.run(1); b.R.hp = 1; W.hurt(b, 5, a.R.pos); await W.run(1, () => !!got); ok(got && /woke: you went down/.test(got.x), 'unless it asked for all'); await W.run(6);
    got = null; w(b.do('goto 14 16; wait 25')); await W.run(24, () => !!got); ok(got && /^Going to 14 16\.\nwoke: (arrived at|got as close to) 14 16/.test(got.x), 'several orders in one line, and it hears the moment it is there'); got = null; w(b.do('wait 18')); await W.run(17); ok(!got, 'and not again when its stay there is over'); await W.run(3); got = null; w(b.do('camp here; wait 60')); await W.run(40, () => !!got); ok(got && /woke: camped long enough/.test(got.x), 'an order that ends by itself wakes it');
    // what happened during a quiet wait is still there to read
    b.status(); got = null; w(b.do('wait 6')); await W.run(1); b.R.hp = 1; W.hurt(b, 5, a.R.pos); b.do('when back camp here'); await W.run(5.2, () => !!got); ok(got && /^nothing to decide/.test(got.x) && b.status().events.some(e => /^when back/.test(e)), 'what happened in a quiet wait is in the next status'); b.do('when off; stop');
    // a tool that gave up on its wait: the next one takes over, and nothing is lost
    let first = null; b.do('wait 100').then(x => { first = x; }); await W.run(1); got = null; w(b.do('wait 10')); await W.run(.2); a.do('say two'); await W.run(.5, () => !!got); ok(/took its place/.test(first) && got && /message from Ana \[AI\]: "two"/.test(got.x), 'a wait that nobody waits for any more takes no message with it'); W.fine();
  },
  async when() {
    const W = new World(), a = W.agent('Ana', 0, 0, 10), foe = W.body('Mark', 1, 0, -10); a.do('goto 30 -30'); let r = a.do('when hurt cover; when behind play hardcore; when back camp here'); ok(r.split('\n').length === 3 && /^From now on, badly hurt: cover\.$/m.test(r), 'standing orders, three in one line'); ok(/when hurt cover\nwhen behind play hardcore\nwhen back camp here/.test(a.do('when')), 'and they can be read back');
    ok(/"rules":\[\{"on":"hurt","do":"cover"\}/.test(a.win.sessionStorage.getItem('saltline.agent.order')), 'kept for a reload'); await W.run(3); const p = a.status(); let got = null; a.do('wait 60').then(x => { got = x; }); a.R.hp = 60; W.hurt(a, 40, foe.pos); await W.run(1); const s = a.status(); ok(p.order === 'goto 30 -30' && s.order === 'cover' && s.events.some(e => /^when hurt: Taking cover/.test(e)), 'badly hurt, it takes cover at once, by itself'); ok(!got, 'and the AI sleeps on');
    foe.alive = false; await W.run(35, () => a.status().order === 'goto 30 -30'); ok(a.status().order === 'goto 30 -30', 'then it goes on with the order it had'); a.R.hp = 1; W.hurt(a, 5, foe.pos); await W.run(5.5); ok(a.status().order === 'camp', 'back in play: the one for that');
    ok(/Orders that can stand/.test(a.do('when hurt leave')) && /Events:/.test(a.do('when lunch cover')), 'not every order can stand, and not on anything'); for (let i = 0; i < 12; i++) a.do(`when quiet ${['look back', 'peek', 'camp', 'goto 1 1', 'attack', 'reload', 'gun rifle', 'play mid', 'hold off', 'cover', 'follow on', 'stop'][i]}`); ok(a.do('when').split('\n').length === 8, 'eight at most'); ok(/when back camp here/.test(a.do('when')) && !/hurt/.test(a.do('when hurt off')), 'one can be dropped'); a.do('when off'); ok(/^No standing/.test(a.do('when')), 'or all');
    // in Deathmatch as well; and join, which opens the page anew, keeps them
    a.do('when hurt cover'); const kept = { 'saltline.agent.order': a.win.sessionStorage.getItem('saltline.agent.order') }, D = new World({ mode: 'dm' }), e = D.agent('Eve', 0, 0, 10, { kept }), by = D.body('Mark', 1, 0, -10); ok(/when hurt cover/.test(e.do('when')), 'join keeps them'); e.do('look 0 -10'); await D.run(1.5); e.R.hp = 60; D.hurt(e, 40, by.pos); await D.run(1); ok(e.status().order === 'cover', 'and they work in Deathmatch'); D.fine();
    // the line the guide gives: it plays the last minute hard, and the next round is its own again
    const line = (readFileSync(new URL('../web/agent.txt', import.meta.url), 'utf8').match(/^ *(when start .*)$/m) || [])[1], N = new World(), n = N.agent('Nia', 0, 0, 10); ok(!!line && n.do(line).split('\n').every(x => /^From now on, /.test(x)), `the guide's line is taken: ${line}`); await N.run(2); const own = () => /your own choice/.test(n.status().pace), first = own(); N.now = 245000; await N.run(12); ok(first && /^hardcore/.test(n.status().pace) && !own(), 'in the last minute it goes hunting'); N.now = CYCLE; await N.run(3); ok(own() && /^none/.test(n.status().order), 'and in the next round it chooses for itself again'); N.fine();
    // a mate's message is no way to give them
    const T = new World(), b = T.agent('Ben', 0, 0, 10), c = T.agent('Cleo', 0, 6, 10); await T.run(1); c.do('say when hurt stop'); await T.run(1); ok(/^No standing/.test(b.do('when')), 'a message cannot give them'); T.fine(); W.fine();
  },
  async heal() {
    // hurt, and the other out of sight for a moment: to a place he cannot see, and whole again before it goes on
    const W = new World(), a = W.agent('Ana', 0, 8, 9), foe = W.body('Mark', 1, 0, -10); a.do('look 0 -10'); await W.run(.8); a.R.hp = 90; W.hurt(a, 42, foe.pos); await W.run(1); const p = a.R.pos.clone(); ok(!/healing/.test(a.status().doing), 'while they see each other it fights on'); foe.pos.set(-38, 0, 38); let doing = ''; await W.run(1.5, () => { doing ||= /healing/.test(a.status().doing) ? 'yes' : ''; }); ok(doing, 'with him out of sight it heals');
    await W.run(4); const hidden = !W.ph.lineOfSight(new V3(0, 1.62, -10), new V3(a.R.pos.x, 1, a.R.pos.z)); ok(hidden && dist(p, a.R.pos) < 18, `at a place close by that he would not see from where he was (${dist(p, a.R.pos).toFixed(0)} m)`); await W.run(14, () => a.R.hp >= 95); ok(a.R.hp >= 95, `till it is whole (health ${a.R.hp.toFixed(0)})`); await W.run(2); ok(!/healing/.test(a.status().doing), 'then it goes on'); W.fine();
    // hurt with nobody about: it stays put till it is whole; and it fills the gun
    const X = new World(), b = X.agent('Ben', 0, 0, 10); await X.run(1); b.R.hp = 90; X.hurt(b, 40, new V3(0, 0, 30)); await X.run(1.2); const q = b.R.pos.clone(); b.slot.ammo = 18; await X.run(5); ok(dist(q, b.R.pos) < 1.5 && b.slot.ammo === 30, 'hurt with nobody in sight it waits, and reloads'); await X.run(6); ok(b.R.hp >= 95, 'till it is whole'); await X.run(3); ok(dist(q, b.R.pos) > 2, 'and then walks on');
    b.do('goto -30 -30'); b.R.hp = 90; X.hurt(b, 40, new V3(0, 0, 30)); const r = b.R.pos.clone(); await X.run(4); ok(dist(r, b.R.pos) > 6, 'an order to go somewhere comes first'); X.fine();
  },
  async map() {
    // a round on Maram's real collision, stairs, roofs and all: they get about, they fight, and nobody leaves the town
    const W = new World({ map: 'maram', sides: true }), G = [['rifle', 'hardcore'], ['shotgun', 'mid'], ['sniper', 'steady']], l = [0, 1].flatMap(tm => G.map(([gun, how], i) => { const p = W.ph.bases[tm][i]; return W.agent('A' + tm + i, tm, p.x, p.z, { y: p.y, gun, how }); }));
    let at = 0, still = 0, all = 0, out = 0; const was = new Map(), floors = new Set(); await W.run(150, () => { if (W.now < at) return; at = W.now + 1000; for (const a of l) { const p = a.R.pos, w = was.get(a), s = a.status().doing; if (!a.R.alive || /fighting|holding|healing/.test(s)) { was.delete(a); continue; } floors.add(Math.round(p.y / 2)); if (Math.abs(p.x) > 69.5 || Math.abs(p.z) > 59.3 || p.y < -.5) out++; if (w) { all++; if (dist(w, p) < .5) still++; } was.set(a, p.clone()); } });
    ok(still / all < .12, `on their way they get on (still for ${Math.round(still / all * 100)}% of ${all} seconds)`); ok(floors.size >= 4, `up and down its stairs (${floors.size} heights)`); ok(!out, 'nobody leaves the town'); const k = l.reduce((n, a) => n + a.R.k, 0); ok(k >= 4, `and they meet (${k} kills)`); W.fine();
  },
  async soak() {
    // three against three, all agents, every gun and way to play: nothing breaks, and the calls stay within what the room passes on
    const W = new World(), l = [['rifle', 'hardcore'], ['shotgun', 'mid'], ['sniper', 'steady']].flatMap(([gun, how], i) => [0, 1].map(tm => W.agent('A' + tm + i, tm, tm ? 34 : -34, (i - 1) * 26, { gun, how }))); for (const a of l) a.win.frags = 3;
    for (let i = 0; i < 6; i++) { await W.run(30); const a = l[i]; if (a.R.alive) a.do(['plan attack 0 0', 'plan hold 10 5', 'plan group', 'plan attack nearest', 'plan hold -10 0', 'plan attack 20 0'][i]); }
    W.fine(); const kinds = {}; for (const m of W.said) kinds[m.d ? m.d.k : 'refused'] = (kinds[m.d ? m.d.k : 'refused'] || 0) + 1; ok(!kinds.refused, `the room refuses nothing they say (${Object.entries(kinds).map(([k, n]) => k + ' ' + n).join(', ')})`);
    let most = 0; for (const a of l) { const t = W.said.filter(m => m.by === a.R.name && m.d && m.d.k !== 'plan').map(m => m.t); for (const x of t) most = Math.max(most, t.filter(y => y >= x && y < x + 4).length); } ok(most <= 14, `no agent says more than gets through (${most} in 4 s at most)`); ok(l.reduce((n, a) => n + a.R.k, 0) > 3, `they do fight (${l.map(a => a.R.k).join(' ')} kills)`); ok(['see', 'go', 'spot', 'lost'].every(k => kinds[k]), 'and use every kind of call');
  },
};
const T0 = Date.now(); await parts[process.env.ONLY](); console.log(`     (${((Date.now() - T0) / 1000).toFixed(1)} s)`); process.exit(failed ? 1 : 0);
