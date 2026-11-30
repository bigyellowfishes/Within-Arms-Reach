import { engine, Entity, Transform, GltfContainer, MeshRenderer, Material, LightSource, ColliderLayer, MaterialTransparencyMode } from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, Color4 } from '@dcl/sdk/math'
import { CENTER, FLOOR_TOP, PLATFORM_RADIUS } from './floor'
import { playSound } from './sound'
import { WRECK } from './config'

// ============================================================================================
// The arm's death. When it is beaten, every player's scene plays this (the server has no screen
// and never runs it):
//
//   0 s to WRECK.blastAt   a chain of explosions runs down the arm, from the hand to the turret,
//                          while it slumps
//   WRECK.blastAt          one massive blast: a white flash, a fireball, a shockwave across the
//                          platform and a column of smoke. The arm comes apart: its sections, the
//                          hand and its cores, chunks of plating and embers all fly outward
//   after that             two smaller blasts in the wreckage. Pieces that fly past the edge of
//                          the platform fall into the portal and are swallowed; the rest crash
//                          onto the platform and stay there
//
// The base stays bolted to the platform as a burnt stump. A new round clears it all away and the
// arm is put back together (restoreArm). The scatter is random, so each player sees the pieces
// land a little differently; nothing here affects the game.
// ============================================================================================

/** One piece of the arm as boss.ts built it: its entity and the model it shows. */
export type Piece = { entity: Entity; src: string; kind: 'base' | 'part' | 'core' }

type Pose = { pos: Vector3; rot: Quaternion; scale: Vector3 }

/** Where an entity really is, following its parents up to the scene. */
function worldPose(e: Entity): Pose {
  const t = Transform.getOrNull(e)
  if (!t) return { pos: Vector3.Zero(), rot: Quaternion.Identity(), scale: Vector3.One() }
  const local = { pos: t.position, rot: t.rotation, scale: t.scale }
  if (!t.parent || t.parent === engine.RootEntity) return local
  const p = worldPose(t.parent)
  const scaled = Vector3.create(local.pos.x * p.scale.x, local.pos.y * p.scale.y, local.pos.z * p.scale.z)
  return {
    pos: Vector3.add(p.pos, Vector3.rotate(scaled, p.rot)),
    rot: Quaternion.multiply(p.rot, local.rot),
    scale: Vector3.create(p.scale.x * local.scale.x, p.scale.y * local.scale.y, p.scale.z * local.scale.z)
  }
}

const rand = (a: number, b: number) => a + Math.random() * (b - a)
const radial = (p: Vector3) => Math.hypot(p.x - CENTER, p.z - CENTER)

// ------------------------------------------------------------------ fire, flash and smoke
type Fx = { e: Entity; age: number; life: number; s0: number; s1: number; color: Color3; alpha: number; glow: number; rise: number; flat: boolean }
const fxs: Fx[] = []

function fx(at: Vector3, s0: number, s1: number, life: number, color: Color3, alpha: number, glow: number, opts: { rise?: number; flat?: boolean } = {}) {
  const e = engine.addEntity()
  Transform.create(e, { position: at, scale: Vector3.create(s0, opts.flat ? 0.4 : s0, s0) })
  if (opts.flat) MeshRenderer.setCylinder(e)
  else MeshRenderer.setSphere(e)
  fxs.push({ e, age: 0, life, s0, s1, color, alpha, glow, rise: opts.rise ?? 0, flat: !!opts.flat })
  paintFx(fxs[fxs.length - 1], 0)
}

function paintFx(f: Fx, k: number) {
  const fade = Math.pow(1 - k, 1.4)
  Material.setPbrMaterial(f.e, {
    albedoColor: Color4.create(f.color.r, f.color.g, f.color.b, f.alpha * fade),
    emissiveColor: f.color,
    emissiveIntensity: f.glow * fade,
    metallic: 0,
    roughness: 1,
    castShadows: false,
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
  })
}

const WHITE = Color3.create(1, 0.95, 0.85)
const FIRE = Color3.create(1, 0.45, 0.08)
const DEEP = Color3.create(0.9, 0.18, 0.04)
const SMOKE = Color3.create(0.08, 0.08, 0.09)
const VOID = Color3.create(0.55, 0.3, 1) // the portal swallowing something

