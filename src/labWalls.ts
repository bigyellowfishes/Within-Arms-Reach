import { engine, Transform, GltfContainer, ColliderLayer } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { CENTER } from './floor'

// Circular containment-lab wall enclosing the arena at the outer edge of the walkway
// (63.1m radius, at the portal's edge; ~119m tall): dark wall at the bottom, white wall, then the dark wall + observation gallery block on top. Built by blender/lab_walls.py.
export const LAB_WALLS_MODEL = 'assets/models/lab_walls.glb'
// What players actually bump into: an invisible shell of the wall face, its columns, plinths, lamp
// housings and ring beams. Built by blender/colliders.py, checked by blender/check_arena.py.
export const LAB_WALLS_COLLIDER = 'assets/models/colliders/arena_wall.gltf'

export function buildLabWalls() {
  const walls = engine.addEntity()
  Transform.create(walls, { position: Vector3.create(CENTER, 0, CENTER) })
  GltfContainer.create(walls, {
    src: LAB_WALLS_MODEL,
    // to look at only: it is single sheets, pipes and lenses, which make poor collision
    visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
    invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
  })

  const solid = engine.addEntity()
  Transform.create(solid, { position: Vector3.create(CENTER, 0, CENTER) })
  GltfContainer.create(solid, {
    src: LAB_WALLS_COLLIDER,
    // solid: keeps players inside the arena (and stops anything aimed at the wall)
    visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
    invisibleMeshesCollisionMask: ColliderLayer.CL_PHYSICS | ColliderLayer.CL_POINTER
  })
  return walls
}
