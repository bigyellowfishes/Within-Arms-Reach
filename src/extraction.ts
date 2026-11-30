import { engine, Entity, Transform, GltfContainer, ColliderLayer, LightSource, TextShape, Font, TextAlignMode, Billboard, BillboardMode } from '@dcl/sdk/ecs'
import { Vector3, Color3, Color4, Quaternion } from '@dcl/sdk/math'
import { CENTER } from './floor'
import { levelY, RING_LEVEL } from './modules'
import { EXTRACTION } from './config'
import { playSound, loopSound } from './sound'

// ============================================================================================
// The extraction point, behind a blast door at the top of the wall straight above the starting
// lab, opening on to the top ring (level 17, 108.27m). blender/extraction_bay.py builds it:
//
//   the airlock    a short steel airlock lit green, behind the door
//   the pad        an open-air landing pad under the night sky, through a big portal at the end
//                  of the airlock, with railings, edge lights and floodlight masts
//   the dropship   a VTOL troop carrier on the pad with its rear ramp down. Its cabin is the
//                  extraction point: run up the ramp and you have escaped
//
// The door leaves are the starting lab's own (blender/lab_room.py). blender/lab_walls.py and
// blender/colliders.py leave the doorway open in the wall.
//
// The door stays shut until the arm is destroyed. Then it opens and the bay lights up. Whether a
// player is in the dropship is the server's call (round.ts, from the positions scenes report);
// this file draws the bay, moves the door, and lifts the dropship off when the round is won.
// ============================================================================================

/** How far the bay is raised above the starting lab: from the spawn ring to the top ring. */
export const RISE = levelY(17) - levelY(RING_LEVEL)

// In metres from the arena centre, before raising (blender/extraction_bay.py): the dropship's
// cabin, from just inside its rear frame to the cockpit bulkhead, and from its floor to its roof.
const FLOOR = 22.4
const CABIN_X0 = 70.2
const CABIN_X1 = 76.4
const CABIN_HALF_W = 1.75
const CABIN_FLOOR = FLOOR + 1.25
const CABIN_TOP = FLOOR + 3.95

/**
 * Is this position (scene metres, a player's feet) inside the dropship's cabin? It counts from
 * a little way past the top of the ramp, so standing on the ramp is not enough: you have to get in.
 */
export function inExtraction(p: { x: number; y: number; z: number }): boolean {
  const x = p.x - CENTER
  const z = p.z - CENTER
  const y = p.y - RISE
  return x > CABIN_X0 + EXTRACTION.inset && x < CABIN_X1 && Math.abs(z) < CABIN_HALF_W && y > CABIN_FLOOR - 0.6 && y < CABIN_TOP
}

const LEAF_TRAVEL = 6.1 // metres each leaf slides to clear the doorway (as the starting lab's)
const GREEN = Color3.create(0.3, 1, 0.45)
const FLOOD = Color3.create(1, 0.92, 0.78)

let leaves: { entity: Entity; side: number }[] = []
let lights: Entity[] = []
let ship: Entity | undefined
let open = 0 // 0 shut .. 1 fully open
let target = 0
let flying = -1 // seconds since lift-off began; -1 on the pad
let marker: Entity | undefined // BOARD, floating over the ramp while the way out is open

/** How far this player is from the foot of the dropship's ramp (metres). */
export function rampDistance(): number | undefined {
  const me = Transform.getOrNull(engine.PlayerEntity)?.position
  if (!me) return undefined
  return Vector3.distance(me, at(68.2, 0, FLOOR))
}

function model(src: string) {
  const e = engine.addEntity()
  Transform.create(e, { position: Vector3.create(CENTER, RISE, CENTER) })
  GltfContainer.create(e, {
    src,
    visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
    invisibleMeshesCollisionMask: ColliderLayer.CL_PHYSICS | ColliderLayer.CL_POINTER
  })
  return e
}

const at = (x: number, z: number, y: number) => Vector3.create(CENTER + x, RISE + y, CENTER + z)

/** The arm is destroyed: open the way out. */
export function openExtractionDoor() {
  if (target === 1) return
  target = 1
  playSound('door', { at: at(63, 0, 26) })
  for (const e of lights) LightSource.getMutable(e).active = true
}

/** A new round: shut it again, and put the dropship back on the pad. */
export function closeExtractionDoor() {
  if (target === 0) return
  target = 0
  for (const e of lights) LightSource.getMutable(e).active = false
  landDropship()
}

/** The round is won: the dropship lifts off with whoever made it aboard. */
export function launchDropship() {
  if (flying >= 0) return
  flying = 0
  playSound('power_up', { at: at(74, 0, FLOOR + 3) })
}

