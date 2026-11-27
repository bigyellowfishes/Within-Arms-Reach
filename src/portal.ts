import { engine, Transform, GltfContainer, Animator, ColliderLayer } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { CENTER, FLOOR_TOP } from './floor'

// Purple portal ring surrounding the raised platform, built by blender/portal_ring.py.
// It runs from the platform edge out to the outer walkway (~63.8m radius) and its
// translucent energy layers counter-rotate in the looping "Swirl" clip.
export const PORTAL_MODEL = 'assets/models/portal_ring.glb'

export function buildPortal() {
  const portal = engine.addEntity()
  Transform.create(portal, {
    // the model's layers span 0-0.3m; keep the top just below the platform surface
    position: Vector3.create(CENTER, FLOOR_TOP - 0.45, CENTER)
  })
  GltfContainer.create(portal, {
    src: PORTAL_MODEL,
    // no collision: it's energy, not floor
    visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
    invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
  })
  Animator.create(portal, { states: [{ clip: 'Swirl', playing: true, loop: true }] })
  return portal
}
