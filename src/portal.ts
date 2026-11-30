import {
  engine,
  Entity,
  Transform,
  MeshRenderer,
  Material,
  MaterialTransparencyMode,
  TextureWrapMode,
  Tween,
  TweenSequence,
  TweenLoop,
  EasingFunction,
  LightSource
} from '@dcl/sdk/ecs'
import { Vector3, Vector2, Quaternion, Color3, Color4 } from '@dcl/sdk/math'
import { CENTER, FLOOR_TOP, PLATFORM_RADIUS } from './floor'

// The portal: the pool of deep violet energy round the raised platform, from its edge out to the
// wall. Anyone who falls in is sent back to the lab (respawn.ts). It is built in layers down the
// 3.5 m between the platform's top and the ground, and every layer moves its own way, so it reads
// as deep water with light moving in it. Everything turns the same way round:
//   the abyss      a spiral of violet light at the bottom, turning fastest (a whirlpool)
//   two depths     webs of light (caustics), turning opposite ways, drifting, rising and falling
//   the surface    rolling ripples in tiles that rise and fall in waves running out from the
//                  platform to the wall; a second, fainter ripple layer turning the other way
//   ripples        rings spreading here and there, and a splash where someone falls in (splash())
//   glow           violet lights under the surface, lighting the platform's side and the wall
// Every layer is laid flat and hangs from two parents: one rising and falling (a move tween), one
// turning about the vertical (a rotation tween). An entity has only one tween, and a rotation tween
// takes over its whole rotation, which is why they are separate. The layers are squares the size of
// the plot: the platform covers their middle and the wall their corners, so the ring between shows.
// Textures: tools/portal_textures.py.

const TEX = 'assets/textures/portal/'
/** How fast everything in the portal moves (1: as tuned below; 0.5: half that). */
const PACE = 0.5
const SIZE = 128
const SURFACE = FLOOR_TOP - 0.45 // the water's surface, just under the platform's top
const R_IN = PLATFORM_RADIUS
const R_OUT = SIZE / 2

// the surface's swell: how high it lifts either way, and how long one rise and fall takes
const WAVE_HEIGHT = 0.16
const WAVE_TIME = 2600 / PACE // ms

function tex(file: string, tiles = 1, wrap = TextureWrapMode.TWM_REPEAT, offset = Vector2.Zero()) {
  return Material.Texture.Common({ src: TEX + file, wrapMode: wrap, tiling: Vector2.create(tiles, tiles), offset })
}

// ---- tweens that start later: each starts on its own beat (different phases)
const later: { at: number; go: () => void }[] = []
let clock = 0 // ms
function laterSystem(dt: number) {
  clock += dt * 1000
  for (let i = later.length - 1; i >= 0; i--) {
    if (clock < later[i].at) continue
    later[i].go()
    later.splice(i, 1)
  }
}

/** Rise and fall by `height` either way every `ms`, starting `delay` ms from now. */
function bob(e: Entity, y: number, height: number, ms: number, delay: number) {
  later.push({
    at: clock + delay,
    go: () => {
      Tween.setMove(e, Vector3.create(Transform.get(e).position.x, y - height, Transform.get(e).position.z), Vector3.create(Transform.get(e).position.x, y + height, Transform.get(e).position.z), ms, EasingFunction.EF_EASESINE)
      TweenSequence.create(e, { sequence: [], loop: TweenLoop.TL_YOYO })
    }
  })
}

/**
 * A place for a layer to hang: rising and falling (`height` either way, every `bobMs`, starting
 * after `delay`), and turning (`spin` degrees a second; negative is the other way).
 */
function mount(y: number, spin: number, height: number, bobMs: number, delay: number) {
  const riser = engine.addEntity()
  Transform.create(riser, { position: Vector3.create(CENTER, y, CENTER) })
  if (height > 0) bob(riser, y, height, bobMs / PACE, delay / PACE)
  const turner = engine.addEntity()
  Transform.create(turner, { parent: riser })
  Tween.setRotateContinuous(turner, Quaternion.fromEulerDegrees(0, spin >= 0 ? 1 : -1, 0), Math.abs(spin) * PACE)
  return turner
}

type Look = { tint: [number, number, number, number]; glow: number; shiny?: boolean }
function look(e: Entity, texture: ReturnType<typeof tex>, l: Look) {
  Material.setPbrMaterial(e, {
    texture,
    albedoColor: Color4.create(l.tint[0], l.tint[1], l.tint[2], l.tint[3]),
    emissiveColor: Color3.create(l.tint[0], l.tint[1], l.tint[2]),
    emissiveIntensity: l.glow,
    metallic: l.shiny ? 0.4 : 0,
    roughness: l.shiny ? 0.12 : 1,
    castShadows: false,
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
  })
}

/** A flat square under `parent`, centred on it. */
function flat(parent: Entity, size: number, x = 0, z = 0) {
  const e = engine.addEntity()
  Transform.create(e, { parent, position: Vector3.create(x, 0, z), rotation: Quaternion.fromEulerDegrees(90, 0, 0), scale: Vector3.create(size, size, 1) })
  MeshRenderer.setPlane(e)
  return e
}

