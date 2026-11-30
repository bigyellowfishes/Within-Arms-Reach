import {
  engine,
  Entity,
  Transform,
  MeshRenderer,
  Material,
  MaterialTransparencyMode,
  Billboard,
  BillboardMode,
  Tween,
  TweenSequence,
  TweenLoop,
  EasingFunction,
  inputSystem,
  InputAction,
  PointerEventType,
  raycastSystem,
  RaycastQueryType,
  ColliderLayer,
  Physics
} from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, Color4 } from '@dcl/sdk/math'
import { room } from './messages'
import { myId, isHeadless } from './sync'
import { JUMP_PAD } from './config'
import { playSound } from './sound'

// Jump pads. Every player carries a few (JUMP_PAD.charges), and gets one back every
// JUMP_PAD.recharge seconds. Press 1 (or PAD on a phone) to throw one where you are looking:
// it arcs out and lands on the first floor it meets, then glows there for JUMP_PAD.lifetime
// seconds. Anyone who steps on it is thrown up into the air (Physics.applyImpulseToPlayer).
// Each player has one pad down at a time: throwing another takes the old one away. The server
// passes every pad on to everyone (the 'pad' and 'padBy' messages), so anyone can use anyone's.

type Pad = { root: Entity; at: Vector3; until: number }
const pads = new Map<string, Pad>() // by the address of whoever threw it
type Flight = { disc: Entity; from: Vector3; to: Vector3; t: number; time: number }
let flight: Flight | undefined
let charges: number = JUMP_PAD.charges
let rechargeIn = 0
let bounceWait = 0 // a moment after a launch before the same pad can launch again
let clock = 0
let wantThrow = false // the on-screen PAD button was tapped
let failedAt = -99 // when a throw last found nowhere to land (for the HUD)

const COLOR: [number, number, number] = [0.2, 1, 0.85]
const RING_TEX = Material.Texture.Common({ src: 'assets/textures/pickup_ring.png' })
const SHAFT_TEX = Material.Texture.Common({ src: 'assets/textures/pickup_shaft.png' })

function glow(strength: number, alpha: number, tex?: typeof RING_TEX) {
  return {
    texture: tex,
    emissiveTexture: tex,
    albedoColor: Color4.create(COLOR[0], COLOR[1], COLOR[2], alpha),
    emissiveColor: Color3.create(COLOR[0], COLOR[1], COLOR[2]),
    emissiveIntensity: strength,
    metallic: 0,
    roughness: 1,
    castShadows: false,
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
  }
}

/** For the HUD: pads in hand, the most there can be, how far the next one is along (0 to 1), and whether a throw just failed. */
export function jumpPadHud() {
  return {
    charges,
    max: JUMP_PAD.charges,
    refill: charges >= JUMP_PAD.charges ? 1 : 1 - rechargeIn / JUMP_PAD.recharge,
    nowhere: clock - failedAt < 1.5
  }
}

/** The on-screen PAD button (phones). */
export function throwJumpPad() {
  wantThrow = true
}

/** The small disc that flies through the air. */
function makeDisc(at: Vector3) {
  const disc = engine.addEntity()
  Transform.create(disc, { position: at, scale: Vector3.create(0.35, 0.1, 0.35) }) // a cylinder of radius 1: 0.7 m across
  MeshRenderer.setCylinder(disc, 1, 1)
  Material.setPbrMaterial(disc, glow(3, 1))
  return disc
}

/** A pad on the floor: a glowing disc, a ring that pulses, and a column of light over it. */
function placePad(owner: string, at: Vector3) {
  removePad(owner)
  const root = engine.addEntity()
  Transform.create(root, { position: at })
  const base = engine.addEntity()
  Transform.create(base, { parent: root, position: Vector3.create(0, 0.04, 0), scale: Vector3.create(JUMP_PAD.radius, 0.08, JUMP_PAD.radius) }) // radius 1 scaled: as wide as the spot that launches
  MeshRenderer.setCylinder(base, 1, 1)
  Material.setPbrMaterial(base, { albedoColor: Color4.create(0.05, 0.08, 0.09, 1), emissiveColor: Color3.create(COLOR[0], COLOR[1], COLOR[2]), emissiveIntensity: 0.6, metallic: 0.6, roughness: 0.4 })
  const ring = engine.addEntity()
  const size = JUMP_PAD.radius * 2.4
  Transform.create(ring, { parent: root, position: Vector3.create(0, 0.1, 0), rotation: Quaternion.fromEulerDegrees(90, 0, 0), scale: Vector3.create(size, size, 1) })
  MeshRenderer.setPlane(ring)
  Material.setPbrMaterial(ring, glow(4, 0.95, RING_TEX))
  Tween.setScale(ring, Vector3.create(size * 0.8, size * 0.8, 1), Vector3.create(size * 1.15, size * 1.15, 1), 600, EasingFunction.EF_EASESINE)
  TweenSequence.create(ring, { sequence: [], loop: TweenLoop.TL_YOYO })
  const shaft = engine.addEntity()
  Transform.create(shaft, { parent: root, position: Vector3.create(0, 1.6, 0), scale: Vector3.create(0.9, 3.2, 1) })
  MeshRenderer.setPlane(shaft)
  Billboard.create(shaft, { billboardMode: BillboardMode.BM_Y })
  Material.setPbrMaterial(shaft, glow(2.5, 0.6, SHAFT_TEX))
  pads.set(owner, { root, at, until: clock + JUMP_PAD.lifetime })
  playSound('clamp', { at, volume: 0.5, pitch: 1.6 })
}

