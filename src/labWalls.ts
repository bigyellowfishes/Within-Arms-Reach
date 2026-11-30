import { engine, Transform, GltfContainer, ColliderLayer } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { CENTER } from './floor'

// Circular containment-lab wall enclosing the arena at the outer edge of the walkway
// (63.1m radius, at the portal's edge; ~119m tall): dark wall at the bottom, white wall, then the dark wall + observation gallery block on top. Built by blender/lab_walls.py.
export const LAB_WALLS_MODEL = 'assets/models/lab_walls.glb'
// What players actually bump into: an invisible shell of the wall face, its columns, plinths, lamp
// housings and ring beams. Built by blender/colliders.py, checked by blender/check_arena.py.
export const LAB_WALLS_COLLIDER = 'assets/models/colliders/arena_wall.gltf'
// The game's logo, sixteen times round the dark bottom wall (one in every other bay between the
// columns), in cream. Built by blender/wall_logos.py.
export const WALL_LOGOS_MODEL = 'assets/models/wall_logos.glb'

export function buildLabWalls() {
  // The look of it sits a centimetre and a half low. Its beam round the bottom of the white wall
  // tops out at exactly 22.4 m, the height of the bottom ring catwalk, and reaches under the
  // catwalk's back plate; two surfaces at one height flicker against each other, all the way
  // round. Low by a hair, the catwalk is always on top (and so is the arena floor at 4 m, and the
  // top ring at the extraction doorway's sill). Its collision (below) stays where it was.
  const walls = engine.addEntity()
  Transform.create(walls, { position: Vector3.create(CENTER, -0.015, CENTER) })
  GltfContainer.create(walls, {
    src: LAB_WALLS_MODEL,
    // to look at only: it is single sheets, pipes and lenses, which make poor collision
    visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
    invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
  })

  const logos = engine.addEntity()
  Transform.create(logos, { position: Vector3.create(CENTER, 0, CENTER) })
  GltfContainer.create(logos, {
    src: WALL_LOGOS_MODEL,
    visibleMeshesCollisionMask: ColliderLayer.CL_NONE, // to look at only: shots and players meet the wall behind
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
