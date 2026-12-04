// Fair-play hooks: the edits to the generated game (web/index.html) that stop a page taking another page's word for
// everything. There is no game server: every page says what its own player did (the room only passes it on), and the
// others believed all of it. A page could say it hit anyone, from anywhere, without firing; say that someone else had
// killed its player; hand its team a score from players nobody had seen; or hide its tab and be gone from the fight
// that instant. These hooks make each page check what it is told against what it has itself seen. They use only what
// pages have always sent (the shot number `sh`, the position `p`, the hits `h`, the grenades `g`, the deaths `dl`, the
// kept scores `bk`), so a page from before them plays on unchanged against one with them.
//
// 1. A hit on this player is taken only when it could have been made:
//      a gun      the sender's shot number moved in the last few seconds (a hit goes out in the same message as its
//                 shot), and they stand within the gun's reach of this player
//      the knife  they stand within a few metres
//      a grenade  a grenade of theirs was seen in the last half minute (a slow game flies it slowly), and they are not across the map
//    The margins are wide on purpose (see FAIR in the game): both players move while a message is on its way, and a
//    real hit from a slow connection must never be turned away. They stop a hit from nowhere, not a good aim.
// 2. A kill is counted only when this page had a hand in it: it sent a hit on that player in the last thirty seconds,
//    or (a barrel, a grenade setting one off) it fired or threw in that time.
// 3. A score kept for a player who left (`bk`) is taken only for a player this page has seen in the room, or from what a
//    player shows when first met (someone who joins late hears of those who left before; nothing new may turn up later).
// 4. Away. A hidden tab was taken out of the fight at once: not drawn, not hit. Now its player stays in it, standing
//    where they were, for three seconds first. A hidden tab draws no frames, so a slow timer does the frame's part
//    meanwhile: it hears the room (hits land, the death is told), flies this player's own grenades and sends.
//
// Like the other hooks, each finds its place by exact text and fails loudly unless it matches exactly once. They run
// after the bag hooks (their anchors are the game as the map, gun, perf, score and bag hooks leave it) and before the
// host hooks.
//
//   import { applyFairHooks } from './fair-hooks.mjs'   (scripts/import.mjs runs it on every import)
//   node scripts/fair-hooks.mjs in.html out.html       (apply to a game file that has the hooks before it, not these)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function applyFairHooks(html) {
  function swap(find, to, what) {
    const n = html.split(find).length - 1;
    if (n !== 1) throw new Error(`fair hooks: expected exactly one match for ${what}, found ${n}`);
    html = html.replace(find, () => to);
  }

  /* ---------------------------------------------------------------- the checks */

  swap(`    function ingest(R, p, pr) {\n`, `    /* ---- fair play (scripts/fair-hooks.mjs): what this page believes of what other pages tell it.
       shotMs     a gun's hit needs a shot from its sender this recently (they travel in one message; the room may hold one back)
       fragMs     a grenade's hit needs a grenade from its sender this recently. The fuse is 3.6 s of the thrower's game,
                  and a game that draws few frames runs slow (each frame counts at most 1/20 s): at 8 frames a second
                  the grenade goes off 9 s after it was thrown, and at 5 a second 14 s
       knife      how far away a knife can be said to have cut, in metres (its reach is 1.7; both players are moving)
       rangeK, rangePlus   a gun reaches its own range times rangeK, plus rangePlus metres
       fragFar    how far the thrower of a grenade can stand (a throw carries about 55 m, and they run on)
       killMs     a kill counts if this page hit that player, or fired or threw (for a barrel), this recently
       bankMs     how long after first meeting a player their list of those who left is taken whole */
    const FAIR = { shotMs: 2500, fragMs: 30000, knife: 8, rangeK: 1.25, rangePlus: 15, fragFar: 110, killMs: 30000, bankMs: 15000 };
    // shot, frag: when a shot and a grenade were last seen from each player; hit: when this page last hit each player;
    // acted: when this player last fired or threw; known: everyone seen in the room since joining
    const fair = { shot: new Map(), frag: new Map(), hit: new Map(), known: new Set(), acted: -1e9, refused: 0, why: '' };
    window.__SALTLINE_FAIR = { get refused() { return fair.refused; }, get why() { return fair.why; } }; // for the console and the checks: how many claims were turned away, and the last reason
    function fairNo(R, why) { fair.refused++; fair.why = why; if (fair.refused <= 5) console.warn('[fair] not taken from ' + (R.name || R.peer) + ': ' + why); return false; }
    const fairAgo = (map, peer) => performance.now() - (map.has(peer) ? map.get(peer) : -1e9);
    // how far the gun behind a hit reaches: its own range for the guns this page knows, the longest of all for one it does not (a newer page's gun)
    function fairReach(kind) {
      let own = 0, far = 0;
      try { const rigs = G.weapon.rigs; for (const id in rigs) far = Math.max(far, +rigs[id].def.range || 0); if (kind === 0 || kind === 3 || kind === 4) own = +rigs[window.__SALTLINE_GUNS.kindName(kind)].def.range || 0; } catch { own = 0; }
      return (own || far || 400) * FAIR.rangeK + FAIR.rangePlus;
    }
    // a hit another page says it made on this player: could it have?
    function fairHit(R, pr, h) {
      const kind = h[4] | 0, d = Math.hypot(R.tx - P.pos.x, R.ty - P.pos.y, R.tz - P.pos.z);
      if (kind === 1) return d <= FAIR.knife || fairNo(R, 'a knife from ' + Math.round(d) + ' m away');
      if (kind === 2) { // its grenade may be further on in this same message: the hits are read before the grenades
        if (!(maxSeq(pr.g) > R.gSeq || fairAgo(fair.frag, R.peer) < FAIR.fragMs)) return fairNo(R, 'a grenade hit, and no grenade thrown');
        return d <= FAIR.fragFar || fairNo(R, 'a grenade from ' + Math.round(d) + ' m away');
      }
      if (!(fairAgo(fair.shot, R.peer) < FAIR.shotMs)) return fairNo(R, 'a hit, and no shot fired');
      return d <= fairReach(kind) || fairNo(R, 'a shot from ' + Math.round(d) + ' m away, past the reach of the gun');
    }
    // a kill another page credits to this player: only one this page had a hand in
    function fairKill(R, cause) {
      if (fairAgo(fair.hit, R.peer) < FAIR.killMs) return true;
      if ((cause === 'barrel' || cause === 'frag') && performance.now() - fair.acted < FAIR.killMs) return true; // a barrel this player set off (or their grenade did): no hit of theirs went out
      return fairNo(R, 'a kill credited to this player, who never hit them');
    }
    // a score kept for a player who left, as R tells it: only for someone this page has seen, or while R is new here
    const fairBank = (R, key) => fair.known.has(String(key).split('#')[0]) || performance.now() - (R.metAt || 0) < FAIR.bankMs;

    function ingest(R, p, pr) {\n`, 'the fair-play checks');

  /* ---------------------------------------------------------------- what is noted as it goes by */

  swap(`      const first = !R.pr; R.pr = pr;\n`, `      const first = !R.pr; R.pr = pr;\n      if (first) R.metAt = performance.now();\n`, 'when a player was first met');
  swap(`        if (p.sameTab) { net.myPeer = p.peer; continue; }\n        if (p.kind !== 'viewer') continue;\n        const pr = p.presence;`,
    `        fair.known.add(p.peer);\n        if (p.sameTab) { net.myPeer = p.peer; continue; }\n        if (p.kind !== 'viewer') continue;\n        const pr = p.presence;`, 'everyone seen in the room');
  swap(`{ R.shSeq = +pr.sh[0] || 0; remoteShot(R, pr.sh); }`, `{ R.shSeq = +pr.sh[0] || 0; fair.shot.set(R.peer, performance.now()); remoteShot(R, pr.sh); }`, 'a shot seen from a player');
  // a player met for the first time may have a grenade in the air already (their first message is only read for where
  // their lists stand): it can still go off on this player, so it counts as just thrown
  swap(`R.gSeq = maxSeq(pr.g); R.vSeq = maxSeq(pr.v);`, `R.gSeq = maxSeq(pr.g); R.vSeq = maxSeq(pr.v); if (R.gSeq) fair.frag.set(R.peer, performance.now());`, 'a grenade already thrown when first met');
  swap(`{ R.gSeq = +g[0]; remoteFrag(R, g); }`, `{ R.gSeq = +g[0]; fair.frag.set(R.peer, performance.now()); remoteFrag(R, g); }`, 'a grenade seen from a player');
  swap(`      mp.hits.push([(mp.hSeq = nextSeq(mp.hSeq)), R.peer,`, `      fair.hit.set(R.peer, performance.now());\n      mp.hits.push([(mp.hSeq = nextSeq(mp.hSeq)), R.peer,`, 'a hit this page made');
  swap(`        mp.shot = [(mp.shSeq = nextSeq(mp.shSeq)),`, `        fair.acted = performance.now();\n        mp.shot = [(mp.shSeq = nextSeq(mp.shSeq)),`, 'a shot this page fired');
  swap(`      if (mp.live) { frag.sent.push([(frag.seq = nextSeq(frag.seq)),`, `      if (mp.live) { fair.acted = performance.now(); frag.sent.push([(frag.seq = nextSeq(frag.seq)),`, 'a grenade this page threw');
  swap(`      mp.seen.clear(); mp.bank = {}; mp.hits = [];`, `      fair.shot.clear(); fair.frag.clear(); fair.hit.clear(); fair.known.clear(); fair.acted = -1e9; mp.away = false;\n      mp.seen.clear(); mp.bank = {}; mp.hits = [];`, 'joining starts the notes afresh');

  /* ---------------------------------------------------------------- where the checks are asked */

  swap(`if (h[1] === net.myPeer) takeHit(R, h[2], h[3], h[4]); }`, `if (h[1] === net.myPeer && fairHit(R, pr, h)) takeHit(R, h[2], h[3], h[4]); }`, 'a hit on this player');
  swap(`      const c = CAUSES[cause] ? cause : killer ? 'rifle' : 'down', mine = !!killer && killer === net.myPeer;`,
    `      const c = CAUSES[cause] ? cause : killer ? 'rifle' : 'down', mine = !!killer && killer === net.myPeer && fairKill(R, c);`, 'a kill credited to this player');
  swap(`if (Array.isArray(b) && b[6] === mp.round && typeof b[0] === 'string' && (b[1] === 0 || b[1] === 1)) bankPut(`, `if (Array.isArray(b) && b[6] === mp.round && typeof b[0] === 'string' && (b[1] === 0 || b[1] === 1) && fairBank(R, b[0])) bankPut(`, 'a kept score from another page');

  /* ---------------------------------------------------------------- away */

  swap(`    document.addEventListener('visibilitychange', () => { if (!mp.live) return; mp.away = document.hidden; send(); });\n`,
    `    /* Away (st bit 16): a player whose tab is hidden is taken out of the fight, not drawn and not hit. It used to happen
       the instant the tab was hidden, so switching tabs was a way out of any fight: gone, and safe, at once. Now they
       stay in it for AWAY_MS first, standing where they were. A hidden tab draws no frames, and the frame is what
       hears the room, so a timer does the frame's part while the tab is hidden (browsers let a hidden tab's timer
       run about once a second): hits land and the death is told, kills made meanwhile are counted, this player's own
       grenades fly on and go off where and when they should, and the state goes out. */
    const AWAY_MS = 3000;
    let awayTimer = 0, hiddenAt = 0, beatAt = 0;
    function hiddenBeat() {
      awayTimer = 0;
      if (!mp.live || !document.hidden) return;
      const now = performance.now();
      if (now - (mp.frameAt || 0) > 400) { // no frame is doing it
        const dt = Math.min(2, (now - beatAt) / 1000); beatAt = now;
        // once away nobody can hit this player, so the others are left alone: in drag or touch play the game is not
        // paused by a hidden tab, and their shots and steps would sound from it every second
        if (!mp.away) try { syncRemotes(Math.min(.25, dt)); } catch (e) { if (!hiddenBeat.err) { hiddenBeat.err = 1; console.error('[mp] hidden: ' + (e && e.stack || e)); } }
        try { for (let t = dt; t > 1e-4; t -= .25) stepFrags(Math.min(.25, t)); } catch { /* fine */ }
      } else beatAt = Math.max(beatAt, mp.frameAt || 0); // frames are still drawn (a browser that hides a tab without stopping it): they do it
      if (!mp.away && now - hiddenAt >= AWAY_MS) mp.away = true;
      send();
      awayTimer = setTimeout(hiddenBeat, mp.away ? 1000 : 250);
    }
    document.addEventListener('visibilitychange', () => {
      clearTimeout(awayTimer); awayTimer = 0;
      if (!document.hidden) { const was = mp.away; mp.away = false; if (mp.live && was) send(); return; }
      if (!mp.live) return;
      hiddenAt = beatAt = performance.now(); awayTimer = setTimeout(hiddenBeat, 250);
    });\n`, 'away only after three seconds hidden');
  swap(`      if (!mp.live) return;\n      const now = performance.now();\n      if (game.state === 'title' || game.state === 'dead' || game.state === 'complete') { leave(); return; }\n`,
    `      if (!mp.live) return;\n      const now = performance.now(); mp.frameAt = now;\n      if (game.state === 'title' || game.state === 'dead' || game.state === 'complete') { leave(); return; }\n`, 'the frame says it is running');

  return html;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [src, out] = process.argv.slice(2);
  if (!src || !out) { console.error('usage: node scripts/fair-hooks.mjs in.html out.html'); process.exit(1); }
  writeFileSync(out, applyFairHooks(readFileSync(src, 'utf8')));
  console.log('fair hooks applied -> ' + out);
}
