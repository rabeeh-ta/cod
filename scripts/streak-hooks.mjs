// Streak hooks: the edits to the generated game (web/index.html) for the kill streak banner, which is web/streak.js.
// Like the other hooks, each finds its place by exact text and fails loudly unless it matches exactly once. They run
// after every other hook (scripts/import.mjs), so their anchors are the game as those hooks leave it.
//
// Nothing new goes over the wire: each page counts streaks from the deaths it already gets (every page sees every death,
// with its killer), so the game only has to tell web/streak.js about
//   down   a player went down (killer peer or '' , victim peer), right after the kill line is in the feed
//   join   this page entered a match; leave: it left; round: a new round began
//   gone   a player is no longer in the match; back: a player (again) is
// and lend it what it reads and draws with: each player's team and page load id (ld, from the score hooks), who() (a player's name and colour, the team's in Team deathmatch), the feed's own
// pushRow, nameEl and el, the multiplayer layer (mpui) and the feed box (killBox), which steps down while a banner shows.
//
//   import { applyStreakHooks } from './streak-hooks.mjs'   (scripts/import.mjs runs it on every import)
//   node scripts/streak-hooks.mjs in.html out.html         (apply to a game file that has the other hooks but not these)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function applyStreakHooks(html) {
  function after(find, add, what) {
    const n = html.split(find).length - 1;
    if (n !== 1) throw new Error(`streak hooks: expected exactly one match for ${what}, found ${n}`);
    html = html.replace(find, () => find + add);
  }
  function before(find, add, what) {
    const n = html.split(find).length - 1;
    if (n !== 1) throw new Error(`streak hooks: expected exactly one match for ${what}, found ${n}`);
    html = html.replace(find, () => add + find);
  }

  // 1. what streak.js reads and draws with, and the one door it is told things through
  before(`    // a plain line in the same list: joins, leaves, notes.`, `    /* ---- kill streaks (scripts/streak-hooks.mjs, web/streak.js) */
    window.__SALTLINE_STREAK_GAME = {
      who, pushRow, nameEl, el, feedBox: killBox, ui: () => mpui,
      state: () => ({ live: !!mp.live, mode: mp.mode, team: mp.team, round: mp.round, roundNow: roundNow(), code: (net.room && net.room.code) || '', me: net.myPeer || '' }),
      here: peer => peer === net.myPeer ? !!mp.live : remotes.has(peer),
      teamOf: peer => { if (peer === net.myPeer) return mp.team; const R = remotes.get(peer); return R ? R.tm : undefined; },
      ldOf: peer => { const R = remotes.get(peer); return (R && R.ld) || ''; }, // their page load (sent by every page since the score hooks): a reload changes it, leaving and joining again does not
    };
    function streakHook(what, a, b) { try { if (window.__SALTLINE_STREAK) window.__SALTLINE_STREAK[what](a, b); } catch (e) { console.error('[streak] ' + what + ': ' + e); } }
`, 'the kill feed');

  // 2. deaths: this player's, and everyone else's (the kill line goes in first, so "ended" lands under it)
  after(`      killLine(killer ? who(killer) : null, who(net.myPeer), cause, hs);\n`, `      streakHook('down', killer || '', net.myPeer);\n`, 'this player going down');
  after(`      killLine(killer ? who(killer) : null, who(R.peer), c, hs);\n`, `      streakHook('down', killer || '', R.peer);\n`, 'another player going down');

  // 3. joining, leaving, a new round
  after(`net.ch = net.room; net.named = false; mp.joining = false; mp.dirty = true;`, ` streakHook('join');`, 'joining a match');
  after(`mp.live = false; mp.joining = false;`, ` streakHook('leave');`, 'leaving a match');
  after(`mp.round = next;`, ` streakHook('round');`, 'a new round');

  // 4. players going and coming back (streak.js looks at a newcomer's team once this frame has read their presence)
  after(`function dropRemote(R, left) {\n      avatars.remove(R.av.group); R.tag.remove(); remotes.delete(R.peer);`, ` streakHook('gone', R.peer);`, 'a player who goes');
  after(`R = makeRemote(p.peer); remotes.set(p.peer, R);`, ` streakHook('back', p.peer);`, 'a player who comes');

  return html;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [src, out] = process.argv.slice(2);
  if (!src || !out) { console.error('usage: node scripts/streak-hooks.mjs in.html out.html'); process.exit(1); }
  writeFileSync(out, applyStreakHooks(readFileSync(src, 'utf8')));
  console.log('streak hooks applied -> ' + out);
}
