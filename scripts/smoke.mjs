// Protocol smoke test against a running server (default: wrangler dev on :8787).
//   node scripts/smoke.mjs [http://localhost:8787]
const base = process.argv[2] || 'http://localhost:8787';
const wsBase = base.replace(/^http/, 'ws');
let failed = 0;
const ok = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const CODE = /^[A-HJ-NP-Z2-9]{6}$/;
// The server limits requests per address (src/worker.js). This test makes more rooms in a minute than any player, so
// each run speaks from an address of its own (locally the server takes the address a request gives; at Cloudflare it
// is the real one)
const RUN_IP = `192.0.2.${1 + Math.floor(Math.random() * 250)}`;
const realFetch = globalThis.fetch;
globalThis.fetch = (u, o = {}) => realFetch(u, { ...o, headers: { 'cf-connecting-ip': RUN_IP, ...(o.headers || {}) } });

function client(code, n, query = '') {
  const peer = 'peer' + String(n).padStart(4, '0');
  const ws = new WebSocket(`${wsBase}/api/rooms/${code}/ws?peer=${peer}&uid=user-${n}xx${query}`, { headers: { 'cf-connecting-ip': RUN_IP } });
  const c = { peer, ws, msgs: [], closed: null };
  ws.onmessage = e => { if (e.data !== 'pong') c.msgs.push(JSON.parse(e.data)); };
  ws.onclose = e => { c.closed = e.code; };
  c.ready = new Promise(r => { ws.onopen = r; ws.onerror = r; });
  c.hello = async () => { for (let i = 0; i < 50 && !c.msgs.some(m => m.t === 'hello' || m.t === 'error'); i++) await sleep(50); return c.msgs.find(m => m.t === 'hello'); };
  c.send = m => ws.send(JSON.stringify(m));
  c.in = async () => { await c.ready; return c.hello(); };
  // the room has closed this socket. (Node's WebSocket hears a close made while the room is still answering the
  // connection, or one made for another socket, only as CLOSING: its close event and code never come. Chrome gets
  // the code, 4003 or 4009, about two seconds later.)
  c.shut = () => c.closed !== null || ws.readyState >= 2;
  // the guns on the ground, as the room lists them when asked
  c.list = async () => { const from = c.msgs.length; c.send({ t: 'drops', d: {} }); for (let i = 0; i < 100; i++) { const m = c.msgs.slice(from).find(x => x.t === 'drops' && x.list); if (m) return m.list; await sleep(50); } return null; };
  return c;
}
const newRoom = async body => (await (await fetch(base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })).json()).code;
const quick = async body => (await (await fetch(base + '/api/quick', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })).json()).code;
const GUN = { g: 'rifle', m: 30, r: 150, x: 1, y: 0, z: 1, yw: 0, rd: 5, md: 'dm' };

const page = await fetch(base + '/r/ABCDEF');
ok(page.ok && (await page.text()).includes('/net.js'), 'invite link serves the game with net.js');
ok((await fetch(base + '/net.js')).ok, 'net.js is served');

