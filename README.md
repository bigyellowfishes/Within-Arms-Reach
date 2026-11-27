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
- The climbing wall: 6 levels from the spawn ring at 22m to the top deck at 59m
- Fixed ring catwalks at 22m, 35m, 47m and 59m. The lower three are checkpoints
- The arm rearranging the wall, always leaving at least two separate routes to the top
- Multiplayer: one player's scene leads the boss and the wall, everyone else follows

Not built yet: shooting, boss health and phases, the win, UI and sound.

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
checkpoints, the grab timings, how often the arm moves a platform, and the search sweep.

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

## Licence

To be added before submission.
