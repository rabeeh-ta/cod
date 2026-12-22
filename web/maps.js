/* Which map this page load builds, and its script.
   The game builds one level per page load, so a map is chosen before the game starts and changing it reloads the page.
   Each map is a script in web/maps/ that registers itself in window.__SALTLINE_MAPS; only the chosen one is fetched (they
   are some 750 KB together, and a page builds one). 'terminal' is the game's own harbour and needs no file. A new map
   needs its line in FILES below.

   The choice, in order:
     ?map=<id>                     a link that names a map
     a room link (/r/CODE)         the room's own map, asked from the server while the game starts
     the one-shot note             left by choose() just before it reloads
     the last map this player used
     terminal

   Beta maps (Irfan, 14 Dec 2026): a map marked beta takes the place of the map it replaces, for a player in beta mode, and
   only then (15 Dec: "when switched to beta mode, the old alpine will not be there, only the alpine map with the beta tag").
   Beta mode is the Normal | Beta switch in Settings (web/beta/boot.js) or a link with ?beta=1 (kept in localStorage
   tpp.build until ?beta=0), and any room made in Beta, for as long as the tab is in that room. In beta mode the menus list the beta map instead of the one it
   replaces, and a pick of the replaced map (remembered, or ?map=) loads the beta one; out of it the beta map is not listed
   and a remembered pick of it loads the map it replaces. A room plays its own map either way, and ?map=<beta id> always
   loads the beta map, so room links and test links work for anyone. 'alpinebeta' is the Alpine village with more of it
   open; its file is alpine.js, which registers both.

   For the rest of the page:  window.__saltlineMaps = { list, id, ready, beta, build, watch, switchBuild(build, path), name(id), choose(id, path, remember) }
   id is the best guess until ready resolves (a room link has to ask the server), and the final answer after.                                  */
