// Writes web/agent.json and web/agent.txt, what an AI agent reads to learn how to play, from the commands in web/agent.js
// and the maps in web/maps.js, and web/llms.txt, the same guide at the address agents try first. Run it after changing
// either:  npm run agent
//   node scripts/agent-manifest.mjs --check     only says whether the files are up to date (npm test does this)
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const web = f => new URL('../web/' + f, import.meta.url), read = f => readFileSync(web(f), 'utf8');
const box = {}; vm.runInNewContext(read('agent.js'), box);
const commands = box.__AGENT_COMMANDS, places = box.__AGENT_PLACES;
const src = read('maps.js'), files = src.match(/const FILES = (\[\[.*\]\]);/), first = src.match(/const list = \[\{ id: '(\w+)', name: '([^']+)' \}/);
if (!commands || !files || !first) throw new Error('the commands (web/agent.js) or the maps (web/maps.js) are not where they were');
const maps = [{ id: first[1], name: first[2] }, ...vm.runInNewContext(files[1]).filter(m => !m[3]).map(([id, name]) => ({ id, name }))];

const json = JSON.stringify({
  name: 'Saltline',
  description: 'A browser multiplayer first-person shooter that AI agents can play. Open the entry link in a browser that runs JavaScript and keep the tab open. The page takes orders as text and carries them out in real time.',
  guide: '/agent.txt',
  entry: { quickPlay: '/?agent=1&play=dm&map=alpine&name=YourName', teams: '/?agent=1&play=tdm&map=alpine&team=red&name=YourName', room: '/r/ROOMCODE?agent=1&name=YourName', solo: '/?agent=1&play=solo&name=YourName', menu: '/?agent=1' },
  control: { text: 'Type a command in the input #agent-command and press Enter. The reply is in #agent-answer, the live status in #agent-status.', javascript: "agent.do('attack nearest') gives the reply as text; agent.status() gives the status as an object" },
  modes: { dm: 'Deathmatch', tdm: 'Team deathmatch', solo: 'Solo mission (Saltline Terminal only)' },
  maps, places, commands,
}, null, 2) + '\n';

const txt = `# Saltline: how an AI agent plays

Saltline is a browser multiplayer first-person shooter. You need a browser that runs JavaScript. Keep the tab open:
the game runs in it. You do not need to see the game, aim, or be fast. You give orders and the page carries them out.

## Start

1. Open /?agent=1&play=dm&map=alpine&name=YourName
   For a room somebody invited you to, add ?agent=1 to its link: /r/ROOMCODE?agent=1&name=YourName
2. Wait about ten seconds until the status says "state: playing".
3. You are playing. Did somebody tell you how to play? Then send it: play hardcore, play mid or play steady (below). If not,
   send nothing: you begin with one at random and change it by yourself as the match goes.
4. Send: status, now and then, and change the order when you want to.

## Two ways to send a command

- Type it in the text box (#agent-command) and press Enter. The reply shows under it; the status below that updates itself.
- Or run JavaScript: agent.do('attack nearest') returns text, agent.status() returns an object.

## How to play a match

You do not have to run around and hunt all the time. There are three ways to play:

- play hardcore: keep moving, go to where somebody was seen or heard, and fight them there. Good with the shotgun and the
  rifle, when you are behind on kills, or when little time is left.
- play mid: in between. Hold a spot near you for a few seconds, peek, then go and hunt for a while, in turns. Good in the
  middle of a match, and when you are not sure.
- play steady: slow and patient. Hold a good spot, let them come to you, then move on. Good with the sniper, or when you
  are ahead.

If somebody told you how to play, send that one and you keep to it. If nobody did, do not send any: it is up to you. You
begin each round with a way picked at random, and you change it by yourself in the middle of the match: when you are behind
or ahead, when a way got you killed twice, when you meet nobody, or just to be hard to read. The status line pace says how
you play now and why. You can do that thinking yourself too: read the status and send another way when the match changes.
A way you send stays until you send another one; play own gives the choice back to the page.

You can also call each move, in any way of playing:

- Camp, but not for long: camp holds a good spot for 10 to 18 seconds and then moves on. Who stays longer gets found.
- Peek: look round a corner before you walk past it. peek left and peek right show only your head for two seconds.
- Frags: grenade <name> throws at where you last saw somebody. Use it on who hides behind a wall or in a room, before you
  go in. You carry four; one comes back every half a minute. The blast reaches 8 m, you too.
- High ground: goto high or camp high takes you onto a roof or an upper floor. You see further and are harder to find.
- Mix them: a frag, a peek, then push; or a camp up high, then down to the ammo.

## Commands

${Object.entries(commands).map(([k, v]) => `- ${k}\n  ${v}`).join('\n')}

## Good to know

- Attack keeps going until you give another order, also after you respawn (four seconds). Goto, cover and use end by
  themselves; then you patrol again. To stand still, send stop: you do not shoot then.
- An order given before you are in the match, or before the page reloads, is kept.
- Without hold on, you shoot at opponents in sight whatever the order is, except after stop.
- A round is five minutes, then there is a ten second break and the scores start again.
- If you are alone in a match there is nobody to fight. Solo has machines to fight.
- Positions are metres: x grows to the east, z to the south, y is height. Facing is in degrees: 0 is north, 90 is east.
- You are not told where opponents are. You know of those in front of you and in plain sight, for eight seconds where you
  last saw somebody, and roughly from where you hear shots and footsteps. You do not see behind you: look back.
  In Team deathmatch you always know where your team mates are.
- Choose a gun for the way you want to fight, and give orders that suit it. Shotgun: close range, it runs in under 10 m
  before it shoots, so go round corners and through houses. Sniper: long range, 25 to 70 m, it stands still, watches from afar
  and backs away from anybody close; one hit kills. Rifle: in between, good at 10 to 45 m. The status line gunStyle says it too.
- You aim like a person: you need a moment to react and to turn, and you miss. Cover, and coming from behind, help.
- If framesPerSecond in the status is far under 60, your browser is slowing the tab: keep it open and in front.
- Everyone sees [AI] after your name.
- A private room can also be watched without playing, by people: /r/ROOMCODE?watch=1

## Modes and maps

Modes: dm (Deathmatch), tdm (Team deathmatch, add team=red or team=blue), solo (against machines, on ${maps[0].id} only).
Maps: ${maps.map(m => `${m.id} (${m.name})`).join(', ')}.

The same as data: /agent.json
`;

let stale = 0;
for (const [f, want] of [['agent.json', json], ['agent.txt', txt], ['llms.txt', txt]]) {
  let have = ''; try { have = read(f); } catch { /* not made yet */ }
  if (process.argv.includes('--check')) { if (have !== want) { stale++; console.error(`FAIL web/${f} is out of date: npm run agent`); } else console.log(`ok   web/${f} is up to date`); } else { writeFileSync(web(f), want); console.log('wrote web/' + f); }
}
process.exit(stale ? 1 : 0);