/** An explosion of a given size (metres across) somewhere: fireball, core flash, sparks and its sound. */
function boom(at: Vector3, size: number, sparks: number, pitch: number) {
  fx(at, size * 0.2, size, 0.9, FIRE, 0.95, 6)
  fx(at, size * 0.1, size * 0.55, 0.35, WHITE, 1, 12)
  fx(Vector3.add(at, Vector3.create(0, size * 0.2, 0)), size * 0.4, size * 1.3, 3, SMOKE, 0.55, 0, { rise: 2 })
  for (let k = 0; k < sparks; k++) ember(at, size * 0.9)
  flash(at, size * 120000)
  playSound('explosion', { at, pitch, volume: 1 })
}

// one light, moved to the latest blast, that flares and dies away
let lamp: Entity | undefined
let lampPower = 0
function flash(at: Vector3, power: number) {
  if (!lamp) {
    lamp = engine.addEntity()
    Transform.create(lamp, { position: at })
    LightSource.create(lamp, { color: Color3.create(1, 0.55, 0.2), intensity: 0, range: 200, shadow: false, type: LightSource.Type.Point({}) })
  }
  Transform.getMutable(lamp).position = at
  lampPower = Math.max(lampPower * 0.5, power)
}

// ------------------------------------------------------------------ the pieces that fly
type Bit = {
  e: Entity
  pos: Vector3
  vel: Vector3
  rot: Quaternion
  spin: Vector3 // degrees a second about each axis
  scale: Vector3
  /** How far its pivot sits above the platform when it lies there. */
  rest: number
  state: 'fly' | 'rest' | 'sink'
  t: number
  /** Embers burn out; chunks and arm pieces last until the next round. */
  life: number
}
const bits: Bit[] = []

function launch(e: Entity, pose: Pose, vel: Vector3, spin: number, rest: number, life = Infinity) {
  Transform.createOrReplace(e, { position: pose.pos, rotation: pose.rot, scale: pose.scale })
  bits.push({ e, pos: pose.pos, vel, rot: pose.rot, spin: Vector3.create(rand(-spin, spin), rand(-spin, spin), rand(-spin, spin)), scale: pose.scale, rest, state: 'fly', t: 0, life })
}

/** Outward from the middle of the arena (and a little up), at speed. */
function outward(from: Vector3, speed: number, up: number) {
  let dx = from.x - CENTER
  let dz = from.z - CENTER
  const d = Math.hypot(dx, dz)
  if (d < 1) {
    const a = Math.random() * Math.PI * 2
    dx = Math.cos(a)
    dz = Math.sin(a)
  } else {
    // spread round a little, so the pieces fan out rather than following one line
    const a = Math.atan2(dz, dx) + rand(-0.6, 0.6)
    dx = Math.cos(a)
    dz = Math.sin(a)
  }
  return Vector3.create(dx * speed, up, dz * speed)
}

const STEEL = { albedoColor: Color4.create(0.13, 0.13, 0.14, 1), metallic: 0.85, roughness: 0.6 }
const HOT = { albedoColor: Color4.create(0.25, 0.08, 0.02, 1), emissiveColor: Color3.create(1, 0.35, 0.05), emissiveIntensity: 3, metallic: 0.6, roughness: 0.7 }

function chunk(at: Vector3) {
  const e = engine.addEntity()
  const s = rand(0.5, 2.4)
  const scale = Vector3.create(s * rand(0.6, 1.6), s * rand(0.3, 0.9), s * rand(0.6, 1.6))
  MeshRenderer.setBox(e)
  Material.setPbrMaterial(e, Math.random() < 0.3 ? HOT : STEEL)
  const start = Vector3.add(at, Vector3.create(rand(-4, 4), rand(-4, 4), rand(-4, 4)))
  launch(e, { pos: start, rot: Quaternion.fromEulerDegrees(rand(0, 360), rand(0, 360), rand(0, 360)), scale }, outward(start, rand(WRECK.chunkSpeed * 0.4, WRECK.chunkSpeed), rand(4, 22)), 400, scale.y / 2)
}

const EMBER = { albedoColor: Color4.create(1, 0.6, 0.15, 1), emissiveColor: Color3.create(1, 0.5, 0.1), emissiveIntensity: 8, metallic: 0, roughness: 1, castShadows: false }

function ember(at: Vector3, speed: number) {
  const e = engine.addEntity()
  const s = rand(0.25, 0.7)
  MeshRenderer.setSphere(e)
  Material.setPbrMaterial(e, EMBER)
  const dir = Vector3.normalize(Vector3.create(rand(-1, 1), rand(-0.2, 1.2), rand(-1, 1)))
  launch(e, { pos: at, rot: Quaternion.Identity(), scale: Vector3.create(s, s, s) }, Vector3.scale(dir, rand(speed * 0.4, speed)), 0, s / 2, rand(1.5, 3.5))
}

