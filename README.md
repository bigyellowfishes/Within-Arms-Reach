# Boss Fight

A five minute boss fight for Decentraland, made for Game Over 2026.

You are a test subject escaping a containment lab. You climb the wall and shoot a giant robotic
arm's weak spots, while it hunts you with a searchlight, rearranges the climb, and throws anyone
it catches into a portal.

## Status

This is the new build, started on 27 November 2026 from the first demo.

Working now:

- The lab, the portal and the jointed boss arm with its searchlight
- The hunt: spotted, a 3 second reach, the grab, and the throw into the portal
- The climbing wall: 14 levels from the spawn ring at 22m to the top ring at 108m, under the observation gallery
- Fixed ring catwalks every second level (22m, 35m, 47m, 59m, 71m, 84m, 96m and 108m)
- The arm's special attack: every 10% of its health lost it clenches its fist, raises it and spins it, and around 80% of the wall's movable pieces tear out and land somewhere else. It never strands a piece, never pulls one from under a player, and always leaves at least two separate routes to the top
- Multiplayer: a Decentraland Multiplayer Server runs the round, the arm and the wall, and every player's scene follows it (see Multiplayer below)
- Five guns (nobody starts armed): pulse pistol, auto rifle, scatter gun, launcher and beam cutter. They float over the ring catwalks as glowing pickups; E takes one
- Shooting mode: a gun in hand holds the camera in first person and is drawn in front of you; the left mouse button fires, and each gun has its own firing animation (recoil, muzzle flash, moving parts). F leaves shooting mode (camera free again for climbing, no firing) and returns to it. Hold Shift to aim down the sights (tighter shots); on mobile there is an AIM button instead. The rifle and the launcher have scopes: aiming with them goes to a full, magnified scoped view
- The arm's health, with nine weak spots that take three times the damage: everything glowing red on it (four cores in the hand, the turret's eye, the elbow's eye, the palm's sensor eyes and the vents down each side of the palm). A weak spot that takes too much damage overloads: a shutter closes over it and it counts as plain armour for 20 seconds, so nobody can sit on one spot. Its health grows with the number of players, including anyone who joins a fight under way. At zero the arm blows apart: a chain of explosions down its length, then one huge blast that throws its sections, the hand and debris across the lab, most of it into the portal. That opens the extraction door
- Rounds: a countdown in the starting lab, the blast door opens, and the players have 5:00 (counted down on the HUD) to destroy the arm and escape. Destroying the arm opens the extraction door at the top of the wall, straight above the lab, and the clock keeps running. Behind it an airlock leads out to a rooftop landing pad where a dropship waits with its ramp down. Every player who gets aboard before 0:00 has escaped (EXTRACTED), and when the round is won the dropship lifts off; anyone still on the wall is LEFT BEHIND. The round ends as soon as everyone is out, or at 0:00. If the arm is still standing at 0:00, or nobody got aboard, the round is lost (SUBJECT CONTAINED). Then a new round begins with everyone back in the lab, unarmed. Falling or being thrown into the portal takes your gun and sends you back to the starting lab
- A HUD, designed on the "Boss Fight HUD" canvas: the arm's health and the clock; the objective with a checklist; every subject in the fight and what is happening to them (fighting, hunted, aboard); a crosshair with a hit marker and damage number; the gun in hand with its heat; a red warning and closing ring when the hand is reaching for you; the lab countdown with a briefing; and the round result (EXTRACTED, LEFT BEHIND, SUBJECT CONTAINED) with times and who got out. Phones get a compact layout with FIRE, AIM and shooting-mode buttons that keep clear of Decentraland's own controls (`HUD.mobileLayout` in `src/config.ts` shows it on a computer). Titles are in Big Shoulders Display and numbers in JetBrains Mono (`assets/fonts`, both under the SIL Open Font License)
- Other players' guns: everyone sees the gun each player carries, at their side, kept in step by the server

- Aggro: the arm goes for whoever is hurting it, ahead of anyone the searchlight has merely seen. Shots from inside the starting lab do not count
- Sound: every gun, hits (the cores ring differently), the arm's motors, clamp and alarm, the blast door, the countdown, the win, and the lab's hum. All of it is synthesised by `tools/sounds.py`, so there are no samples to license