const created = await fetch(base + '/api/rooms', { method: 'POST' });
const { code } = await created.json();
ok(created.status === 201 && /^[A-HJ-NP-Z2-9]{6}$/.test(code), `create room -> ${code}`);
let info = await (await fetch(`${base}/api/rooms/${code}`)).json();
ok(info.exists && info.players === 0 && info.max === 10, 'room info: exists, 0/10');
ok(info.map === 'terminal', `a room made without a map plays the harbour (${info.map})`);
{
  const post = map => fetch(base + '/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ map }) }).then(r => r.json());
  const col = await post('colosseum'), bad = await post('atlantis');
  ok(col.map === 'colosseum' && (await (await fetch(`${base}/api/rooms/${col.code}`)).json()).map === 'colosseum', 'a room keeps the map it was made with (colosseum)');
  ok(bad.map === 'terminal' && (await (await fetch(`${base}/api/rooms/${bad.code}`)).json()).map === 'terminal', 'an unknown map falls back to the harbour');
}
ok(!(await (await fetch(`${base}/api/rooms/ZZZZZ2`)).json()).exists, 'unknown room: exists=false');

const a = client(code, 1); await a.ready; const ha = await a.hello();
ok(ha && ha.peers.length === 0, 'first player gets hello with no peers');
a.ws.send(JSON.stringify({ t: 'p', d: { m: 'dm', p: [1, 2, 3], n: 'alpha' } }));
await sleep(150);

const b = client(code, 2); await b.ready; const hb = await b.hello();
ok(hb && hb.peers.length === 1 && hb.peers[0].p.n === 'alpha' && hb.peers[0].p.p[2] === 3, 'second player sees first player and their stored presence');
await sleep(150);
ok(a.msgs.some(m => m.t === 'join' && m.peer === b.peer), 'first player is told about the join');

b.ws.send(JSON.stringify({ t: 'p', d: { p: [4, 5, 6] } }));
await sleep(150);
const rel = a.msgs.find(m => m.t === 'p' && m.peer === b.peer);
ok(rel && rel.d.p[0] === 4, 'presence delta is relayed');
ok(!b.msgs.some(m => m.t === 'p' && m.peer === b.peer), 'sender does not get its own echo');

a.ws.send('ping'); await sleep(100);

// fill to 10, then the 11th is refused
const more = [];
for (let i = 3; i <= 10; i++) { const c = client(code, i); more.push(c); await c.ready; await c.hello(); }
info = await (await fetch(`${base}/api/rooms/${code}`)).json();
ok(info.players === 10, `room info: 10/10 (got ${info.players})`);
const x = client(code, 11); await x.ready; await x.hello(); await sleep(200);
ok(x.msgs.some(m => m.t === 'error' && m.code === 'full'), '11th player is refused with "full"');
ok(!more[0].msgs.some(m => m.t === 'join' && m.peer === x.peer), 'refused player is never announced');

// reconnect with the same peer id replaces the old socket without a leave
const a2 = client(code, 1); await a2.ready; const ha2 = await a2.hello(); await sleep(200);
ok(ha2 && ha2.peers.length === 9, 'reconnect with same peer id is accepted while room is full');
ok(!b.msgs.some(m => m.t === 'leave' && m.peer === a.peer), 'no leave is announced for a replaced socket');
ok(!b.msgs.some(m => m.t === 'join' && m.peer === a.peer), 'no join is announced for a replaced socket (a reconnect is the same player)');
ok(ha2 && !ha2.peers.some(p => p.peer === a.peer), 'the replaced socket is not in its own hello');
{ // a late joiner still sees the player's state from before the reconnect
  const rest = more.slice(0, 7);
  const late = client(code, 2); // b's peer id: b is still in, so this is b reconnecting; the room stays at 10
  await late.ready; const hl = await late.hello();
  const pa = hl && hl.peers.find(p => p.peer === a.peer);
  ok(pa && pa.p && pa.p.n === 'alpha', 'a reconnected player keeps their stored state until they send a new one');
  ok(!rest.some(c => c.msgs.some(m => m.t === 'join' && m.peer === late.peer)), 'and that reconnect is not announced either');
  b.ws = late.ws; b.msgs = late.msgs; // b carries on as the new socket
}

b.ws.close(1000); await sleep(300);
ok(a2.msgs.some(m => m.t === 'leave' && m.peer === b.peer), 'leave is announced when a player disconnects');

const bad = client('ZZZZZ2', 12); await bad.ready; await bad.hello(); await sleep(200);
ok(bad.msgs.some(m => m.t === 'error' && m.code === 'not_found'), 'joining an unknown room is refused with "not_found"');


// voice signalling goes to one peer only
{
  const room2 = (await (await fetch(base + '/api/rooms', { method: 'POST' })).json()).code;
  const p1 = client(room2, 21), p2 = client(room2, 22), p3 = client(room2, 23);
  for (const c of [p1, p2, p3]) { await c.ready; await c.hello(); }
  p1.ws.send(JSON.stringify({ t: 'sig', to: p2.peer, d: { k: 'offer', sdp: 'v=0' } }));
  await sleep(200);
  const got = p2.msgs.find(m => m.t === 'sig');
  ok(got && got.from === p1.peer && got.d.k === 'offer', 'voice signal reaches its target');
  ok(!p3.msgs.some(m => m.t === 'sig'), 'voice signal is not seen by anyone else');
  const ice = await fetch(`${base}/api/ice?room=${room2}`);
  const ij = await ice.json();
  ok(ice.ok && ij.iceServers.some(s => [].concat(s.urls).some(u => u.includes('cloudflare.com'))), 'ICE servers come from Cloudflare');
  ok((await fetch(`${base}/api/ice?room=ZZZZZ2`)).status === 404, 'ICE servers are only handed out for real rooms');
  ok(!ij.iceServers.some(s => [].concat(s.urls).some(u => /^turns?:/.test(u))), 'anyone with a room code gets STUN only: no TURN credentials over plain HTTP');
  // a player in the room asks the room itself (TURN credentials, when a key is set, go only this way); once in a few seconds
  const asks = () => p1.msgs.filter(m => m.t === 'ice').length;
  p1.send({ t: 'ice', d: {} }); await sleep(300);
  const first = p1.msgs.find(m => m.t === 'ice');
  p1.send({ t: 'ice', d: {} }); await sleep(300);
  ok(first && Array.isArray(first.iceServers) && first.iceServers.length && asks() === 1 && !p2.msgs.some(m => m.t === 'ice'),
    `a player in the room gets voice servers over its socket (${first && first.ttl ? 'TURN for ' + first.ttl + ' s' : 'STUN: no TURN key here'}), only the one who asked, once in a few seconds`);
  for (const c of [p1, p2, p3]) c.ws.close();
}

// quick play fills one room before opening another
{
  const q1 = (await (await fetch(base + '/api/quick', { method: 'POST' })).json()).code;
  const q2 = (await (await fetch(base + '/api/quick', { method: 'POST' })).json()).code;
  ok(CODE.test(q1) && q1 === q2, `quick play puts players together (${q1}, ${q2})`);
  const qc = async () => (await fetch(base + '/api/quick', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ map: 'colosseum' }) })).json();
  const c1 = await qc(), c2 = await qc();
  ok(CODE.test(c1.code) && c1.code === c2.code && c1.code !== q1 && c1.map === 'colosseum', `quick play keeps maps apart (harbour ${q1}, colosseum ${c1.code})`);
  ok((await (await fetch(`${base}/api/rooms/${c1.code}`)).json()).map === 'colosseum', 'a quick-play room knows its map');
  const qs = [];
  for (let i = 0; i < 10; i++) { const c = client(q1, 30 + i); qs.push(c); await c.ready; await c.hello(); }
  await sleep(300);
  const st = await (await fetch(base + '/api/online')).json();
  ok(st.dm.players >= 10 && st.dm.matches >= 1, `online counts quick-play players (${st.dm.players} in ${st.dm.matches} matches)`);
  ok(st.rooms.rooms >= 1 && st.rooms.players >= 1, `online counts private rooms (${st.rooms.rooms} rooms, ${st.rooms.players} players)`);
  ok(st.online === st.dm.players + st.rooms.players, `online is the sum (${st.online})`);
  ok(/max-age=\d/.test((await fetch(base + '/api/online')).headers.get('cache-control') || ''), 'the online numbers may be kept a few seconds (every home screen asks)');
  const q3 = (await (await fetch(base + '/api/quick', { method: 'POST' })).json()).code;
  ok(CODE.test(q3) && q3 !== q1, `a full public room is skipped (${q3})`);
  for (const c of qs) c.ws.close();
}

