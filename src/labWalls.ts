import { engine, Transform, GltfContainer, ColliderLayer } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { CENTER } from './floor'

// Circular containment-lab wall enclosing the arena at the outer edge of the walkway
// (63.1m radius, at the portal's edge; ~119m tall): dark wall at the bottom, white wall, then the dark wall + observation gallery block on top. Built by blender/lab_walls.py.
export const LAB_WALLS_MODEL = 'assets/models/lab_walls.glb'

export function buildLabWalls() {
  const walls = engine.addEntity()
  Transform.create(walls, { position: Vector3.create(CENTER, 0, CENTER) })
  GltfContainer.create(walls, {
    src: LAB_WALLS_MODEL,
    // solid: keeps players inside the arena
    visibleMeshesCollisionMask: ColliderLayer.CL_PHYSICS | ColliderLayer.CL_POINTER,
    invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
  })
  return walls
}
