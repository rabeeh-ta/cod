// Host hooks: the edits to the generated game (web/index.html) that cut it loose from the claude.ai artifact runtime.
// The game was written against window.claude.use('room' | 'user' | 'permissions' | 'db' | 'dictation' | 'tts'), with
// claude.ai's permission dialogs, profile names and colours, speech-to-text radio and read-aloud. None of that exists
// here. These hooks make the game talk to window.__SALTLINE_HOST instead, which web/net.js provides:
//   { uid: string, room: Promise<room>, mic: Promise<mic | null> }
//   mic: { state(), request(), start(channel), stop(), onState(fn), channel, setChannel(c) }   (the browser's microphone,
//        sent as WebRTC voice chat; channel 'team' (V) or 'all' (T), one at a time)
// and drop what has no counterpart: the permissions flow and its notes and button, profile lookups, the diagnostics
// written to the artifact database, text-to-speech, the speech-to-text radio lines, and claude.ai's viewport meta tag.
// Like the other hooks, each edit finds its place by exact text (or a pattern) and fails loudly unless it matches the
// expected number of times. They run last, after every other hook, so their anchors are the game as the others leave it.
//
//   import { applyHostHooks } from './host-hooks.mjs'   (scripts/import.mjs runs it on every import)
//   node scripts/host-hooks.mjs in.html out.html       (apply to a game file that has the other hooks but not these)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function applyHostHooks(html) {
  function swap(find, to, what, times = 1) {
    const n = typeof find === 'string' ? html.split(find).length - 1 : (html.match(new RegExp(find.source, find.flags.replace('g', '') + 'g')) || []).length;
    if (n !== times) throw new Error(`host hooks: expected ${times} match${times === 1 ? '' : 'es'} for ${what}, found ${n}`);
    const put = typeof to === 'function' ? to : () => to;
    html = typeof find === 'string' ? html.split(find).join(to) : html.replace(new RegExp(find.source, find.flags.replace('g', '') + 'g'), put);
  }

  /* ---------------------------------------------------------------- page head */
  swap('<meta name="claude:viewport-fit-sides" content="cover">\n', '', "claude.ai's viewport tag"); // the viewport meta already has viewport-fit=cover

  /* ---------------------------------------------------------------- connection state */
  swap("const net = { sent: 0, err: '', db: null, perm: '', room: null, user: null, perms: null, ch: null, named: false, myPeer: null, myId: null, prof: {}, state: 'connecting', why: '', lobbyPeers: [] };",
    "const net = { sent: 0, err: '', room: null, ch: null, named: false, myPeer: null, myId: null, state: 'connecting', why: '', lobbyPeers: [] };", 'the connection state');

  /* ---------------------------------------------------------------- names and colours: typed or generated, no profiles */
  swap(/    function profileOf\(id\) \{[^\n]*\n    function displayName\([\s\S]*?\n    function cssColor\(id, peer, tm, picked\) \{\n[\s\S]*?\n    \}\n/,
    `    function displayName(id, peer, typed) { return typed || 'Breacher ' + String(peer || '').slice(-3).toUpperCase(); }
    function shortName(id, peer, typed) { return typed || displayName(id, peer).slice(0, 16); }
    // a player's own colour: the one they picked, else one from the palette
    function cssColor(id, peer, tm, picked) {
      if (tm === 0 || tm === 1) return TEAMS[tm].css;
      if (isHex(picked)) return picked.toLowerCase();
      return PALETTE[hash(id || peer) % PALETTE.length];
    }
`, 'the names and colours');
  swap(/    let resolving = false;\n    function resolve\(ids\) \{\n[\s\S]*?\n    \}\n/, '', 'the profile lookup');
  swap('\n      resolve(es.map(e => e.id));', '', 'the profile lookup for the lobby');
  swap('\n        resolve([R.id]);', '', 'the profile lookups for players who arrive', 2);
  swap(", profileOf(e.id) ? profileOf(e.id).name : '?'].join(',')", "].join(',')", "the lobby's profile names");

  /* ---------------------------------------------------------------- lobby: no permissions button, no read-aloud switch */
  swap('\n        <button class="btn small" data-mp="perms" hidden>Open permissions</button>', '', 'the permissions button');
  swap(`\n    const permBtn = lobby.querySelector('[data-mp="perms"]');`, '', 'the permissions button lookup');
  swap("\n      permBtn.hidden = !(net.why === 'denied' && net.perms);", '', 'the permissions button state');
  swap("      else if (a === 'mic') { if (radio.perm === 'denied' && net.perms) net.perms.manage().catch(() => {}); else if (radio.perm !== 'granted') askMic(); }",
    "      else if (a === 'mic') { if (radio.perm !== 'granted' && radio.perm !== 'denied') askMic(); }", 'the lobby mic button');
  swap(/\n      else if \(a === 'hear'\) [^\n]*/, '', 'the read-aloud switch');
  swap(/\n      else if \(a === 'perms' && net\.perms\) [^\n]*/, '', 'the permissions button action');

  /* ---------------------------------------------------------------- connecting: the room from web/net.js, nothing to ask */
  swap(/    async function connect\(\) \{\n      let c = window\.claude;[\s\S]*?\n    const NOTES = \{\n[\s\S]*?\n    \};\n/, `    async function connect() {
      const host = window.__SALTLINE_HOST;
      if (!host) { net.state = 'off'; net.why = 'nohost'; renderLobby(); return; }
      net.myId = host.uid || null;
      try { initRadio(host); } catch { /* no voice chat */ }
      let room = null;
      try { room = await host.room; } catch { room = null; }
      if (!room) { net.state = 'off'; net.why = 'nohost'; lobbySig = ''; renderLobby(); return; }
      net.room = room;
      const dead = () => { net.state = 'off'; net.why = 'lost'; net.room = null; lobbySig = ''; if (mp.live) leave(); else renderLobby(); };
      room.onPeers(ch => {
        net.lobbyPeers = ch.peers;
        const me = ch.peers.find(p => p.sameTab);
        if (me) { net.myPeer = me.peer; if (net.state !== 'on') { net.state = 'on'; net.why = ''; lobbySig = ''; } }
        renderLobby();
      }, dead);
      lobbyPresence();
      setTimeout(stuck, 6000);
    }
    // still not in the room after a few seconds: say so
    function stuck() {
      if (net.state !== 'connecting') return;
      net.why = 'slow'; lobbySig = ''; renderLobby();
      setTimeout(stuck, 4000);
    }
    const NOTES = {
      nohost: 'You are not in a room. Pick Multiplayer to join a match or a room. Solo works either way.',
      slow: 'Still connecting to the team server. If this does not clear, reload the page.',
      lost: 'Lost the connection to the team server. Reload the page to rejoin.',
    };
`, 'the connection');

  /* ---------------------------------------------------------------- voice chat: the browser's mic, no speech-to-text or read-aloud */
  swap(/    function radioLine\(W, text\) \{\n[\s\S]*?\n    \}\n/, '', 'the radio lines in the kill feed');
  swap(/    const radio = \{ dict: null, tts: null,[^\n]*\n    try \{ radio\.hear = [^\n]*\n([\s\S]*?    mpui\.append\(micEl, micBtn\);\n)[\s\S]*?\n    function initRadio\(c\) \{\n[\s\S]*?\n    \}\n/, (m, hudEls) => VOICE(hudEls), 'the voice chat');

  swap('my, lean, radio, say, sfxName,', 'my, lean, radio, sfxName,', 'the radio line in the console handle');

  // two mic keys, one channel at a time: V to your team, T to everyone in the match (in Deathmatch both reach everyone).
  // T comes after V in the list, so a T kept in storage for another action leaves this one without a key
  swap("{ id: 'mic', label: 'Mic on / off', def: 'KeyV' },", "{ id: 'mic', label: 'Mic: team', def: 'KeyV' }, { id: 'micall', label: 'Mic: everyone', def: 'KeyT' },", 'the mic keys');
  swap("d2.textContent = 'Voice chat'; dd.innerHTML = '<kbd>V</kbd> mic on / off';",
    "d2.textContent = 'Voice chat'; dd.innerHTML = '<kbd>V</kbd> your team · <kbd>T</kbd> everyone';", 'the voice row in Controls');
  // the touch ALL button (Team deathmatch only), under MIC; on, it and the mic line take the signal colour, since the other team hears
  swap('.mp-micbtn.active { background: #5fd3dc; color: var(--ink); border-color: #5fd3dc; }',
    '.mp-micbtn.active { background: #5fd3dc; color: var(--ink); border-color: #5fd3dc; }\n.mp-micbtn.all { right: calc(112px + var(--sar)); top: calc(62px + var(--sat)); } .mp-ui .mp-micbtn.all[hidden] { display: none !important; }\n.mp-micbtn.all.active { background: var(--signal); border-color: var(--signal); }\n.mp-mic.on.all { color: var(--signal); }', 'the mic button styles');

  /* ---------------------------------------------------------------- the status line: no diagnostics written anywhere */
  swap(/    const uaBrief = \(\) => [^\n]*\n    const micPolicy = [^\n]*\n    function status\(\) \{\n[\s\S]*?\n    setInterval\(report, 4000\); setTimeout\(report, 1500\);\n/, `    function status() {
      let linked = false; try { linked = !!(net.room && net.room.connected()); } catch { linked = false; }
      let here = 0; for (const p of net.lobbyPeers) if (p && p.kind === 'viewer') here++;
      return { build: BUILD, state: net.state, linked, here, inMatch: mp.live ? remotes.size + 1 : 0, err: net.err };
    }
    function report() {
      const s = status();
      const line = \`Build \${s.build} · \${s.state === 'on' ? (s.linked ? 'connected' : 'reconnecting') : s.state === 'off' ? 'offline' : 'connecting'} · \${s.here} here\` + (mp.live ? \` · \${s.inMatch} in this match\` : '') + (s.err ? \` · \${s.err}\` : '');
      const st = f('stat'); if (st.textContent !== line) st.textContent = line;
      if (pauseStat.textContent !== line) pauseStat.textContent = line;
    }
    setInterval(report, 4000); setTimeout(report, 1500);
`, 'the status line');
  return html;
}

// the voice chat block, kept apart so the pattern above stays readable; the mic HUD elements in between are the game's own
const VOICE = (hudEls) => `    const radio = { mic: null, perm: '', state: 'idle', down: false, chan: 'team' };
${hudEls}    // the ALL button (touch, Team deathmatch): the mic to everyone, the other team too
    const micAll = el('button', 'mp-micbtn all', 'ALL'); micAll.type = 'button'; micAll.hidden = true; micAll.setAttribute('aria-label', 'Mic to everyone on or off');
    micAll.addEventListener('pointerdown', ev => { ev.preventDefault(); micToggle('all'); });
    const micTeam = micBtn; micTeam.setAttribute('aria-label', 'Mic on or off (to your team in Team deathmatch)'); // the game's own MIC button: micToggle() is the team channel
    mpui.append(micAll);
    let hudMode = null;
    setInterval(() => { if (mp.mode !== hudMode) micHud(); }, 500); // the ALL button shows only in Team deathmatch
    function micHud() {
      hudMode = mp.mode;
      const tdm = mp.mode === 'tdm';
      micEl.hidden = !radio.mic; micTeam.hidden = !radio.mic; micAll.hidden = !radio.mic || !tdm;
      const live = radio.state === 'listening', busy = radio.state === 'starting' || radio.state === 'finishing', on = live || busy, all = tdm && radio.chan === 'all';
      micEl.classList.toggle('on', live); micEl.classList.toggle('wait', busy); micEl.classList.toggle('all', all);
      micTeam.classList.toggle('active', on && !all); micAll.classList.toggle('active', on && all);
      const k = kn(all && on ? 'micall' : 'mic'); if (micKey.textContent !== k) micKey.textContent = k;
      const t = live ? (tdm ? (all ? 'Everyone' : 'Team') : 'On') : radio.state === 'starting' ? 'Opening' : radio.state === 'finishing' ? 'Closing' : radio.perm === 'granted' ? 'Off' : radio.perm === 'denied' ? 'Blocked' : 'Press to allow';
      if (micText.textContent !== t) micText.textContent = t;
      const mb = lobby.querySelector('[data-mp="mic"]');
      if (mb) { mb.hidden = !radio.mic; mb.textContent = radio.perm === 'granted' ? 'Mic allowed · ' + kn('mic') + ' switches it on in a match' : radio.perm === 'denied' ? 'Mic blocked · allow it in the browser’s site settings' : 'Allow mic'; }
    }
    function askMic() {
      if (!radio.mic) return Promise.resolve('');
      return radio.mic.request().then(st => { radio.perm = st || radio.perm; micHud(); return radio.perm; }, () => radio.perm);
    }
    // the mic is the player's switch: V turns it on to your team, T to everyone; the same key again turns it off, the
    // other key moves it to the other channel and keeps it on. In Deathmatch both reach everyone (either key turns it
    // off). It opens only once the browser allows it
    const chanNote = c => c === 'all' ? 'Mic to everyone: both teams hear you' : 'Mic to your team';
    const offHow = c => mpui.classList.contains('touch') ? 'Tap ' + (c === 'all' && mp.mode === 'tdm' ? 'ALL' : 'MIC') : 'Press ' + kn(c === 'all' ? 'micall' : 'mic'); // the way to switch it off
    function micToggle(chan) {
      chan = chan === 'all' ? 'all' : 'team';
      if (!mp.live || game.state !== 'playing') return;
      const tell = (t, n) => { try { hud.message(t, n); } catch { /* fine */ } };
      const tdm = mp.mode === 'tdm', m = radio.mic;
      if (radio.down || radio.state === 'listening' || radio.state === 'starting') {
        if (tdm && chan !== radio.chan && m && m.setChannel) { radio.chan = chan; m.setChannel(chan); micHud(); tell(chanNote(chan) + '. ' + offHow(chan) + ' to switch it off', 3); return; }
        pttUp(true); tell('Mic off', 2); return;
      }
      if (!m) { tell('Voice chat is not available in this browser', 4.5); return; }
      if (radio.perm !== 'granted') { // not allowed yet: ask, or say where to switch it back on. Nothing is heard until the answer is yes
        m.state().then(st => {
          radio.perm = st || radio.perm; micHud();
          if (st === 'granted') tell('Mic allowed. Press ' + kn('mic') + ' to switch it on', 3.5);
          else if (st === 'prompt') return askMic().then(p => tell(p === 'granted' ? 'Mic allowed. Press ' + kn('mic') + ' to switch it on' : 'Mic not allowed. It stays off until you allow it', 3.5));
          else tell(st === 'denied' ? 'The mic is blocked for this site. Allow it in the browser’s site settings' : 'The mic is not available in this browser', 5);
        }, () => {});
        return;
      }
      radio.down = true; radio.chan = chan; micHud();
      let p; try { p = m.start(chan); } catch (e) { p = Promise.reject(e); }
      Promise.resolve(p).then(() => { if (radio.down) tell((tdm ? chanNote(chan) : 'Mic on') + '. ' + offHow(chan) + ' to switch it off', 3); }, e => {
        radio.down = false; const c = e && e.code;
        if (c === 'not_granted') radio.perm = 'denied';
        if (c && c !== 'stopped' && c !== 'dismissed') tell(c === 'not_granted' ? 'The mic is blocked for this site' : 'The mic did not start. Try again', 3.5);
        micHud();
      });
    }
    function pttUp(force) {
      if (!radio.down && !force) return;
      radio.down = false;
      try { const p = radio.mic && radio.mic.stop(); if (p && p.catch) p.catch(() => {}); } catch { /* fine */ }
    }
    addEventListener('keydown', ev => {
      if (!ev.code || ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey || (ev.target && ev.target.tagName === 'INPUT')) return;
      if (ev.code === kb.mic) micToggle('team'); else if (ev.code === kb.micall) micToggle('all');
    }, true);
    keyWatch.push(() => { try { micHud(); } catch { micKey.textContent = kn('mic'); } });
    function closeChat() { /* typed radio is gone; leaving a match still calls this */ }
    function initRadio(host) {
      Promise.resolve(host.mic).then(m => {
        radio.mic = m || null;
        if (m) {
          m.onState(e => { radio.state = e && e.state || 'idle'; if (radio.state === 'idle') { const was = radio.down; radio.down = false; if (e && e.reason === 'not_granted') radio.perm = 'denied'; if (was && mp.live) try { hud.message('Mic off. Press ' + kn('mic') + ' to switch it back on', 3.5); } catch { /* fine */ } } micHud(); });
          m.state().then(st => { radio.perm = st || ''; micHud(); }, () => {});
        }
        micHud();
      }, () => {});
    }
`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , input, output] = process.argv;
  if (!input || !output) { console.error('usage: node scripts/host-hooks.mjs in.html out.html'); process.exit(1); }
  writeFileSync(output, applyHostHooks(readFileSync(input, 'utf8')));
}