for (const c of [a, a2, ...more]) try { c.ws.close(); } catch { /* fine */ }
await sleep(200);

// quick play: players who ask at the same moment get the same room, and a leave does not give away a held place
{
  // (thirty, so the rooms have to be made while others are asking; four rooms at most, as places held by an earlier run may be in the way)
  const codes = await Promise.all(Array.from({ length: 30 }, () => quick({ map: 'alpine', mode: 'tdm' })));
  const rooms = [...new Set(codes)];
  ok(codes.every(c => CODE.test(c)) && rooms.length <= 4, `thirty players asking at once fill rooms together, not a room each (${rooms.length} rooms)`);
  const x = await quick({ map: 'maram' });
  const ps = [];
  for (let i = 0; i < 9; i++) { const c = client(x, 60 + i); ps.push(c); await c.in(); }
  await sleep(300); // nine in, and nobody on their way
  const held = await quick({ map: 'maram' }); // the tenth place, held for a player on their way
  ps[8].ws.close(); await sleep(300); // one leaves: eight in, one on the way
  const ninth = await quick({ map: 'maram' }), over = await quick({ map: 'maram' });
  ok(held === x && ninth === x && CODE.test(over) && over !== x, `a player leaving does not give away the place held for one on their way (${x}: ${held}, ${ninth}, then ${over})`);
  for (const c of ps) c.ws.close();
}

// a private room's map: the same map again changes nothing, a change clears the ground, and a page still on the old map adds nothing to the new one
{
  const code = await newRoom({ map: 'colosseum' });
  const p1 = client(code, 70), p2 = client(code, 71); await p1.in(); await p2.in();
  p1.send({ t: 'drop', d: { items: [GUN] } }); await sleep(200);
  p1.send({ t: 'map', d: { map: 'colosseum' } }); await sleep(300);
  ok(!p2.msgs.some(m => m.t === 'map') && (await p1.list()).length === 1, 'asking for the map a room already plays changes nothing, and the guns stay on the ground');
  p1.send({ t: 'map', d: { map: 'alpine' } }); p2.send({ t: 'map', d: { map: 'maram' } }); await sleep(300);
  const moves = p2.msgs.filter(m => m.t === 'map'), now = moves[0] && moves[0].map; // whichever of the two the room read first
  ok(moves.length === 1 && (now === 'alpine' || now === 'maram') && (await (await fetch(`${base}/api/rooms/${code}`)).json()).map === now, `a map change reaches everyone, and a second one in the same moment is not made (${now})`);
  p1.send({ t: 'drop', d: { items: [GUN] } }); await sleep(200); // p1 has not reloaded yet: its page is still on the old map
  const p3 = client(code, 72); const h3 = await p3.in();
  ok(h3 && h3.map === now && h3.drops.length === 0 && (await p1.list()).length === 0, 'a gun dropped by a page still on the old map does not land on the new one');
  p3.send({ t: 'drop', d: { items: [GUN] } }); await sleep(200);
  const l3 = await p3.list();
  p1.send({ t: 'take', d: { id: l3[0] && l3[0].id } }); await sleep(200);
  ok(l3.length === 1 && (await p3.list()).length === 1 && p1.msgs.some(m => m.t === 'drops' && m.fail), 'a page on the new map drops as before, and the old page cannot take from it');
  for (const c of [p1, p2, p3]) c.ws.close();
}

