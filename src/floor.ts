import { engine, Transform, MeshRenderer, MeshCollider, Material, Entity } from '@dcl/sdk/ecs'
import { Vector3, Color3, Color4 } from '@dcl/sdk/math'

// Temporary circular industrial base that covers Decentraland's default ground
// (the default ground is turned off with landscapeTerrain: false in scene.json).
export const FLOOR_TOP = 4 // raised walking surface height (m); the boss stands on this

const SIZE = 128 // 8x8 parcels
export const CENTER = SIZE / 2 // scene centre on X and Z
const C = CENTER
export const PLATFORM_RADIUS = 31.8 // the raised circular platform (63.6m across)
const RADIUS = PLATFORM_RADIUS

type Pbr = Parameters<typeof Material.setPbrMaterial>[1]
const steel: Pbr = { albedoColor: Color4.create(0.16, 0.17, 0.19, 1), metallic: 0.8, roughness: 0.55 }
const seam: Pbr = { albedoColor: Color4.create(0.05, 0.05, 0.06, 1), metallic: 0.6, roughness: 0.7 }
const hazard: Pbr = { albedoColor: Color4.create(0.95, 0.7, 0.05, 1), metallic: 0, roughness: 0.6 }
const warn: Pbr = {
  albedoColor: Color4.create(1, 0.25, 0.05, 1),
  emissiveColor: Color3.create(1, 0.25, 0.05),
  emissiveIntensity: 2,
  metallic: 0,
  roughness: 1
}

function disc(radius: number, y: number, thickness: number, mat: Pbr, collider = false): Entity {
  const e = engine.addEntity()
  Transform.create(e, {
    position: Vector3.create(C, y, C),
    scale: Vector3.create(radius * 2, thickness, radius * 2)
  })
  MeshRenderer.setCylinder(e)
  if (collider) MeshCollider.setCylinder(e)
  Material.setPbrMaterial(e, mat)
  return e
}

export function buildFloor() {
  // Solid raised circular platform (a drum from the ground up to FLOOR_TOP), as large as the plot allows
  disc(RADIUS, FLOOR_TOP / 2, FLOOR_TOP, steel, true)

  // Flat markings on top, outermost first. Each sits slightly above the last so they never flicker;
  // a coloured disc with a slightly smaller steel disc on top leaves a visible ring.
  const rings: [number, Pbr][] = [
    [RADIUS, hazard], // hazard-yellow rim
    [RADIUS - 0.8, steel],
    [25.0, warn], // glowing ring marking the boss's attack reach (~25m)
    [24.3, steel],
    [16.06, seam], // panel seams
    [15.94, steel],
    [8.06, seam],
    [7.94, steel]
  ]
  rings.forEach(([r, mat], i) => disc(r, FLOOR_TOP + 0.004 * (i + 1), 0.01, mat))
}
