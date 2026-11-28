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
- Fixed ring catwalks every second level (22m, 35m, 47m, 59m, 71m, 84m, 96m and 108m). All but the top one are checkpoints
- The arm rearranging the wall, always leaving at least two separate routes to the top
- Multiplayer: one player's scene leads the boss and the wall, everyone else follows
- Five guns (nobody starts armed): pulse pistol, auto rifle, scatter gun, launcher and beam cutter. They float over the ring catwalks as glowing pickups; E takes one
- Shooting mode: a gun in hand holds the camera in first person and is drawn in front of you; the left mouse button fires, and each gun has its own firing animation (recoil, muzzle flash, moving parts). F leaves shooting mode (camera free again for climbing, no firing) and returns to it. Hold Shift to aim down the sights (tighter shots); on mobile there is an AIM button instead. The rifle and the launcher have scopes: aiming with them goes to a full, magnified scoped view
- The arm's health, with four glowing cores in the hand that take three times the damage. Its health grows with the number of players, including anyone who joins a fight under way. At zero the arm powers down, and that wins the round
- Rounds: a countdown in the starting lab, the blast door opens, the fight is timed, and beating the arm wins. The win and the time are shown, then a new round begins with everyone back in the lab, unarmed. There is no losing: being thrown into the portal costs height and time
- A HUD: the arm's health, the round's clock, the countdown and the win, a crosshair that flashes on a hit, the gun in hand and its heat

- Sound: every gun, hits (the cores ring differently), the arm's motors, clamp and alarm, the blast door, the countdown, the win, and the lab's hum. All of it is synthesised by `tools/sounds.py`, so there are no samples to license

Not built yet: boss phases.

## Run it

Needs Node 16 or newer.

```
npm ci
npm run start
```

`npm run build` type-checks and bundles the scene. The SDK version is pinned in `package.json`
and `package-lock.json`. Keep both in the repository: a fresh install of a newer SDK next to the
pinned runtime fails the type-check.

## Tuning

Every timing and size worth changing is in `src/config.ts`: climb height, ring levels,
checkpoints, the grab timings, how often the arm moves a platform, the search sweep, the arm's
health, every gun's damage, rate and heat, and where the weapon pickups are.

## Where things are

| File | What it does |
|---|---|
| `src/config.ts` | Every tunable number |
| `src/boss.ts` | The arm: rig, reach maths, and the search, grab and carry state machine |
| `src/searchlight.ts` | The lamp, the beam, and who is in it |
| `src/modules.ts` | The climbing grid: rings, decks, stairs, ladders, lifts, moves and the route check |
| `src/respawn.ts` | Checkpoints and coming back from the portal |
| `src/sync.ts` | Who leads, and who is in the scene |
| `src/clock.ts` | One shared clock for every player, taken from the leader |
| `blender/` | Scripts that generate the models |
| `tools/` | `sounds.py`, which generates every sound in `assets/sounds/` |

## Licence

To be added before submission.