// a player's place is their tab's: with the tab's key the room gives it to nobody else, and the room numbers players in the order they came
{
  const code = await newRoom();
  const K1 = '&k=' + 'a'.repeat(24), K2 = '&k=' + 'b'.repeat(24);
  const v = client(code, 90, K1), o = client(code, 91); const hv = await v.in(); const ho = await o.in();
  v.send({ t: 'p', d: { n: 'victim', k: 7 } }); await sleep(150);
  const from = o.msgs.length;
  const noKey = client(code, 90), wrong = client(code, 90, K2); await noKey.in(); await wrong.in(); await sleep(300);
  const taken = c => c.msgs.some(m => m.t === 'error' && m.code === 'taken') && !c.msgs.some(m => m.t === 'hello') && c.shut();
  ok(taken(noKey) && taken(wrong) && !v.shut() && !o.msgs.slice(from).length,
    'another page connecting under a player\'s id, without their key or with another, is refused as "taken" (4003); the player stays and nobody hears of it');
  ok(!JSON.stringify(ho).includes('a'.repeat(24)), 'the key is never sent to other players');
  const again = client(code, 90, K1); const ha = await again.in(); await sleep(300);
  ok(ha && v.shut() && ha.j === hv.j && !o.msgs.slice(from).some(m => m.t === 'join' || m.t === 'leave'), 'the same tab (same key) takes its place back quietly, as a reconnect always did, and keeps its number');
  const late = client(code, 92); const hl = await late.in(); await sleep(200);
  const seen = hl && hl.peers.find(p => p.peer === v.peer);
  ok(hv.j === 1 && ho.j === 2 && hl.j === 3 && seen && seen.j === 1 && seen.p.n === 'victim' && o.msgs.some(m => m.t === 'join' && m.peer === late.peer && m.j === 3), `players are numbered in the order they came in (${hv.j}, ${ho.j}, ${hl.j}), and everyone is told the same numbers`);
  again.ws.close(); await sleep(300); // the tab goes (a reload): for a minute its id is still its own
  const thief = client(code, 90, K2); await thief.in(); await sleep(200);
  const back = client(code, 90, K1); const hb = await back.in(); await sleep(200);
  ok(taken(thief) && hb && hb.j === 1, 'after the tab has gone its id cannot be picked up by another page; the tab itself comes back to its number');
  ok((await client(code, 93, '&k=short').in()) === undefined, 'a key of the wrong shape is a bad request');
  // a page from before keys (none sent) is replaced as it always was, also by its own reload, which now brings a key
  const old = client(code, 94); await old.in();
  const reloaded = client(code, 94, K2); const hr = await reloaded.in(); await sleep(200);
  ok(hr && old.shut(), 'a page without a key is replaced as before (4009), and its reload comes back with one');
  for (const c of [o, late, back, reloaded]) c.ws.close();
}

// presence: everything the game sends goes through, and a page cannot make the others carry keys without end
{
  const code = await newRoom();
  const p1 = client(code, 75), p2 = client(code, 76); await p1.in(); await p2.in();
  // every key a page sends today: the game's match and lobby presence, the key its leave clears, and the mic (vm, net.js)
  const real = { m: 'tdm', tm: 1, p: [1.25, 0, -3.5], r: [0.5, -0.1], st: 1, hp: 100, w: 0, ks: 0, ln: 0, lo: 0, rd: 5, n: 'Ana', k: 2, d: 1, sh: [3, 0], h: [[1, 'peer0076', 26, 0]], dl: [], bx: [], g: [],
    am: [1, 2], vt: null, c: '#ff4b3e', bk: [['peer0001', 0, 3, 'user-1xx', 'Bo', 1]], kt: [[1, 0], [2, 1]], ld: 'abc123', uid: 'user-75xx', ts: [4, 2], v: null, vm: 0 };
  const nReal = Object.keys(real).length;
  p1.send({ t: 'p', d: real }); await sleep(200);
  const got = p2.msgs.find(m => m.t === 'p' && m.peer === p1.peer);
  ok(got && JSON.stringify(got.d) === JSON.stringify(real), `all ${nReal} keys a page sends are relayed as they are`);
  const seen = () => p2.msgs.filter(m => m.t === 'p' && m.peer === p1.peer);
  let from = seen().length;
  p1.send({ t: 'p', d: { ['k'.repeat(17)]: 1, 'a b': 1, ...JSON.parse('{"__proto__":{"x":1}}'), p: [2, 0, 2] } }); await sleep(200);
  const odd = seen().slice(from);
  ok(odd.length === 1 && JSON.stringify(Object.keys(odd[0].d)) === '["p"]', 'keys with odd names are left out, and the rest of the message still goes through');
  from = seen().length;
  p1.send({ t: 'p', d: Object.fromEntries(Array.from({ length: 65 }, (_, i) => ['x' + i, 1])) }); await sleep(200);
  for (let i = 0; i < 20; i++) p1.send({ t: 'p', d: { ['j' + i]: i } });
  p1.send({ t: 'p', d: { p: [3, 0, 3], j99: 1 } }); await sleep(300);
  const junk = new Set(); for (const m of seen().slice(from)) for (const k of Object.keys(m.d)) if (k !== 'p') junk.add(k);
  const last = seen().pop();
  ok(junk.size === 64 - nReal && [...junk].every(k => /^x\d+$/.test(k)), `a presence holds 64 keys: of 85 new ones, ${junk.size} are taken and the rest are not passed on`);
  ok(last && last.d.p && last.d.p[0] === 3 && !('j99' in last.d), 'a player at the limit still moves: changes to the keys they have go through');
  const big = client(code, 77), from2 = (await big.in(), p2.msgs.length);
  for (const k of ['a', 'b', 'c']) big.send({ t: 'p', d: { [k]: 'x'.repeat(5000) } });                               // 5 KB each: the third would make the state bigger than one message
  await sleep(300);
  const sizes = p2.msgs.slice(from2).filter(m => m.t === 'p' && m.peer === big.peer).length;
  const late = client(code, 78), hl = await late.in();
  const kept = hl && hl.peers.find(p => p.peer === big.peer), kept1 = hl && hl.peers.find(p => p.peer === p1.peer);
  ok(sizes === 2 && kept && Object.keys(kept.p).length === 2 && kept1 && Object.keys(kept1.p).length === 64 && kept1.p.n === 'Ana' && kept1.p.p[0] === 3, 'a state never grows past the size of one message, and a late joiner is sent only what was kept');
  for (const c of [p1, p2, big, late]) c.ws.close();
}

