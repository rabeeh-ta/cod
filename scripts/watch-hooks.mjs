// Watch hooks: the edits to the generated game (web/index.html) that let a page show a match without being in it. The
// camera, the keys and what is on the screen are web/watch.js; the watcher's seat in the room is src/worker.js.
// Like the other hooks, each finds its place by exact text and fails loudly unless it matches exactly once. They run
// after every other hook (scripts/import.mjs), so their anchors are the game as those hooks leave it.
//
// A watcher is not a player with things switched off. mp.live stays false, and mp.live is what the game asks before
// anything a player does (being hit, dying, scoring, throwing, the bag, the mic, sending where they are). mp.watch is a
// state of its own, and only what shows the match asks for either of the two, with matchOn():
//   the other players, their shots, grenades, barrels and deaths; name tags (everyone's, with health, at any distance);
//   the kill feed and streaks; the scoreboard (no row for this page); the round clock; the minimap (everyone on it)
// The game runs as in a match (state 'playing'), so its pause screen, settings, mouse capture and touch controls work,
// but its player is disabled and invulnerable, and web/watch.js takes over the player's and the gun's updates.
//
//   window.__SALTLINE_MATCH.watch(mode)   start watching (true once in); it follows the players if they change mode
//   .watching  this page is watching      .on  a match is on this page's screen, played or watched
//
//   import { applyWatchHooks } from './watch-hooks.mjs'   (scripts/import.mjs runs it on every import)
//   node scripts/watch-hooks.mjs in.html out.html         (apply to a game file that has the other hooks but not these)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function applyWatchHooks(html) {
  function swap(find, put, what) {
    const n = html.split(find).length - 1;
    if (n !== 1) throw new Error(`watch hooks: expected exactly one match for ${what}, found ${n}`);
    html = html.replace(find, () => put);
  }
  const before = (find, add, what) => swap(find, add + find, what);

  // 1. going in, and from one mode's match to the other's (a private room can play both at once)
  before(`    function toTitle() {\n`, `    /* ---- watching (scripts/watch-hooks.mjs, web/watch.js) */
    function matchOn() { return !!(mp.live || mp.watch); }
    function playersIn(mode) { let n = 0; try { for (const p of net.ch.peers()) { const pr = p.presence; if (!p.sameTab && pr && pr.m === mode && Array.isArray(pr.p)) n++; } } catch { /* no room */ } return n; }
    function watchMode(mode) {
      for (const R of [...remotes.values()]) dropRemote(R, false);
      mp.mode = mode; mp.team = -1; mp.seen.clear(); mp.bank = {}; mp.last = {}; mp.final = null; mp.breakOf = -1; mp.warned = 0; mp.quietT = 0; mp.joinedAt = performance.now(); mp.aloneSaid = false;
      fair.shot.clear(); fair.frag.clear(); fair.hit.clear(); fair.known.clear(); hudText();
    }
    function watch(mode) {
      if (!net.room || net.state !== 'on' || matchOn() || mp.joining || game.state !== 'title') return false;
      try { G.audio && G.audio.resume && G.audio.resume(); } catch { /* fine */ }
      try { G.input.requestLock(); } catch { /* fine */ }
      mp.watch = true; mp.alive = true; mp.protectUntil = 0; mp.round = roundNow(); mp.offT = 0; mp.board = false; mp.boardPin = false; mp.lit.clear(); net.ch = net.room;
      const other = mode === 'dm' ? 'tdm' : 'dm'; watchMode(playersIn(other) > playersIn(mode) ? other : mode); // the busier of the two
      root.classList.add('mp-live', 'mp-watch'); mpui.classList.add('live', 'watch'); hud.root.classList.add('mp-on', 'mp-watch'); killBox.textContent = ''; killRows.length = 0;
      for (const b of backBtns) b.textContent = 'Back to the room';
      pauseNote.textContent = 'You are watching. The match goes on while this is open.';
      game.start({ mode: 'holdout', skipIntro: true });
      try { G.weapon.setVisible(false); } catch { /* fine */ }
      hudText(); streakHook('join');
      return true;
    }
    function watchTick(dt) { // every frame: nobody of this page's in the match, and the mode the players are in
      P.enabled = false; P.invulnerable = true; P.health = P.maxHealth;
      const other = mp.mode === 'dm' ? 'tdm' : 'dm';
      mp.quietT = !remotes.size && playersIn(other) ? mp.quietT + dt : 0;
      if (mp.quietT > 1.5) watchMode(other);
    }
`, 'entering a match');
  swap(`if (!net.room || net.state !== 'on' || mp.live || mp.joining || game.state !== 'title') return;`, `if (!net.room || net.state !== 'on' || matchOn() || mp.joining || game.state !== 'title') return;`, 'joining while a match is on');
  swap(`    function leave() {\n      if (mp.live) {`, `    function leave() {\n      if (mp.watch) { mp.watch = false; streakHook('leave'); for (const R of [...remotes.values()]) dropRemote(R, false); net.ch = null; }\n      if (mp.live) {`, 'leaving a match');

  // 2. the frame: the same as a player's, but nothing is sent, nobody is respawned and the round's end does not take the controls
  swap(`    function tick(dt) {\n      if (!mp.live) return;`, `    function tick(dt) {\n      if (!matchOn()) return;`, `the match's frame`);
  swap(`      const rnd = roundNow();\n      if (rnd !== mp.round) roundOver(rnd);`, `      if (mp.watch) watchTick(dt);\n      const rnd = roundNow();\n      if (rnd !== mp.round) roundOver(rnd);`, 'the round clock');
  swap(`mp.breakOf = rnd; try { G.input.setGameplay(false); }`, `mp.breakOf = rnd; if (!mp.watch) try { G.input.setGameplay(false); }`, 'the start of the break');
  swap(`P.invulnerable = true; P.enabled = false; try { G.input.setGameplay(false); } catch { /* fine */ } // every frame`, `P.invulnerable = true; P.enabled = false; if (!mp.watch) try { G.input.setGameplay(false); } catch { /* fine */ } // every frame`, 'the break');
  swap(`      refillFrags();\n      respawn(false); // a new round`, `      if (!mp.watch) refillFrags();\n      if (!mp.watch) respawn(false); // a new round`, 'a new round');
  swap(`    function send() {\n      const ch = net.ch; if (!ch) return;`, `    function send() {\n      const ch = net.ch; if (!ch || mp.watch) return;`, `sending this player's state`);
  swap(`hud.message('Nobody else is in this match yet. They appear here when they join', 6)`, `hud.message(mp.watch ? 'Nobody is playing yet. They appear here when they join' : 'Nobody else is in this match yet. They appear here when they join', 6)`, 'an empty match');
  swap(`      if (left && mp.live) {`, `      if (left && matchOn()) {`, 'a player who leaves');
  swap(`if (game.state !== 'title' && (game.state !== 'paused' || mp.live)) stepFrags(dt);`, `if (game.state !== 'title' && (game.state !== 'paused' || matchOn())) stepFrags(dt);`, 'grenades while paused');

  swap(`    function lobbyPresence() {\n      if (!net.room) return;`, `    function lobbyPresence() {\n      if (!net.room || mp.watch) return;`, `the lobby's line about this player`);
  swap(`net.room = null; lobbySig = ''; if (mp.live) leave(); else renderLobby(); };`, `net.room = null; lobbySig = ''; if (matchOn()) leave(); else renderLobby(); };`, 'a room that is gone');
  swap(`      if (!mp.live) return _damage.call(P, amount, from);`, `      if (mp.watch) return;\n      if (!mp.live) return _damage.call(P, amount, from);`, 'damage');

  // 3. what is on the screen
  swap(`_setObjective(mp.live ? mp.obj : t)`, `_setObjective(matchOn() ? mp.obj : t)`, 'the objective line');
  swap(`_setTally(mp.live ? mp.tally : t)`, `_setTally(matchOn() ? mp.tally : t)`, 'the tally line');
  swap(`    function hudText() {\n      if (!mp.live) return;`, `    function hudText() {
      if (mp.watch) {
        const t = mp.mode === 'tdm' ? teamTotals() : null;
        mp.obj = 'Watching · ' + MODES[mp.mode].name; mp.tally = (inBreak() ? 'Next round ' + clock(breakLeft()) : clock(roundLeft())) + (t ? \` · Red \${t[0]} · Blue \${t[1]}\` : '');
        _setObjective(mp.obj); _setTally(mp.tally); return;
      }
      if (!mp.live) return;`, 'the lines over the match');
  swap(`rows = [{ me: true, name: my.name || shortName(net.myId, net.myPeer), k: s.kills, d: s.deaths, tm: mp.team, alive: mp.alive, css: myColor() }];`, `rows = mp.watch ? [] : [{ me: true, name: my.name || shortName(net.myId, net.myPeer), k: s.kills, d: s.deaths, tm: mp.team, alive: mp.alive, css: myColor() }];`, `this player's row on the board`);
  swap(`        moved(net.myPeer, net.myId, rows[0].name, mp.team, tdmPer());`, `        if (!mp.watch) moved(net.myPeer, net.myId, rows[0].name, mp.team, tdmPer());`, `this player's other side`);
  swap(`ev.code !== kb.scores || !mp.live ||`, `ev.code !== kb.scores || !matchOn() ||`, 'the scores key');
  swap(`          if (ally) on = true;`, `          if (ally || mp.watch) on = true;`, 'name tags');
  swap(`if (on && ally && R.hp !== R.hpW)`, `if (on && (ally || mp.watch) && R.hp !== R.hpW)`, 'the health on a name tag');
  swap(`R.tag.classList.toggle('ally', mp.mode === 'tdm' && R.tm === mp.team);`, `R.tag.classList.toggle('ally', !!mp.watch || mp.mode === 'tdm' && R.tm === mp.team);`, 'a name tag with health');
  swap(`const play = game.state === 'playing' && (!mp.live || mp.alive);`, `const play = game.state === 'playing' && (!mp.live || mp.alive) && !mp.watch;`, `the player's own displays`);
  swap(`      if (!play) return;\n      if (G.input.device === 'pad'`, `      if (mp.watch && game.state === 'playing' && (mapT -= dt) <= 0) { mapT = .045; drawMap(); }\n      if (!play) return;\n      if (G.input.device === 'pad'`, `the minimap's turn`);
  swap(`      if (mp.live) {\n        for (const R of remotes.values()) {\n          if (!R.visible || !R.alive) continue;`, `      if (matchOn()) {\n        for (const R of remotes.values()) {\n          if (!R.visible || !R.alive) continue;\n          if (mp.watch) { const p = at(R.pos.x, R.pos.z, true); if (p) diamond(p, 4, R.css || '#e8e4da', 'rgba(11,13,15,.8)'); continue; }`, 'players on the minimap');

  // 4. for the rest of the page
  swap(`      state: () => ({ live: !!mp.live, mode: mp.mode,`, `      state: () => ({ live: matchOn(), mode: mp.mode,`, 'the streaks');
  swap(`window.__SALTLINE_MATCH = { get live() { return !!mp.live; },`, `window.__SALTLINE_MATCH = { get live() { return !!mp.live; }, get watching() { return !!mp.watch; }, get on() { return matchOn(); }, watch,`, `the match, for the page's other scripts`);

  return html;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [src, out] = process.argv.slice(2);
  if (!src || !out) { console.error('usage: node scripts/watch-hooks.mjs in.html out.html'); process.exit(1); }
  writeFileSync(out, applyWatchHooks(readFileSync(src, 'utf8')));
  console.log(`${out} written`);
}