(() => {
  'use strict';
  const MAPS = (window.__SALTLINE_MAPS = window.__SALTLINE_MAPS || {});
  const LAST = 'saltline.map', ONCE = 'saltline.map.once', BETA = 'saltline.beta';
  // every map there is, so the menus can list them before (and without) loading their scripts: [id, name, file (if not the id), the map a beta map replaces]
  const FILES = [['colosseum', 'Colosseum'], ['alpine', 'Alpine'], ['alpinebeta', 'Alpine (beta)', 'alpine', 'alpine'], ['maram', 'Maram'], ['area51', 'Area 51']];
  const list = [{ id: 'terminal', name: 'Saltline Terminal' }, ...FILES.map(([id, name, file, replaces]) => ({ id, name, file: file || id, beta: !!replaces, replaces: replaces || null }))];
  const valid = id => list.some(m => m.id === id);
  const read = (store, key) => { try { return store.getItem(key); } catch { return null; } };
  const write = (store, key, v) => { try { v == null ? store.removeItem(key) : store.setItem(key, v); } catch { /* private mode */ } };

  const qs = new URLSearchParams(location.search);
  /* Agent mode (web/agent.js): only on a page opened with ?agent=1, and for that tab until ?agent=0 (a change of map reloads
     the page). Written into the page rather than added to it, so it runs before the rest of the game's scripts. */
  if (qs.get('agent') === '1') write(sessionStorage, 'saltline.agent', '1'); else if (qs.get('agent') === '0') write(sessionStorage, 'saltline.agent', null);
  const agent = qs.get('agent') === '1' || (qs.get('agent') !== '0' && read(sessionStorage, 'saltline.agent') === '1');
  if (agent) document.write('<script src="/agent.js"><\/script>');
  /* Watching (web/watch.js): a room link with ?watch=1. It stays in the address, so a reload goes on watching and the address
     copied is a link to watch; a change of map or of build reloads the page and keeps it (keep). An agent's page plays. */
  const watch = !agent && qs.get('watch') === '1' && /^\/r\/[A-Za-z0-9]{6}\/?$/.test(location.pathname);
  const keep = url => { if (watch && url.pathname.replace(/\/$/, '').toUpperCase() === location.pathname.replace(/\/$/, '').toUpperCase()) url.searchParams.set('watch', '1'); return url.pathname + url.search; };
  /* Normal is what everyone gets (his call, 23 Dec: "it should be in beta!"). The player's own choice is kept in this browser
     (localStorage tpp.build): the Normal | Beta switch in Settings (web/beta/boot.js), or a link with ?beta=1 or ?old=1 (and
     ?beta=0). tpp.byhand marks a Beta that was chosen: until 23 Dec a link to a Beta room was kept as if it had been, so a
     Beta without the mark does not count.
     A room plays the build it was made in, for as long as this tab is in it and no longer (switchBuild: ?in=beta on the
     room's address, and tpp.visit for a reload); out of the room the player's own choice is back. */
  const TPP = 'tpp.build', BYHAND = 'tpp.byhand', VISIT = 'tpp.visit';
  const asked = /[?&]beta=1/.test(location.search) ? 'beta' : /[?&](old=1|beta=0)/.test(location.search) ? 'old' : '';
  if (asked) { write(localStorage, TPP, asked); write(localStorage, BYHAND, asked === 'beta' ? '1' : null); }
  write(localStorage, BETA, null);
  const inRoom = ((location.pathname.match(/^\/r\/([A-Za-z0-9]{6})\/?$/) || [])[1] || '').toUpperCase();
  if (!inRoom || asked) write(sessionStorage, VISIT, null);
  else if (/^(beta|old)$/.test(qs.get('in') || '')) write(sessionStorage, VISIT, inRoom + ':' + qs.get('in'));
  const visiting = inRoom && !asked ? (/^(beta|old)$/.test(qs.get('in') || '') ? qs.get('in') : ((read(sessionStorage, VISIT) || '').split(inRoom + ':')[1] || '')) : '';
  const beta = (asked || visiting || (read(localStorage, TPP) === 'beta' && read(localStorage, BYHAND) === '1' ? 'beta' : 'old')) === 'beta';
  const betaOf = mapId => list.find(m => m.replaces === mapId), plainOf = mapId => { const m = list.find(x => x.id === mapId); return m && m.replaces ? m.replaces : mapId; };
  // the menus' list: in beta mode a beta map instead of the one it replaces; out of it, no beta maps
  const shown = m => (beta ? !betaOf(m.id) : !m.beta);
  const once = read(sessionStorage, ONCE); write(sessionStorage, ONCE, null);
  let id = [qs.get('map'), once, read(localStorage, LAST)].find(valid) || 'terminal';
  if (beta && betaOf(id)) id = betaOf(id).id;                                           // beta mode: Alpine is the beta Alpine
  else if (!beta && id !== qs.get('map')) id = plainOf(id);                             // out of it: a remembered beta pick is the plain map
  if (qs.get('show')) id = 'terminal'; // the game's own asset showcases

  // a room link plays the room's map: ask while the renderer is still loading, and never wait long for the answer
  let decided = Promise.resolve(id);
  const room = location.pathname.match(/^\/r\/([A-Za-z0-9]{6})\/?$/);
  if (room && !valid(qs.get('map')) && !valid(once)) {
    const ask = fetch('/api/rooms/' + room[1].toUpperCase()).then(r => r.json()).then(info => {
      if (info && info.exists && (info.build || 'old') !== (beta ? 'beta' : 'old')) { switchBuild(info.build || 'old', location.pathname); return new Promise(() => {}); }   // the room plays the other build: this page reloads in it
      return info && info.exists && valid(info.map) ? info.map : id;
    });
    decided = Promise.race([ask, new Promise(done => setTimeout(() => done(id), 2500))]).catch(() => id);
  }

  // A Beta player only ever plays with Beta players (his call, 16 Dec): a room made in the other build switches this page to it,
  // for that room only (above), and boot.js says so once the page is up.
  function switchBuild(b, path) {
    write(sessionStorage, 'tpp.switched', b === 'beta' ? 'beta' : 'old');
    location.replace(keep(new URL((path || '/') + (b === 'beta' ? '?in=beta' : '?in=old'), location.origin)));   // (the build in the address too: a page that cannot keep it still loads in it, and does not reload again)
  }
  const api = window.__saltlineMaps = {
    list, id, ready: null, beta, shown, build: beta ? 'beta' : 'old', switchBuild, watch,
    name: mapId => (list.find(m => m.id === mapId) || list[0]).name,
    // switch map: the page reloads into it, optionally at another path (a room link, /?play=dm). remember = false loads the map
    // for this visit only, e.g. to follow a friend into their room without changing the map you play by default
    choose(mapId, path, remember = true) {
      if (!valid(mapId)) return false;
      if (remember) write(localStorage, LAST, mapId);
      write(sessionStorage, ONCE, mapId);
      const url = new URL(path || location.pathname, location.origin);
      location.assign(keep(url));
      return true;
    },
  };

  api.ready = decided.then(v => (id = api.id = v));
  // the loading screen's first line is the harbour's own ("Raising the terminal"), and it stays up until the game's code runs
  api.ready.then(v => { const e = document.getElementById('boot-msg'); if (v !== 'terminal' && e && e.textContent === 'Raising the terminal') e.textContent = 'Loading ' + api.name(v); });

  /* The chosen map's script, fetched as soon as the choice is made (at once, or when a room link's answer comes) so it loads
     while the game does. A page built before maps were fetched one at a time has them all already (its script tags), and
     fetches nothing. A script that does not load is said in the console, and the page builds the harbour, as it always did
     when a map was missing. */
  const loading = {};
  const load = mapId => {
    if (mapId === 'terminal' || MAPS[mapId] || !valid(mapId)) return Promise.resolve();
    return loading[mapId] || (loading[mapId] = new Promise(done => {
      const file = '/maps/' + list.find(m => m.id === mapId).file + '.js', s = document.createElement('script'); s.src = file;
      s.onload = () => { if (!MAPS[mapId]) console.error('[maps] ' + file + ' loaded but did not register ' + mapId + '; building the harbour'); done(); };
      s.onerror = () => { console.error('[maps] ' + file + ' did not load; building the harbour'); done(); };
      document.head.appendChild(s);
    }));
  };
  api.ready.then(load);

  // called by the game right after it creates its game object and before it builds anything
  window.__SALTLINE_BOOT = async G => {
    await api.ready;
    await load(id);
    if (id !== 'terminal' && !MAPS[id]) id = api.id = 'terminal';          // its script did not load: the harbour, and the menus say so
    const map = MAPS[id] || null;
    window.__SALTLINE_MAP = map;
    document.documentElement.dataset.map = id;
    if (window.__SALTLINE_AGENT_BOOT) window.__SALTLINE_AGENT_BOOT(G);
    if (map && map.pre) map.pre(G);
  };
})();