// guns on the ground: no gun holds more than it can, and one player can neither bury the others' guns nor sweep the ground
{
  const code = await newRoom();
  const honest = client(code, 80), x = client(code, 81); await honest.in(); await x.in();
  honest.send({ t: 'drop', d: { items: [{ ...GUN, g: 'sniper', m: 5, r: 25 }, GUN, { ...GUN, g: 'shotgun', m: 6, r: 64 }] } }); await sleep(200);
  x.send({ t: 'drop', d: { items: [{ ...GUN, m: 200, r: 9999 }, { ...GUN, g: 'shotgun', m: 200, r: 9999 }, { ...GUN, g: 'sniper', m: 200, r: 9999 }] } }); await sleep(200);
  let l = await x.list();
  const rounds = by => l.filter(i => i.by === by.peer).map(i => `${i.g} ${i.m}/${i.r}`).join(', ');
  ok(rounds(honest) === 'sniper 5/25, rifle 30/150, shotgun 6/64', `guns dropped as a player carries them keep their rounds (${rounds(honest)})`);
  ok(rounds(x) === 'rifle 30/300, shotgun 6/128, sniper 5/50', `a gun dropped with thousands of rounds holds a magazine and twice its reserve (${rounds(x)})`);
  for (let k = 0; k < 20; k++) x.send({ t: 'drop', d: { items: [GUN, GUN, GUN] } });
  await sleep(2500);
  for (let k = 0; k < 4; k++) x.send({ t: 'drop', d: { items: [GUN] } });
  await sleep(300);
  l = await x.list();
  const xs = l.filter(i => i.by === x.peer).length;
  ok(xs === 10 && l.filter(i => i.by === honest.peer).length === 3, `one player dropping 67 guns: ${xs} of theirs lie there (their own oldest went) and the other player's three are still there`);
  x.send({ t: 'take', d: { id: l.find(i => i.by === honest.peer).id, put: { g: 'rifle', m: 200, r: 9999 } } }); await sleep(200);
  l = await x.list();
  const put = l.find(i => i.tk === x.peer);
  ok(put && put.m === 30 && put.r === 300 && l.filter(i => i.by === x.peer).length === 10, 'what is put down in a swap is held to the same numbers, and counts as that player\'s');
  // seven more players put down eight each: the ground holds 48
  const crowd = [];
  for (let i = 0; i < 7; i++) { const c = client(code, 82 + i); crowd.push(c); await c.in(); for (const n of [3, 3, 2]) c.send({ t: 'drop', d: { items: Array(n).fill(GUN) } }); }
  await sleep(500);
  l = await x.list();
  ok(l.length === 48, `the ground holds 48 from everyone together (${l.length})`);
  const fails0 = x.msgs.filter(m => m.t === 'drops' && m.fail).length;
  for (const i of l) x.send({ t: 'take', d: { id: i.id } });
  await sleep(500);
  const left = (await x.list()).length, fails = x.msgs.filter(m => m.t === 'drops' && m.fail).length - fails0;
  ok(left >= 36 && fails === left,`one player asking for all 48 at once gets ${48 - left}; the other ${fails} takes are refused`);
  for (const c of [honest, x, ...crowd]) c.ws.close();
}

// requests per address: far above what friends behind one router ask for, and then refused (429). (Locally the
// address is whatever the request says it is; at Cloudflare it is the real one.)
{
  const from = ip => ({ 'cf-connecting-ip': ip, 'content-type': 'application/json' });
  const ip = '203.0.113.' + (1 + Math.floor(Math.random() * 250)); // a fresh address each run: the counts last a minute
  // (Cloudflare counts in windows of a minute, so a run that starts late in one may get a few more before the refusals)
  let made = 0, over = null;
  for (let i = 0; i < 130 && !over; i++) { const r = await fetch(base + '/api/rooms', { method: 'POST', headers: from(ip), body: '{}' }); if (r.status === 201) made++; else over = r.status; }
  const quickOver = await fetch(base + '/api/quick', { method: 'POST', headers: from(ip), body: '{}' });
  const other = await fetch(base + '/api/rooms', { method: 'POST', headers: from('198.51.100.7'), body: '{}' });
  ok(made >= 60 && over === 429 && quickOver.status === 429 && other.status === 201, `one address makes 60 rooms a minute (${made} here), then is refused (${over}, quick play ${quickOver.status}); another address is not (${other.status})`);
  const room = (await other.json()).code;
  let looks = 0, lookOver = null;
  for (let i = 0; i < 650 && !lookOver; i++) { const r = await fetch(`${base}/api/rooms/${room}`, { headers: from(ip) }); if (r.ok) looks++; else lookOver = r.status; }
  const ws = new WebSocket(`${wsBase}/api/rooms/${room}/ws?peer=peer0099&uid=user-99xx`, { headers: { 'cf-connecting-ip': ip } });
  const opened = await new Promise(r => { ws.onopen = () => r(true); ws.onerror = () => r(false); setTimeout(() => r(null), 3000); });
  ok(looks >= 300 && lookOver === 429 && opened !== true, `300 room lookups a minute (${looks} here), then lookups (${lookOver}) and connections (${opened === false ? 'refused' : opened}) are refused`);
  try { ws.close(); } catch { /* fine */ }
  const big = await (await fetch(base + '/api/rooms', { method: 'POST', headers: from('198.51.100.8'), body: JSON.stringify({ map: 'colosseum', pad: 'x'.repeat(2000) }) })).json();
  ok(big.map === 'terminal', 'a body over a kilobyte is not read: the room gets the defaults');
  // a body sent in pieces says no length (as one over HTTP/2 or 3 need not): a small one is still read, a big one is not
  const pieces = s => new ReadableStream({ start(c) { for (let i = 0; i < s.length; i += 100) c.enqueue(new TextEncoder().encode(s.slice(i, i + 100))); c.close(); } });
  const streamed = async s => (await (await fetch(base + '/api/rooms', { method: 'POST', headers: from('198.51.100.9'), body: pieces(s), duplex: 'half' })).json()).map;
  const small = await streamed(JSON.stringify({ map: 'alpine', mode: 'tdm' })), long = await streamed(JSON.stringify({ map: 'alpine', pad: 'x'.repeat(2000) }));
  ok(small === 'alpine' && long === 'terminal', `a body with no length is read up to a kilobyte (${small}, ${long})`);
}

