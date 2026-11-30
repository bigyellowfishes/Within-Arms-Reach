import { engine, Entity, Transform, GltfContainer, ColliderLayer, LightSource, TextShape, Font, TextAlignMode, Billboard, BillboardMode, MeshRenderer, MeshCollider, Material } from '@dcl/sdk/ecs'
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
// cabin. The ship lies across the pad, its side door facing the airlock: the cabin runs from the
// door's inner wall (X) to the far wall, from the tail bulkhead to the cockpit's (Z), and from its
// floor to its ceiling.
const FLOOR = 22.4
const CABIN_X0 = 73.1
const CABIN_X1 = 77.9
const CABIN_Z0 = -6.6
const CABIN_Z1 = 6.0
const CABIN_FLOOR = FLOOR + 1.5
const CABIN_TOP = FLOOR + 5.0

/**
 * Is this position (scene metres, a player's feet) inside the dropship's cabin? It counts from
 * a little way past the top of the ramp, so standing on the ramp is not enough: you have to get in.
 */
export function inExtraction(p: { x: number; y: number; z: number }): boolean {
  const x = p.x - CENTER
  const z = p.z - CENTER
  const y = p.y - RISE
  return x > CABIN_X0 + EXTRACTION.inset && x < CABIN_X1 && z > CABIN_Z0 && z < CABIN_Z1 && y > CABIN_FLOOR - 0.6 && y < CABIN_TOP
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
// The shutter over the cabin's side door: shut from the start of a round, it rolls up when the
// way out opens (the arm destroyed), and rolls down again as the dropship lifts off, sealing in
// whoever made it aboard. A child of the dropship, so it goes up with it.
let shutter: { panel: Entity; edge: Entity } | undefined
let shut = 0 // 0 open .. 1 closed, as last drawn
let shutK = 1 // where it is heading through its roll, before easing (it starts shut)
const SHUT_X = 72.42 // just outside the side door, in the flank (blender/extraction_bay.py: X 72.5)
const SHUT_TOP = FLOOR + 4.62
const SHUT_BOTTOM = FLOOR + 1.48
const SHUT_WIDTH = 5.5

function buildShutter(parent: Entity) {
  const panel = engine.addEntity()
  Transform.create(panel, { parent, position: Vector3.create(SHUT_X, SHUT_TOP, 0), scale: Vector3.create(0.12, 0, SHUT_WIDTH) })
  MeshRenderer.setBox(panel)
  MeshCollider.setBox(panel, ColliderLayer.CL_PHYSICS)
  Material.setPbrMaterial(panel, { albedoColor: Color4.create(0.16, 0.17, 0.2, 1), metallic: 0.85, roughness: 0.45 })
  const edge = engine.addEntity() // a hazard-lit strip along its bottom edge
  Transform.create(edge, { parent, position: Vector3.create(SHUT_X - 0.02, SHUT_TOP, 0), scale: Vector3.create(0.14, 0, SHUT_WIDTH + 0.02) })
  MeshRenderer.setBox(edge)
  Material.setPbrMaterial(edge, { albedoColor: Color4.create(1, 0.6, 0.1, 1), emissiveColor: Color3.create(1, 0.55, 0.08), emissiveIntensity: 3 })
  shutter = { panel, edge }
}

/** Draw the shutter `k` of the way down (0 open, 1 closed). */
function drawShutter(k: number) {
  if (!shutter || k === shut) return
  shut = k
  const h = (SHUT_TOP - SHUT_BOTTOM) * k
  Transform.getMutable(shutter.panel).position = Vector3.create(SHUT_X, SHUT_TOP - h / 2, 0)
  Transform.getMutable(shutter.panel).scale = Vector3.create(0.12, h, SHUT_WIDTH)
  Transform.getMutable(shutter.edge).position = Vector3.create(SHUT_X - 0.02, SHUT_TOP - h + 0.06, 0)
  Transform.getMutable(shutter.edge).scale = Vector3.create(0.14, k > 0 ? 0.12 : 0, SHUT_WIDTH + 0.02)
}

/** How far this player is from the foot of the dropship's ramp (metres). */
export function rampDistance(): number | undefined {
  const me = Transform.getOrNull(engine.PlayerEntity)?.position
  if (!me) return undefined
  return Vector3.distance(me, at(68.8, 0, FLOOR))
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
  playSound('door', { at: at(SHUT_X, 0, FLOOR + 2.5), pitch: 1.3 }) // the dropship's shutter rolls up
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
  playSound('door', { at: at(SHUT_X, 0, FLOOR + 2.5), pitch: 1.3 })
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
  // the rear shutter: up while the way out is open and the ship is on the pad; down otherwise
  // (at lift-off it rolls down first, while the engines spool up, then the ship climbs)
  const want = target === 1 && flying < 0 ? 0 : 1
  const roll = dt / EXTRACTION.shutterTime
  shutK = want > shutK ? Math.min(want, shutK + roll) : Math.max(want, shutK - roll)
  const was = shut
  drawShutter(shutK * shutK * (3 - 2 * shutK))
  if (was < 1 && shut >= 1) playSound('clamp', { at: at(SHUT_X, 0, FLOOR + 1), volume: 0.9 })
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
  buildShutter(ship)
  drawShutter(1) // shut from the start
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
  add(at(75.5, 0, FLOOR + 4.3), GREEN, EXTRACTION.lightIntensity, 15)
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
  Transform.create(marker, { position: at(70.4, 0, FLOOR + 6.4), scale: Vector3.Zero() })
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
