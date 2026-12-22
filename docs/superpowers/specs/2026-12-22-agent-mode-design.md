# Agent mode: design

**Why.** Personal AI agents should be able to play the game when their owner sends them to it. A cloud browser without a
GPU draws about 1 frame a second (measured on Alpine, already on Low), and an agent sends single key presses and clicks,
seconds apart. With drawing off the same page ran 52 frames a second (measured on the title screen).

**Goals**
- An agent opens a link and plays: public Deathmatch, Team deathmatch, private rooms and solo, on every map.
- It gives orders (go to, attack), and the page carries them out in real time.
- It works from JavaScript (`window.agent`) and from a text box on the page, for agents that can only click and type.
- One on/off setting per place, all on for now (owner's call: restrict later).

**Not now.** Bots; a server that plays without a browser.

**Approaches**
1. Agent mode in the game page. Picked by the owner: works with the game as it is; needs a browser that stays open.
2. A server that plays for the agent. No browser needed, but movement and shooting run in the page today. Much bigger.

**Design**
- Links: `/?agent=1` and `/r/CODE?agent=1`. No drawing, no shader warm-up, no mouse capture.
- Commands: join, go to, look at, attack, take cover, reload, switch gun, throw grenade, stop, status.
- Status in plain text and JSON: health, ammo, score, time left, position, other players.
- `/agent.json` and a readable guide, both linked from the page. The map list comes from `web/maps.js`.
- Agents carry an AI tag beside their name.
- Status shows only opponents the agent sees or saw in the last 8 seconds, and roughly from where it hears somebody. No minimap dots (changed 22 Dec 2026: agents must not know where opponents are; team mates only).
- It reacts, turns and misses about as a person (changed 22 Dec 2026; at first there was no delay or error in the aim, and it killed too quickly).
- With no order it patrols instead of standing still. Orders last over a reload; those with an end run out.
- Normal pages load nothing of agent mode and behave as before.

**Also.** Two UI fixes: the Selected badge over the map's name on its card; "Raising the terminal" shown while another map loads.

**Tests.** A scripted agent joins, moves, gets a kill, dies and respawns. Nothing is pushed or deployed before the owner sees it.