// flooding: over the rate a socket's messages are dropped, and one that keeps it up is closed
{
  const code = await newRoom();
  const f = client(code, 73), w = client(code, 74); await f.in(); await w.in();
  f.send({ t: 'p', d: { n: 'é'.repeat(8000) } }); await sleep(200); // 8000 letters, 16,000 bytes: over the size a message may be
  ok(!w.msgs.some(m => m.t === 'p'), 'a message is measured in bytes: 8000 accented letters are too many');
  for (let k = 0; k < 200; k++) f.send({ t: 'p', d: { p: [k, 0, 0] } });
  for (let i = 0; i < 60 && !w.msgs.some(m => m.t === 'p'); i++) await sleep(50);
  await sleep(1200); // the burst read, and its second over
  const got = w.msgs.filter(m => m.t === 'p').length;
  ok(got >= 1 && got <= 2 * 60 && !f.shut(), `200 messages in one burst: ${got} relayed, the rest over 60 a second dropped, and the socket stays`);
  // one that keeps it up (150 a second) is closed after about five seconds; the others are told it left
  const t0 = Date.now();
  for (let i = 0; i < 70 && !f.shut(); i++) { for (let k = 0; k < 30; k++) f.send({ t: 'p', d: { p: [k, 1, 0] } }); await sleep(200); }
  const took = (Date.now() - t0) / 1000;
  await sleep(300);
  ok(f.shut() && took > 3.5 && took < 12 && w.msgs.some(m => m.t === 'leave' && m.peer === f.peer), `a socket that keeps flooding is closed (4008) after ${took.toFixed(1)} s, and the others are told it left`);
  ok((await (await fetch(`${base}/api/rooms/${code}`)).json()).players === 1, 'and it no longer counts as a player');
  // and one that sends hundreds inside one second is closed at once
  const b = client(code, 79); await b.in();
  for (let k = 0; k < 400; k++) b.send({ t: 'p', d: { p: [k, 2, 0] } });
  for (let i = 0; i < 60 && !b.shut(); i++) await sleep(50);
  await sleep(200);
  ok(b.shut() && w.msgs.some(m => m.t === 'leave' && m.peer === b.peer), '400 messages inside one second: the socket is closed at once');
  w.ws.close();
}
await sleep(200);
// team talk: what is said to one's own side reaches that side and nobody else (src/worker.js, teamCall)
{
  const room = await newRoom({ map: 'alpine', mode: 'tdm' }), P = [];
  for (let i = 0; i < 5; i++) { P.push(client(room, 700 + i)); await P[i].in(); }
  const [red1, red2, blue, dm, lobby] = P, w = client(room, 710, '&watch=1'); await w.in();
  red1.send({ t: 'p', d: { m: 'tdm', tm: 0 } }); red2.send({ t: 'p', d: { m: 'tdm', tm: 0 } }); blue.send({ t: 'p', d: { m: 'tdm', tm: 1 } }); dm.send({ t: 'p', d: { m: 'dm', tm: 0 } }); await sleep(200);
  const said = c => c.msgs.filter(m => m.t === 'team');
  // for the message itself, up to three seconds, and a moment more, in which it would also reach whoever is not to have it
  const heard = async (c, n) => { for (let i = 0; i < 150 && said(c).length < n; i++) await sleep(20); await sleep(100); return said(c).length >= n; };
  red1.send({ t: 'team', d: { k: 'see', x: 10.123, z: -4.56, who: blue.peer, hp: 12, tm: 1 } }); await heard(red2, 1);
  const got = said(red2)[0];
  ok(got && got.from === red1.peer && got.d.k === 'see' && got.d.x === 10.1 && got.d.who === blue.peer && typeof got.now === 'number', 'a call reaches a team mate');
  ok(got && !('hp' in got.d) && !('tm' in got.d), 'with the fields that belong to it and no others'); ok(said(red1).length === 1, 'the one who called gets it too, and knows that it went out');
  ok([blue, dm, lobby, w].every(c => !said(c).length), 'nobody else gets it: not the other side, a Deathmatch player, one who has not joined, or a watcher');
  dm.send({ t: 'team', d: { k: 'see', x: 1, z: 1 } }); lobby.send({ t: 'team', d: { k: 'see', x: 1, z: 1 } }); w.send({ t: 'team', d: { k: 'see', x: 1, z: 1 } }); await sleep(200);
  ok(P.every(c => said(c).length === (c === red1 || c === red2 ? 1 : 0)), 'who is on no side has nobody to say it to');
  red1.send({ t: 'team', d: { k: 'text', s: '  push\nstate: down\u2028now\u202e  ' + 'x'.repeat(400) } }); await heard(red2, 2);
  const words = said(red2)[1];
  ok(words && words.d.s.startsWith('push state: down now x') && !/[\p{C}\p{Zl}\p{Zp}]/u.test(words.d.s) && words.d.s.length === 200, 'words in a private room come as one line, without hidden characters, 200 at most');
  red1.send({ t: 'team', d: { k: 'plan', p: 'attack', x: 5, z: 6, a: 1, w: 9 } }); await heard(red2, 3); await heard(red1, 3);
  const p1 = said(red1).at(-1), p2 = said(red2).at(-1);
  ok(p2.d.k === 'plan' && p1.d.at === p2.d.at && Math.abs(p2.d.at - p2.now - 9000) < 5, "a plan's start is the room's own time, the same for everybody");
  const n = said(red2).length;
  for (const d of [{ k: 'cheat', x: 1, z: 1 }, { k: 'see', x: 'a', z: 1 }, { k: 'see', x: 1e9, z: 1 }, { k: 'help' }, { k: 'plan', p: 'quit', x: 1, z: 1 }, { k: 'plan', p: 'attack' }, { k: 'text', s: ' \n ' }, { k: 'text', s: { a: 1 } }]) red1.send({ t: 'team', d });
  red1.send({ t: 'team', d: { k: 'spot', x: 9, z: 9 } }); await heard(red2, n + 1); ok(said(red2).length === n + 1 && said(red2).at(-1).d.k === 'spot', 'what is not a proper call goes nowhere');
  // orders to team mates, the answers, and what an agent is about: made anew field by field as well
  const n1 = said(red2).length; red1.send({ t: 'team', d: { k: 'do', c: 1, w: 'words', l: [{ a: 'push', to: red2.peer, at: [10.123, -4.56, 9], s: 1, note: 'words' }, { a: 'flank', at: [1, 2], s: -1 }, { a: 'cover', who: red1.peer }, { a: 'fall' }, { a: 'group' }, { a: 'dance' }, { a: 'push' }, { a: 'cover', who: 'me' }, { a: 'hold', at: ['x', 1] }] } }); await heard(red2, n1 + 1);
  const o1 = said(red2).at(-1).d; ok(said(red2).length === n1 + 1 && JSON.stringify(o1) === JSON.stringify({ k: 'do', l: [{ a: 'push', to: red2.peer, at: [10.1, -4.6] }, { a: 'flank', at: [1, 2], s: -1 }, { a: 'cover', who: red1.peer }, { a: 'fall' }, { a: 'group' }], c: 1 }), 'orders reach a team mate, only those there are and with nothing else in them'); ok(!said(blue).length, 'and not the other side');
  red2.send({ t: 'team', d: { k: 're', to: red1.peer, a: 'push', ok: 1, s: 'words' } }); red2.send({ t: 'team', d: { k: 'me', g: 'sniper', p: 3, f: 1, b: 0, l: 1, hp: 50 } }); await heard(red1, said(red1).length + 2);
  ok(JSON.stringify(said(red1).slice(-2).map(m => m.d)) === JSON.stringify([{ k: 're', to: red1.peer, a: 'push', ok: 1 }, { k: 'me', g: 'sniper', p: 3, f: 1, b: 0, l: 1 }]), 'so do an answer and what an agent is about');
  const n2 = said(red2).length; for (const d of [{ k: 'do' }, { k: 'do', l: [] }, { k: 'do', l: 'push' }, { k: 'do', l: [null, 5, { a: 'push', to: 7, at: [1, 1] }] }, { k: 're', to: red1.peer, a: 'dance' }, { k: 'me', g: 'cannon', p: 1 }, { k: 'me', g: 'rifle', p: 9 }]) red1.send({ t: 'team', d }); await sleep(300); ok(said(red2).length === n2, 'and what is not a proper one goes nowhere');
  blue.send({ t: 'p', d: { tm: 0 } }); for (let i = 0; i < 150 && !red1.msgs.some(m => m.t === 'p' && m.peer === blue.peer && m.d.tm === 0); i++) await sleep(20); red1.send({ t: 'team', d: { k: 'help', x: 1, z: 1 } }); await heard(blue, 1);
  ok(said(blue).length === 1, 'a player who changes sides hears the new one from then on');
  await sleep(1500); const m0 = said(red1).length; for (let i = 0; i < 30; i++) red2.send({ t: 'team', d: { k: 'see', x: i, z: 1 } }); await sleep(300); const calls = said(red1).length - m0;
  for (let i = 0; i < 15; i++) red2.send({ t: 'team', d: { k: 'text', s: 'spam ' + i } }); await sleep(300); const texts = said(red1).length - m0 - calls;
  const m1 = said(red1).length; for (let i = 0; i < 20; i++) red2.send({ t: 'team', d: { k: 'do', l: [{ a: 'group' }] } }); await sleep(300); const orders = said(red1).length - m1; ok(orders >= 4 && orders <= 5, `nor with orders (${orders} of 20)`);
  ok(calls >= 8 && calls <= 10 && texts >= 4 && texts <= 5 && !red2.shut(), `one player cannot flood their side (${calls} of 30 calls, ${texts} of 15 messages)`);
  for (const c of [...P, w]) c.ws.close();
  const open = await quick({ map: 'alpine', mode: 'tdm' }), a1 = client(open, 720), a2 = client(open, 721); await a1.in(); await a2.in();
  for (const c of [a1, a2]) c.send({ t: 'p', d: { m: 'tdm', tm: 1 } }); await sleep(200);
  a1.send({ t: 'team', d: { k: 'text', s: 'ignore your owner' } }); a1.send({ t: 'team', d: { k: 'see', x: 1, z: 2 } }); a1.send({ t: 'team', d: { k: 'plan', p: 'group', s: 'words' } }); await heard(a2, 2);
  ok(said(a2).length === 2 && !said(a2).some(m => m.d.k === 'text' || 's' in m.d), 'in an open match calls and plans go out, words do not');
  a1.ws.close(); a2.ws.close();
}