/** A see-through layer of moving light: turning, rising and falling, its texture drifting across it. */
function drifting(y: number, file: string, tiles: number, l: Look, drift: [number, number], spin: number, height: number, bobMs: number) {
  const e = flat(mount(y, spin, height, bobMs, Math.random() * bobMs), SIZE)
  look(e, tex(file, tiles), l)
  const len = Math.hypot(drift[0], drift[1])
  Tween.setTextureMoveContinuous(e, Vector2.create(drift[0] / len, drift[1] / len), len * PACE)
}

// ---- rings spreading across the surface
type Ripple = { e: Entity; startAt: number; started: boolean }
const ripples: Ripple[] = []
const RIPPLE_TIME = 3200 / PACE // ms for one to spread out
const ABOVE_WAVES = SURFACE + WAVE_HEIGHT + 0.06

function ringAt(x: number, z: number, parent?: Entity) {
  const e = engine.addEntity()
  Transform.create(e, {
    parent,
    position: parent ? Vector3.create(x - CENTER, 0, z - CENTER) : Vector3.create(x, ABOVE_WAVES, z),
    rotation: Quaternion.fromEulerDegrees(90, 0, 0),
    scale: Vector3.Zero()
  })
  MeshRenderer.setPlane(e)
  look(e, tex('ring.png', 1, TextureWrapMode.TWM_CLAMP), { tint: [0.6, 0.3, 1, 0.9], glow: 1.6 })
  return e
}

/** A random spot on the pool, between the platform and the wall. */
function onThePool() {
  const a = Math.random() * Math.PI * 2
  const r = R_IN + 4 + Math.random() * (R_OUT - R_IN - 8)
  return [CENTER + r * Math.cos(a), CENTER + r * Math.sin(a)]
}

function rippleSystem() {
  for (const r of ripples) {
    if (r.started || clock < r.startAt) continue
    r.started = true // spreads out, then starts again, forever, each on its own beat
    Tween.setScale(r.e, Vector3.create(1, 1, 1), Vector3.create(14, 14, 1), RIPPLE_TIME, EasingFunction.EF_EASEOUTQUAD)
    TweenSequence.create(r.e, { sequence: [], loop: TweenLoop.TL_RESTART })
  }
}

// a splash: a quick bright ring where someone fell in, gone once it has spread
let splashes: { e: Entity; until: number }[] = []
function splashSystem() {
  splashes = splashes.filter((s) => {
    if (clock < s.until) return true
    engine.removeEntity(s.e)
    return false
  })
}

/** Somebody fell in here: a ripple spreads out from the spot. */
export function splash(at: Vector3) {
  const e = ringAt(at.x, at.z)
  Tween.setScale(e, Vector3.create(1.5, 1.5, 1), Vector3.create(22, 22, 1), 1800, EasingFunction.EF_EASEOUTQUAD)
  splashes.push({ e, until: clock + 1800 })
}

export function buildPortal() {
  engine.addSystem(laterSystem)

  // the abyss: a whirlpool of light at the bottom, turning fastest
  const abyss = flat(mount(0.25, 11, 0, 0, 0), SIZE)
  const vortex = tex('vortex.png', 1, TextureWrapMode.TWM_CLAMP)
  Material.setPbrMaterial(abyss, {
    texture: vortex,
    emissiveTexture: vortex,
    albedoColor: Color4.create(0.45, 0.2, 0.7, 1),
    emissiveColor: Color3.create(0.55, 0.15, 1),
    emissiveIntensity: 0.9,
    metallic: 0,
    roughness: 1,
    castShadows: false
  })

  // the depths: two webs of light, turning opposite ways, drifting, slowly rising and falling
  drifting(1.3, 'caustic.png', 9, { tint: [0.4, 0.08, 0.9, 0.55], glow: 1.6 }, [0.012, 0.007], 7, 0.35, 3400)
  drifting(2.4, 'caustic.png', 6, { tint: [0.55, 0.12, 0.95, 0.4], glow: 1.3 }, [0.009, 0.006], 5, 0.25, 2700)

  // the surface: two whole sheets of ripples (no tiles, so no seams), each rising and falling
  // out of step with the other, so the swells seem to roll as they cross
  drifting(SURFACE, 'ripple.png', 14, { tint: [0.42, 0.15, 0.85, 0.75], glow: 0.55, shiny: true }, [0.006, 0.004], 3, WAVE_HEIGHT, 1300)
  drifting(SURFACE + 0.05, 'ripple.png', 9, { tint: [0.35, 0.1, 0.75, 0.45], glow: 0.45, shiny: true }, [0.005, 0.003], 4, WAVE_HEIGHT, 960)

  // ripples spreading here and there, each starting at its own moment, turning with the surface
  const ringTurner = mount(ABOVE_WAVES, 3, 0, 0, 0)
  for (let i = 0; i < 12; i++) {
    const [x, z] = onThePool()
    ripples.push({ e: ringAt(x, z, ringTurner), startAt: i * (RIPPLE_TIME / 12) + Math.random() * 200, started: false })
  }
  engine.addSystem(rippleSystem)
  engine.addSystem(splashSystem)

  // violet light from under the water, round the pool
  const rMid = (R_IN + R_OUT) / 2
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI * 2) / 3 + 0.4
    const light = engine.addEntity()
    Transform.create(light, { position: Vector3.create(CENTER + rMid * Math.cos(a), 1.6, CENTER + rMid * Math.sin(a)) })
    LightSource.create(light, { type: LightSource.Type.Point({}), color: Color3.create(0.45, 0.1, 1), intensity: 60000, range: 38 })
  }
  return abyss
}
