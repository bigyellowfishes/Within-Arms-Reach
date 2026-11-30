import { engine, Entity, Transform, GltfContainer, ColliderLayer, LightSource, MeshCollider, MeshRenderer, Material } from '@dcl/sdk/ecs'
import { Vector3, Color3, Color4 } from '@dcl/sdk/math'
import { CENTER } from './floor'
import { START } from './config'

// The starting lab: a room behind the blast door on the +X side of the arena, where players
// arrive. The door's two leaves slide apart into the wall and let them out on to the catwalk.
// The room and the leaves are modelled by blender/lab_room.py; blender/start_room.py opens the
// doorway in the wall model. The two extra parcels the room stands on (8,3 and 8,4) are listed
// in scene.json.
const MODELS = 'assets/models/start/'
const LEAF_TRAVEL = 6.1 // metres each leaf slides to clear the doorway

let leaves: { entity: Entity; side: number }[] = []
let open = 0 // 0 shut .. 1 fully open
let target = 0
let waited = 0

// The lab's floor, as a plain box under the modelled one (22.4 m up, 127.45 .. 143.45 across,
// 7.5 m either side of the middle). A box is solid from the very first frame, before a slow
// phone has loaded the room's model, so nobody arriving falls through to the ground.
function solidFloor() {
  const e = engine.addEntity()
  Transform.create(e, { position: Vector3.create(CENTER + 71.45, 22.3, CENTER), scale: Vector3.create(16, 0.2, 15) })
  MeshCollider.setBox(e, ColliderLayer.CL_PHYSICS)
}

// The lab's door jambs (blender/lab_room.py, 63.4 to 63.82 m out, 5.92 to 6.34 m either side)
// and the arena wall's door frame (blender/lab_walls.py, inside the wall's face) do not quite meet,
// leaving a slit either side of the doorway you can see light through. A dark steel block closes
// each, from the wall's frame to the lab's jamb, the doorway's full height.
function doorwayFillers() {
  for (const side of [-1, 1]) {
    const e = engine.addEntity()
    Transform.create(e, { position: Vector3.create(CENTER + 63.0, 22.4 + 4.4, CENTER + side * 6.17), scale: Vector3.create(1.3, 8.8, 0.55) })
    MeshRenderer.setBox(e)
    Material.setPbrMaterial(e, { albedoColor: Color4.create(0.07, 0.075, 0.09, 1), metallic: 0.75, roughness: 0.5 })
  }
  // and under the doorway, a dark plate across the whole opening: the ring catwalk's edge is a
  // curve and the lab's threshold is straight, which leaves a thin wedge of nothing between them
  // towards each side of the door (the portal's glow showed through it). Its top is a hair below
  // both floors, so where they are, they are seen; where they are not, it is.
  const sill = engine.addEntity()
  Transform.create(sill, { position: Vector3.create(CENTER + 63.25, 22.385 - 0.2, CENTER), scale: Vector3.create(1.9, 0.4, 12.0) })
  MeshRenderer.setBox(sill)
  MeshCollider.setBox(sill)
  Material.setPbrMaterial(sill, { albedoColor: Color4.create(0.06, 0.065, 0.08, 1), metallic: 0.7, roughness: 0.55 })
}

function model(file: string, lift = 0) {
  const e = engine.addEntity()
  Transform.create(e, { position: Vector3.create(CENTER, lift, CENTER) })
  GltfContainer.create(e, {
    src: MODELS + file,
    visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
    invisibleMeshesCollisionMask: ColliderLayer.CL_PHYSICS | ColliderLayer.CL_POINTER
  })
  return e
}

/** Open the blast door (the start of a round). */
export function openStartDoor() {
  target = 1
}
/** Shut it again (between rounds). now: at once, not sliding (a new round starts with it shut). */
export function closeStartDoor(now = false) {
  target = 0
  if (now) {
    open = 0
    placeLeaves()
  }
}

function placeLeaves() {
  const eased = open * open * (3 - 2 * open)
  for (const leaf of leaves) {
    Transform.getMutable(leaf.entity).position = Vector3.create(CENTER, 0, CENTER + leaf.side * LEAF_TRAVEL * eased)
  }
}

function doorSystem(dt: number) {
  // until there is a round to wait for, the door opens by itself shortly after the player arrives
  if (START.openAfter >= 0 && target === 0 && waited < START.openAfter) {
    waited += dt
    if (waited >= START.openAfter) openStartDoor()
  }
  if (open === target) return
  const step = dt / START.openTime
  open = target > open ? Math.min(target, open + step) : Math.max(target, open - step)
  placeLeaves()
}

// The room is closed in, so daylight does not reach it: two lamps under the ceiling light it.
// (Metres from the arena centre: the room runs from 63.45 to 79.45 along x, its ceiling is at 31.6.)
const LAMPS = [Vector3.create(67.5, 30.6, 0), Vector3.create(75.5, 30.6, 0)]

export function buildStartRoom() {
  solidFloor()
  // a hair up: its threshold plate is at exactly the height of the wall's ledge in the doorway
  // (22.4 m), and two surfaces at one height flicker against each other; now it sits just on top
  model('lab_room.gltf', 0.012)
  doorwayFillers()
  if (START.lightIntensity > 0) {
    for (const at of LAMPS) {
      const lamp = engine.addEntity()
      Transform.create(lamp, { position: Vector3.create(CENTER + at.x, at.y, CENTER + at.z) })
      LightSource.create(lamp, {
        color: Color3.create(1, 0.96, 0.9),
        intensity: START.lightIntensity,
        range: START.lightRange,
        shadow: false,
        type: LightSource.Type.Point({})
      })
    }
  }
  leaves = [
    { entity: model('door_leaf_a.gltf'), side: 1 },
    { entity: model('door_leaf_b.gltf'), side: -1 }
  ]
  engine.addSystem(doorSystem)
}