function removePad(owner: string) {
  const p = pads.get(owner)
  if (!p) return
  engine.removeEntityWithChildren(p.root)
  pads.delete(owner)
}

let rayEntity: Entity | undefined
function cast(origin: Vector3, direction: Vector3, range: number, done: (hit: { at: Vector3; up: number } | undefined) => void) {
  if (!rayEntity) rayEntity = engine.addEntity()
  Transform.createOrReplace(rayEntity, { position: origin })
  raycastSystem.registerGlobalDirectionRaycast(
    { entity: rayEntity, opts: { direction, maxDistance: range, queryType: RaycastQueryType.RQT_HIT_FIRST, collisionMask: ColliderLayer.CL_PHYSICS, continuous: false } },
    (result) => {
      const hit = result.hits[0]
      if (!hit || !hit.position) return done(undefined)
      done({ at: Vector3.create(hit.position.x, hit.position.y, hit.position.z), up: hit.normalHit ? hit.normalHit.y : 1 })
    }
  )
}

/** Throw a pad where the player is looking: the first floor along that line, or the floor under where it runs out. */
function startThrow() {
  if (flight || charges <= 0) return
  const cam = Transform.getOrNull(engine.CameraEntity)
  const me = Transform.getOrNull(engine.PlayerEntity)
  if (!cam || !me) return
  const dir = Vector3.normalize(Vector3.rotate(Vector3.Forward(), cam.rotation))
  const hand = Vector3.add(me.position, Vector3.create(0, 0.9, 0))
  const land = (to: Vector3) => {
    charges -= 1
    if (rechargeIn <= 0) rechargeIn = JUMP_PAD.recharge
    const time = Math.max(0.25, Math.min(0.9, Vector3.distance(hand, to) / JUMP_PAD.throwSpeed))
    flight = { disc: makeDisc(hand), from: hand, to, t: 0, time }
    playSound('raise', { pitch: 1.4 })
  }
  const nowhere = () => (failedAt = clock)
  cast(cam.position, dir, JUMP_PAD.range, (hit) => {
    if (hit && hit.up > 0.6) return land(hit.at) // it hit a floor
    // a wall, or nothing in range: it drops from just short of there to whatever is below
    const reach = hit ? Math.max(0, Vector3.distance(cam.position, hit.at) - 0.6) : JUMP_PAD.range
    const over = Vector3.add(cam.position, Vector3.scale(dir, reach))
    cast(over, Vector3.Down(), JUMP_PAD.dropSearch, (below) => (below && below.up > 0.6 ? land(below.at) : nowhere()))
  })
}

function flySystem(dt: number) {
  const f = flight
  if (!f) return
  f.t = Math.min(1, f.t + dt / f.time)
  const arc = Math.min(3, Vector3.distance(f.from, f.to) * 0.25) * 4 * f.t * (1 - f.t) // up and over
  const p = Vector3.lerp(f.from, f.to, f.t)
  Transform.getMutable(f.disc).position = Vector3.create(p.x, p.y + arc, p.z)
  if (f.t < 1) return
  engine.removeEntity(f.disc)
  flight = undefined
  const me = myId() ?? 'me'
  placePad(me, f.to)
  void room.send('pad', { x: f.to.x, y: f.to.y, z: f.to.z })
}

function padSystem(dt: number) {
  clock += dt
  bounceWait = Math.max(0, bounceWait - dt)
  // pads in hand come back one at a time
  if (charges < JUMP_PAD.charges) {
    rechargeIn -= dt
    if (rechargeIn <= 0) {
      charges += 1
      rechargeIn = charges < JUMP_PAD.charges ? JUMP_PAD.recharge : 0
    }
  }
  if (inputSystem.isTriggered(InputAction.IA_SECONDARY, PointerEventType.PET_DOWN) || wantThrow) startThrow() // F throws one
  wantThrow = false
  // old pads go
  for (const [owner, p] of [...pads]) if (clock >= p.until) removePad(owner)
  // stepping on one throws you up
  const me = Transform.getOrNull(engine.PlayerEntity)
  if (!me || bounceWait > 0) return
  for (const p of pads.values()) {
    const dy = me.position.y - p.at.y
    if (dy < -0.4 || dy > 1.3) continue
    if (Math.hypot(me.position.x - p.at.x, me.position.z - p.at.z) > JUMP_PAD.radius) continue
    const facing = Vector3.rotate(Vector3.Forward(), me.rotation)
    Physics.applyImpulseToPlayer(Vector3.create(facing.x * JUMP_PAD.push, JUMP_PAD.launch, facing.z * JUMP_PAD.push))
    playSound('power_up', { pitch: 1.7, volume: 0.8 })
    bounceWait = 0.8
    return
  }
}

export function setupJumpPads() {
  if (isHeadless()) return
  engine.addSystem(padSystem)
  engine.addSystem(flySystem)
  room.onMessage('padBy', (m) => {
    const who = String(m.who).toLowerCase()
    if (who === (myId() ?? '')) return // this player's own is already down
    placePad(who, Vector3.create(m.x, m.y, m.z))
  })
}
