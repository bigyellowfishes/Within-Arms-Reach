import { engine, Transform } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { movePlayerTo } from '~system/RestrictedActions'
import { CENTER, FLOOR_TOP } from './floor'
import { levelY, RING_LEVEL, RING_LEVELS, R_DECK, R_BACK, R_WALL } from './modules'
import { isCarryingMe } from './boss'
import { CLIMB } from './config'
import { playSound } from './sound'

// ============================================================================================
// Checkpoints. Players spawn on the lowest ring catwalk. Standing on a higher checkpoint ring
// saves it. Anyone who falls or is thrown into the portal comes back on the highest ring they
// have saved, at the point round the wall where they went in.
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
  playSound('portal')
  // come back on the saved ring, at the same point round the wall
  const angle = Math.atan2(p.z - CENTER, p.x - CENTER)
  const y = levelY(checkpoint)
  const back = Vector3.create(CENTER + RING_R * Math.cos(angle), y + 0.3, CENTER + RING_R * Math.sin(angle))
  movePlayerTo({ newRelativePosition: back, cameraTarget: Vector3.create(CENTER, y + 10, CENTER) })
    .catch((e) => console.log('Respawn failed', e))
    .finally(() => {
      respawning = false
    })
}

export function setupRespawn() {
  engine.addSystem(respawnSystem)
}