Not built yet: boss phases.

## Run it

Needs Node 16 or newer.

```
npm install
npm run start
```

`npm run start` starts the preview and, with it, a local copy of the Multiplayer Server (its
lines in the terminal start with `[Server]`). `npm run build` type-checks and bundles the scene.

The SDK is pinned in `package.json` to an exact build, `7.30.2-39796956377.commit-4223559`, for
both `@dcl/sdk` and `@dcl/js-runtime`. It is the Multiplayer Server build that Pixel Golf runs on
in production. Do not let it float to `latest`: the server API is only in the `auth-server`
builds.

## Multiplayer

The game runs on a Decentraland Multiplayer Server (`"authoritativeMultiplayer": true` in
`scene.json`), set up the same way as Pixel Golf.

- The same code runs in two places. `main()` in `src/index.ts` asks `isServer()`: on the server it
  calls `runServer()` and stops there; in a player's scene it builds the world.
- The server (`src/server.ts`) owns the round, the arm's health, every decision the arm makes and
  every move of the wall. It has no screen: it runs the same arm and wall as the scenes do,
  without the models.
- Everything travels as messages, defined once in `src/messages.ts`. Nothing is a synced
  component. The round message goes out on every change and once a second, and doubles as the
  shared clock and as the sign that the server is awake.
- A player's scene (`src/link.ts`) says hello until the server answers, and the server replies
  with everything. Until then the HUD says WAKING THE SERVER: the server sleeps while the World is
  empty and takes about 15 seconds to wake.
- The server sees nobody. Each scene tells it where its player is five times a second, the damage
  its shots have done, and the gun it carries.
- One rule for `src/messages.ts`: never add a field to a message once it has shipped. Add a new
  message instead. A scene and a server on different builds, which happens for a while after
  every deploy, cannot read each other's changed messages at all.

To watch the server's log once the World is published:

```
npm run server-logs
```

It shows the log live from the moment it connects, not what was logged before, so start it and
then walk into the World. It opens a browser page to sign in with the wallet. (To skip the
browser, set that wallet's key in `DCL_PRIVATE_KEY` for that terminal session only, and never
commit it.)

A healthy server logs `[SERVER] ready, waiting for players` when it wakes, then a status line
every 30 seconds.

## Tuning

Every timing and size worth changing is in `src/config.ts`: the fight's time limit (`ROUND.fightTime`), climb height, ring levels,
checkpoints, the grab timings, how often the arm moves a platform, the search sweep, the arm's
health, every gun's damage, rate and heat, and where the weapon pickups are.

## Where things are

| File | What it does |
|---|---|
| `src/config.ts` | Every tunable number |
| `src/boss.ts` | The arm: rig, reach maths, and the search, grab and carry state machine |
| `src/extraction.ts` | The extraction bay at the top of the wall: its door, lights, the dropship lifting off, and the test of who is aboard |
| `src/wreck.ts` | The arm blowing apart when it is beaten, and its wreckage cleared for the next round |
| `src/searchlight.ts` | The lamp, the beam, and who is in it |
| `src/modules.ts` | The climbing grid: rings, decks, stairs, ladders, lifts, moves and the route check |
| `src/respawn.ts` | The portal: losing your gun and going back to the lab |
| `src/round.ts` | The round: countdown, fight, escape, the result, and round again; who has escaped |
| `src/weapons.ts` | The guns: pickups, shooting mode, aiming, hits and damage |
| `src/messages.ts` | Every message between the scenes and the server |
| `src/server.ts` | The Multiplayer Server: runs the game and sends it out |
| `src/link.ts` | A scene's side of that: listens, says hello, reports its player |
| `src/sync.ts` | Which copy this is (server or scene), and who is in the scene |
| `src/clock.ts` | One shared clock for every player, taken from the server |
| `blender/` | Scripts that generate the models |
| `tools/` | `sounds.py`, which generates every sound in `assets/sounds/`, and `hud_textures.py`, which draws the HUD's images in `assets/textures/hud/` |

## Licence

To be added before submission.
