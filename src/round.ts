import { engine, Entity, Schemas } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { syncEntity } from '@dcl/sdk/network'
import { movePlayerTo } from '~system/RestrictedActions'
import { isLeader, scenePlayers, SyncIds } from './sync'
import { sharedNow } from './clock'
import { bossHealth, startBossFight, reinforceBoss, reviveBoss, setBossFighting } from './boss'
import { openStartDoor, closeStartDoor } from './startRoom'
import { resetCheckpoint } from './respawn'
import { dropWeapon } from './weapons'
import { BOSS, ROUND } from './config'

// ============================================================================================
// Rounds. A round is one fight, and it can be won:
//
//   countdown   Everyone is in the starting lab with the blast door shut. The arm searches but
//               goes for nobody. After ROUND.countdown seconds the door opens.
//   fight       The door is open, the arm hunts, the clock runs. The arm's health is set for the
//               number of players there when the door opened, and it gains a player's worth
//               more for each one who joins after that (nobody leaving takes any away).
//   won         The arm's health reached zero: it hangs limp and everyone sees how long it took.
//               After ROUND.celebrate seconds a new round begins: the arm powers back up, and
//               every player is sent back to the lab, unarmed, behind a shut door.
//
// There is no losing: the arm throwing you into the portal costs you height and time, and the
// time is the score. The leader's scene (sync.ts) moves the round on; every scene reads the same
// state and does its own part (its door, its own player, its own HUD).
// ============================================================================================

export type RoundPhase = 'countdown' | 'fight' | 'won'

const RoundState = engine.defineComponent('boss-fight::Round', {
  phase: Schemas.String,
  /** Shared-clock seconds (clock.ts) at which this phase began. 0: the countdown has not begun. */
  at: Schemas.Double,
  /** Seconds the last fight took. */
  took: Schemas.Number,
  /** Goes up with every new round. */
  round: Schemas.Int,
  /** How many players the arm's health has been sized for in this fight. */
  players: Schemas.Int
})

let roundEntity: Entity
let seenPhase: RoundPhase | undefined
let seenRound = 0

function state() {
  const s = RoundState.getOrNull(roundEntity)
  const phase: RoundPhase = s && (s.phase === 'fight' || s.phase === 'won') ? s.phase : 'countdown'
  return { phase, at: s?.at ?? 0, took: s?.took ?? 0, round: s?.round ?? 0, players: s?.players ?? 0 }
}

/** For the HUD and for anything that needs to know whether a fight is on. */
export function roundHud() {
  const s = state()
  const since = s.at > 0 ? Math.max(0, sharedNow() - s.at) : 0
  return {
    phase: s.phase,
    /** countdown: seconds until the door opens (undefined until the countdown has begun) */
    opensIn: s.phase === 'countdown' && s.at > 0 ? Math.max(0, ROUND.countdown - since) : undefined,
    /** fight: seconds so far. won: the seconds it took. */
    time: s.phase === 'fight' ? since : s.took,
    /** won: seconds until the next round */
    nextIn: s.phase === 'won' ? Math.max(0, ROUND.celebrate - since) : 0,
    /** fight: how many players the arm's health is sized for */
    players: s.players
  }
}

/** Put this player back in the starting lab, as they arrived: lowest checkpoint, no gun. */
function sendHome() {
  resetCheckpoint()
  dropWeapon()
  const [x0, x1] = ROUND.labX
  const [z0, z1] = ROUND.labZ
  const at = Vector3.create(x0 + Math.random() * (x1 - x0), ROUND.labY, z0 + Math.random() * (z1 - z0)) // spread out, not all on one spot
  movePlayerTo({ newRelativePosition: at, cameraTarget: Vector3.create(ROUND.lookAt[0], ROUND.lookAt[1], ROUND.lookAt[2]) }).catch((e) => console.log('Return to the lab failed', e))
}

function roundSystem() {
  const now = sharedNow()
  // ---- the leader moves the round on
  if (isLeader()) {
    const s = state()
    if (s.phase === 'countdown') {
      if (s.at <= 0) RoundState.getMutable(roundEntity).at = now // somebody is here: start counting
      else if (now - s.at >= ROUND.countdown) {
        const here = Math.max(1, Math.min(BOSS.healthPlayersMax, scenePlayers().length))
        startBossFight(here)
        const m = RoundState.getMutable(roundEntity)
        m.phase = 'fight'
        m.at = now
        m.players = here
      }
    } else if (s.phase === 'fight') {
      if (bossHealth().hp <= 0) {
        const m = RoundState.getMutable(roundEntity)
        m.phase = 'won'
        m.took = Math.max(0, now - s.at)
        m.at = now
      } else {
        // somebody has joined a fight under way: the arm gets a player's worth more health.
        // It is counted against the most there have been, so one player leaving and coming
        // back, or leaving as another arrives, adds nothing.
        const here = Math.min(BOSS.healthPlayersMax, scenePlayers().length)
        if (here > s.players) {
          reinforceBoss(here - s.players)
          RoundState.getMutable(roundEntity).players = here
        }
      }
    } else if (now - s.at >= ROUND.celebrate) {
      reviveBoss()
      const m = RoundState.getMutable(roundEntity)
      m.phase = 'countdown'
      m.at = now
      m.round = s.round + 1
    }
  }
  // ---- every scene does its own part when the phase changes
  const s = state()
  setBossFighting(s.phase === 'fight')
  if (s.phase === seenPhase && s.round === seenRound) return
  const before = seenPhase
  seenPhase = s.phase
  seenRound = s.round
  if (s.phase === 'countdown') {
    closeStartDoor()
    if (before !== undefined) sendHome() // a new round after one this player was here for (not: just arrived)
  } else openStartDoor() // fight, or won: the way out stays open
}

export function setupRound() {
  roundEntity = engine.addEntity()
  RoundState.create(roundEntity, { phase: 'countdown', at: 0, took: 0, round: 0, players: 0 })
  syncEntity(roundEntity, [RoundState.componentId], SyncIds.Round)
  engine.addSystem(roundSystem)
}