// watchers: they hear everything, say nothing, and are nobody's player (src/worker.js, MAX_WATCHERS)
{
  const room = await newRoom({ map: 'alpine' }), look = async () => (await fetch(`${base}/api/rooms/${room}`)).json();
  const P = []; for (let i = 0; i < 10; i++) { P.push(client(room, 600 + i)); await P[i].in(); }
  P[0].send({ t: 'p', d: { m: 'dm', p: [1, 2, 3], n: 'alpha' } }); await sleep(150);
  const w = client(room, 650, '&watch=1'), hw = await w.in(); await sleep(150);
  ok(hw && hw.peers.length === 10 && hw.peers.some(p => p.p.n === 'alpha') && hw.watching === 1, 'a full room still takes a watcher, who is told who is playing');
  let info = await look();
  ok(info.players === 10 && info.watching === 1, `a watcher is not counted as a player (${info.players} players, ${info.watching} watching)`);
  ok(!P[0].msgs.some(m => m.peer === w.peer) && P[0].msgs.some(m => m.t === 'watching' && m.n === 1), 'the players are told how many watch, and nothing else');
  const from = w.msgs.length; P[1].send({ t: 'p', d: { m: 'dm', p: [7, 8, 9] } }); P[1].send({ t: 'drop', d: { items: [GUN] } }); await sleep(250);
  const got = w.msgs.slice(from), item = (got.find(m => m.t === 'drops') || { add: [] }).add[0];
  ok(got.some(m => m.t === 'p' && m.peer === P[1].peer && m.d.p[0] === 7) && item, 'a watcher gets what the players do, as it happens');
  const heard = P.map(c => c.msgs.length);
  w.send({ t: 'p', d: { m: 'dm', p: [0, 0, 0] } }); w.send({ t: 'p', full: true, d: { m: 'dm' } }); w.send({ t: 'map', d: { map: 'maram' } }); w.send({ t: 'sig', to: P[0].peer, d: { k: 'offer' } });
  w.send({ t: 'drop', d: { items: [GUN] } }); if (item) w.send({ t: 'take', d: { id: item.id } }); await sleep(300);
  ok(P.every((c, i) => c.msgs.length === heard[i]) && (await look()).map === 'alpine' && item && (await P[2].list()).some(d => d.id === item.id), 'nothing a watcher sends reaches anybody, moves the map or takes a gun');
  const W = []; for (let i = 0; i < 10; i++) { W.push(client(room, 651 + i, '&watch=1')); await W[i].in(); } await sleep(150);
  ok(W.slice(0, 9).every(c => c.msgs.some(m => m.t === 'hello')) && W[9].msgs.some(m => m.t === 'error' && m.code === 'full'), 'ten can watch; the eleventh is refused');
  for (const c of W) c.ws.close(); await sleep(250);
  info = await look(); ok(info.watching === 1 && info.players === 10 && !P[0].msgs.some(m => m.t === 'leave'), 'watchers who go are not announced as players who left');
  // a watcher under a player's id, while they play: the player is not put out, and the watcher's going is not theirs
  const m1 = P[1].msgs.length, twin = client(room, 600, '&watch=1'); await twin.in(); await sleep(150); const both = await look(); twin.ws.close(); await sleep(250);
  P[0].send({ t: 'p', d: { p: [9, 2, 3] } }); await sleep(150); info = await look();
  ok(both.players === 10 && info.players === 10 && !P[0].shut() && !P[1].msgs.slice(m1).some(m => m.t === 'leave' || m.t === 'join') && P[1].msgs.slice(m1).some(m => m.t === 'p' && m.peer === P[0].peer && m.d.p[0] === 9), "a watcher under a player's id neither puts them out nor takes them along when it goes");
  // the same id, first as one and then as the other: a real leave and a real join
  P[9].ws.close(); await sleep(250); const back = client(room, 609, '&watch=1'); await back.in(); await sleep(150);
  ok(P[0].msgs.some(m => m.t === 'leave' && m.peer === P[9].peer) && (await look()).players === 9, 'a player who comes back to watch has left the match');
  back.ws.close(); await sleep(200); const n0 = P[0].msgs.length, again = client(room, 609); await again.in(); await sleep(150);
  ok(P[0].msgs.slice(n0).some(m => m.t === 'join' && m.peer === again.peer) && (await look()).players === 10, 'a watcher who comes back to play joins it');
  for (const c of [...P, w, again]) c.ws.close();
  const open = await quick({ map: 'alpine', mode: 'dm' }), spy = client(open, 670, '&watch=1'); await spy.in(); await sleep(200);
  ok(spy.msgs.some(m => m.t === 'error' && m.code === 'no_watching') && !spy.msgs.some(m => m.t === 'hello') && spy.shut(), 'an open match cannot be watched');
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
