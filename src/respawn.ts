import { splash } from './portal'
import { engine, Transform } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { movePlayerTo } from '~system/RestrictedActions'
import { CENTER, FLOOR_TOP } from './floor'
import { levelY, RING_LEVEL, RING_LEVELS, R_DECK, R_BACK, R_WALL } from './modules'
import { isCarryingMe } from './boss'
import { CLIMB, ROUND } from './config'
import { dropWeapon } from './weapons'
import { playSound } from './sound'

// ============================================================================================
// The portal. Anyone who falls or is thrown into it loses their gun and is sent back to the
// starting lab, to arm themselves and climb again from the bottom. (Standing on a higher
// checkpoint ring is still noted, for the HUD's height tier, but no longer brings you back there.)
// Needs ALLOW_TO_MOVE_PLAYER_INSIDE_SCENE in scene.json (already granted).
// ============================================================================================

/** Rings that save progress, lowest first. */
const CHECKPOINTS = CLIMB.checkpointLevels.filter((l) => RING_LEVELS.indexOf(l) >= 0).sort((a, b) => a - b)
const FALL_LIMIT = FLOOR_TOP - 1.5 // below the portal surface = fallen in
const RING_R = (R_DECK + R_BACK) / 2 // middle of a ring catwalk
export const SPAWN_ANGLE = 0 // the starting lab's blast door, on the +X side of the arena
export const SPAWN_POINT = Vector3.create(
  CENTER + RING_R * Math.cos(SPAWN_ANGLE),
  levelY(RING_LEVEL) + 0.3,
  CENTER + RING_R * Math.sin(SPAWN_ANGLE)
)

let checkpoint = RING_LEVEL
let respawning = false
let portalAt = 0 // Date.now() when the portal last sent this player back

/** Seconds since the portal last sent this player back to the lab (for the HUD). */
export function sincePortal(): number {
  return portalAt ? (Date.now() - portalAt) / 1000 : 999
}

/** The ring level this player comes back to. */
export function checkpointLevel(): number {
  return checkpoint
}

/** Which height tier this player has reached: 0 on the spawn ring, 1 after the first checkpoint, and so on. */
export function checkpointTier(): number {
  return Math.max(0, CHECKPOINTS.indexOf(checkpoint))
}

/** Back to the spawn ring, for the start of a new fight. */
export function resetCheckpoint() {
  checkpoint = RING_LEVEL
}

/** Is this position standing on the ring catwalk at `level`? */
function onRing(p: Vector3, level: number): boolean {
  const r = Math.hypot(p.x - CENTER, p.z - CENTER)
  if (r < R_DECK - 0.5 || r > R_WALL + 0.1) return false // stairs, ladders and lifts sit in front of the ring
  const dy = p.y - levelY(level)
  return dy > -0.5 && dy < 1.8
}

function respawnSystem() {
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (!player) return
  const p = player.position

  // save a higher checkpoint the moment the player stands on its ring (not while being carried past it)
  if (!isCarryingMe()) {
    for (const level of CHECKPOINTS) {
      if (level > checkpoint && onRing(p, level)) {
        checkpoint = level
        console.log(`Checkpoint: ring at level ${level} (${levelY(level).toFixed(1)}m)`)
      }
    }
  }

  if (respawning || p.y > FALL_LIMIT) return
  respawning = true
  portalAt = Date.now()
  playSound('portal')
  splash(p) // a ripple spreads from where they went in
  // the portal takes your gun and spits you out in the starting lab, somewhere on its floor
  dropWeapon()
  resetCheckpoint()
  const [x0, x1] = ROUND.labX
  const [z0, z1] = ROUND.labZ
  const back = Vector3.create(x0 + Math.random() * (x1 - x0), ROUND.labY, z0 + Math.random() * (z1 - z0))
  movePlayerTo({ newRelativePosition: back, cameraTarget: Vector3.create(ROUND.lookAt[0], ROUND.lookAt[1], ROUND.lookAt[2]) })
    .catch((e) => console.log('Respawn failed', e))
    .finally(() => {
      respawning = false
    })
}

export function setupRespawn() {
  engine.addSystem(respawnSystem)
}