function landDropship() {
  flying = -1
  if (ship) Transform.getMutable(ship).position = Vector3.create(CENTER, RISE, CENTER)
}

/** How high the dropship is above the pad, this long after lift-off began. */
function liftAt(t: number) {
  const k = Math.min(1, Math.max(0, (t - EXTRACTION.spoolTime) / EXTRACTION.climbTime))
  const eased = k * k * (3 - 2 * k)
  const bob = k >= 1 ? Math.sin((t - EXTRACTION.spoolTime - EXTRACTION.climbTime) * 2) * 0.12 : 0
  return EXTRACTION.hover * eased + bob
}

function baySystem(dt: number) {
  if (open !== target) {
    const step = dt / EXTRACTION.openTime
    open = target > open ? Math.min(target, open + step) : Math.max(target, open - step)
    const eased = open * open * (3 - 2 * open)
    for (const leaf of leaves) {
      Transform.getMutable(leaf.entity).position = Vector3.create(CENTER, RISE, CENTER + leaf.side * LEAF_TRAVEL * eased)
    }
  }
  if (flying >= 0 && ship) {
    flying += dt
    Transform.getMutable(ship).position = Vector3.create(CENTER, RISE + liftAt(flying), CENTER)
  }
  if (marker) {
    const show = target === 1 && flying < 0
    Transform.getMutable(marker).scale = show ? Vector3.create(1 + 0.06 * Math.sin(Date.now() / 220), 1 + 0.06 * Math.sin(Date.now() / 220), 1) : Vector3.Zero()
  }
  // the engines: heard only up near the pad, while the bay is open
  const me = Transform.getOrNull(engine.PlayerEntity)?.position
  const near = !!me && target === 1 && me.y > RISE + FLOOR - 25 && me.x > CENTER + 40
  loopSound('engine_loop', near, flying >= 0 ? 1 : 0.55)
}

export function buildExtraction() {
  model('assets/models/extraction/bay.gltf')
  ship = model('assets/models/extraction/dropship.gltf')
  leaves = [
    { entity: model('assets/models/start/door_leaf_a.gltf'), side: 1 },
    { entity: model('assets/models/start/door_leaf_b.gltf'), side: -1 }
  ]

  // Lights, all off until the door opens: a green beacon in the airlock that also spills out of
  // the door on to the top ring, green in the dropship's cabin, and two floodlights on the pad.
  const add = (position: Vector3, color: Color3, intensity: number, range: number, parent?: Entity) => {
    const e = engine.addEntity()
    Transform.create(e, { position, parent })
    LightSource.create(e, { active: false, color, intensity, range, shadow: false, type: LightSource.Type.Point({}) })
    lights.push(e)
  }
  add(at(64.8, 0, FLOOR + 7.4), GREEN, EXTRACTION.beaconIntensity, 50)
  add(at(73.3, 0, FLOOR + 3.4), GREEN, EXTRACTION.lightIntensity, 12)
  add(at(78.7, -14.7, FLOOR + 7.0), FLOOD, EXTRACTION.floodIntensity, 30)
  add(at(78.7, 14.7, FLOOR + 7.0), FLOOD, EXTRACTION.floodIntensity, 30)

  // the sign over the door, facing into the arena
  const sign = engine.addEntity()
  Transform.create(sign, {
    position: Vector3.create(CENTER + 62.3, RISE + FLOOR + 8.8 + 1.6, CENTER),
    rotation: Quaternion.fromEulerDegrees(0, 90, 0) // the text's front faces -X, towards the middle
  })
  TextShape.create(sign, {
    text: 'EXTRACTION',
    fontSize: 14,
    font: Font.F_SANS_SERIF,
    textColor: Color4.create(0.4, 1, 0.55, 1),
    outlineColor: Color3.create(0, 0, 0),
    outlineWidth: 0.15,
    textAlign: TextAlignMode.TAM_MIDDLE_CENTER
  })

  // BOARD, over the dropship's ramp, turning to face whoever looks at it
  marker = engine.addEntity()
  Transform.create(marker, { position: at(69.4, 0, FLOOR + 5.4), scale: Vector3.Zero() })
  Billboard.create(marker, { billboardMode: BillboardMode.BM_Y })
  TextShape.create(marker, {
    text: 'BOARD\nv',
    fontSize: 5,
    font: Font.F_SANS_SERIF,
    textColor: Color4.create(0.24, 1, 0.48, 1),
    outlineColor: Color3.create(0, 0, 0),
    outlineWidth: 0.12,
    textAlign: TextAlignMode.TAM_MIDDLE_CENTER
  })

  engine.addSystem(baySystem)
}