// ------------------------------------------------------------------ the sequence
type Hooks = { hide: () => void; show: () => void }
let hooks: Hooks | undefined
let pieces: Piece[] = []
let t = -1 // seconds since the arm was beaten; -1: nothing is happening
let next = 0 // the next step of the timeline to run
let lastSwallow = 0

/** The arm has just been beaten (live: this player saw it happen, rather than arriving after). */
export function wreckArm(armPieces: Piece[], h: Hooks, live: boolean) {
  clearWreck()
  pieces = armPieces
  hooks = h
  if (!live) {
    h.hide() // arrived after the fight: the arm is already in pieces, at the bottom of the portal
    return
  }
  t = 0
  next = 0
}

/** A new round: the wreckage goes and the arm is whole again. */
export function restoreArm() {
  clearWreck()
  hooks?.show()
}

function clearWreck() {
  for (const f of fxs) engine.removeEntity(f.e)
  fxs.length = 0
  for (const b of bits) engine.removeEntity(b.e)
  bits.length = 0
  lampPower = 0
  if (lamp) LightSource.getMutable(lamp).intensity = 0
  t = -1
}

/** The arm's sections, hand first, back to the turret. */
function chain() {
  return pieces.filter((p) => p.kind === 'part').reverse()
}

function bigBlast() {
  const parts = pieces.filter((p) => p.kind !== 'base')
  const poses = parts.map((p) => worldPose(p.entity))
  // the middle of the arm, where the blast is centred
  const mid = poses.length ? Vector3.scale(poses.reduce((a, p) => Vector3.add(a, p.pos), Vector3.Zero()), 1 / poses.length) : Vector3.create(CENTER, FLOOR_TOP + 25, CENTER)
  const S = WRECK.size

  hooks?.hide()
  // the arm itself comes apart: every section and core becomes a loose piece
  parts.forEach((p, i) => {
    const e = engine.addEntity()
    GltfContainer.create(e, { src: p.src, visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
    const heavy = p.kind === 'part'
    launch(e, poses[i], outward(poses[i].pos, heavy ? rand(WRECK.partSpeed * 0.6, WRECK.partSpeed) : rand(10, 20), heavy ? rand(6, 16) : rand(10, 24)), heavy ? 70 : 300, heavy ? 1.5 : 0.6)
  })
  for (let k = 0; k < WRECK.chunks; k++) chunk(mid)
  for (let k = 0; k < WRECK.embers; k++) ember(mid, 30)

  // the blast
  fx(mid, S * 0.1, S, 0.4, WHITE, 0.95, 14) // the flash
  fx(mid, S * 0.15, S * 0.7, 1.8, FIRE, 0.95, 7) // the fireball
  fx(Vector3.add(mid, Vector3.create(0, -S * 0.08, 0)), S * 0.1, S * 0.5, 1.4, DEEP, 0.9, 5)
  fx(Vector3.create(CENTER, FLOOR_TOP + 0.6, CENTER), 6, PLATFORM_RADIUS * 3.6, 1.3, FIRE, 0.7, 6, { flat: true }) // the shockwave across the platform
  fx(Vector3.add(mid, Vector3.create(0, S * 0.15, 0)), S * 0.3, S * 1.05, 7, SMOKE, 0.6, 0, { rise: 4 }) // the smoke column
  flash(mid, 9000000)
  playSound('explosion', { pitch: 0.5, volume: 1 })
  playSound('explosion', { pitch: 0.68, volume: 1 })
  playSound('explosion', { pitch: 0.85, volume: 1 })
}

function timeline() {
  const steps = chain()
  const gap = WRECK.blastAt / (steps.length + 1)
  // the chain: one explosion per section, hand first
  while (next < steps.length && t >= gap * (next + 0.5)) {
    const p = worldPose(steps[next].entity)
    boom(Vector3.add(p.pos, Vector3.rotate(Vector3.create(0, 4, 0), p.rot)), rand(7, 11), 6, rand(0.9, 1.15))
    next++
  }
  if (next === steps.length && t >= WRECK.blastAt) {
    bigBlast()
    next++
  }
  // aftershocks in the wreckage
  const after = [WRECK.blastAt + 0.7, WRECK.blastAt + 1.5]
  const k = next - steps.length - 1
  if (k >= 0 && k < after.length && t >= after[k]) {
    const flying = bits.filter((b) => b.state !== 'sink' && b.life === Infinity)
    const at = flying.length ? flying[Math.floor(Math.random() * flying.length)].pos : Vector3.create(CENTER, FLOOR_TOP + 20, CENTER)
    boom(at, rand(10, 16), 10, rand(0.75, 0.95))
    next++
  }
}

const GRAVITY = 20
const WALL = 62 // the inside of the arena wall: nothing flies out of the lab

function stepBit(b: Bit, dt: number) {
  b.t += dt
  if (b.state === 'rest') return
  if (b.state === 'sink') {
    // swallowed by the portal: it slips under and shrinks away
    const k = Math.min(1, b.t / 0.8)
    b.pos = Vector3.add(b.pos, Vector3.create(0, -4 * dt, 0))
    const t = Transform.getMutable(b.e)
    t.position = b.pos
    t.scale = Vector3.scale(b.scale, 1 - k)
    if (k >= 1) b.life = 0
    return
  }
  b.vel = Vector3.add(b.vel, Vector3.create(0, -GRAVITY * dt, 0))
  b.pos = Vector3.add(b.pos, Vector3.scale(b.vel, dt))
  b.rot = Quaternion.multiply(b.rot, Quaternion.fromEulerDegrees(b.spin.x * dt, b.spin.y * dt, b.spin.z * dt))
  const r = radial(b.pos)
  if (r > WALL) {
    // off the arena wall, back towards the middle
    const nx = (b.pos.x - CENTER) / r
    const nz = (b.pos.z - CENTER) / r
    const out = b.vel.x * nx + b.vel.z * nz
    if (out > 0) b.vel = Vector3.create(b.vel.x - 1.4 * out * nx, b.vel.y, b.vel.z - 1.4 * out * nz)
  }
  if (r <= PLATFORM_RADIUS && b.pos.y <= FLOOR_TOP + b.rest) {
    // onto the platform: a heavy bounce, then it lies there
    b.pos = Vector3.create(b.pos.x, FLOOR_TOP + b.rest, b.pos.z)
    if (b.vel.y < -5) {
      b.vel = Vector3.create(b.vel.x * 0.5, -b.vel.y * 0.3, b.vel.z * 0.5)
      b.spin = Vector3.scale(b.spin, 0.4)
    } else {
      b.state = 'rest'
      b.t = 0
    }
  } else if (r > PLATFORM_RADIUS && b.pos.y < FLOOR_TOP - 0.6) {
    // past the edge and into the portal
    b.state = 'sink'
    b.t = 0
    if (b.life === Infinity && b.scale.x > 0.5) {
      fx(b.pos, 2, 9, 0.6, VOID, 0.8, 8)
      if (t - lastSwallow > 0.4) {
        playSound('portal', { at: b.pos, volume: 0.7 })
        lastSwallow = t
      }
    }
  }
  const tr = Transform.getMutable(b.e)
  tr.position = b.pos
  tr.rotation = b.rot
}

function wreckSystem(dt: number) {
  if (t < 0 && !bits.length && !fxs.length) return
  if (t >= 0) {
    t += dt
    timeline()
  }
  for (let i = fxs.length - 1; i >= 0; i--) {
    const f = fxs[i]
    f.age += dt
    const k = f.age / f.life
    if (k >= 1) {
      engine.removeEntity(f.e)
      fxs.splice(i, 1)
      continue
    }
    const s = f.s0 + (f.s1 - f.s0) * (1 - Math.pow(1 - k, 3)) // fast, then slowing
    const tr = Transform.getMutable(f.e)
    tr.scale = Vector3.create(s, f.flat ? 0.4 : s, s)
    if (f.rise) tr.position = Vector3.add(tr.position, Vector3.create(0, f.rise * dt, 0))
    paintFx(f, k)
  }
  for (let i = bits.length - 1; i >= 0; i--) {
    const b = bits[i]
    stepBit(b, dt)
    if (b.life !== Infinity && b.state !== 'sink') {
      // embers burn down to nothing
      const k = Math.min(1, b.t / b.life)
      Transform.getMutable(b.e).scale = Vector3.scale(b.scale, 1 - k)
      if (k >= 1) b.life = 0
    }
    if (b.life <= 0) {
      engine.removeEntity(b.e)
      bits.splice(i, 1)
    }
  }
  if (lamp) {
    lampPower *= Math.exp(-dt * 2.2)
    LightSource.getMutable(lamp).intensity = lampPower < 1000 ? 0 : lampPower
  }
}

export function setupWreck() {
  engine.addSystem(wreckSystem)
}
