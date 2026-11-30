import { engine, Entity, Transform, GltfContainer, Animator, ColliderLayer, MeshCollider, MeshRenderer, Material, MaterialTransparencyMode, LightSource, MainCamera, VirtualCamera, AvatarModifierArea, AvatarModifierType, Physics } from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, Color4 } from '@dcl/sdk/math'
import { FLOOR_TOP, CENTER } from './floor'
import { buildSearchlight, LAMP_OFFSET, updateSearchlight, spottedPlayers, setPursuing, setSearchlightOn } from './searchlight'
import { wreckArm, restoreArm, Piece } from './wreck'
import { canPlace, moveModule, dropModule, allModules, moduleWorldPose, routeCount, getModule, Module, MODEL_FLIP, R_DECK, R_WALL, cancelClimb, strandsNeighbour, spinFloor, spinTime, RING_LEVELS, MAX_LEVEL } from './modules'
import { isHeadless, isLeader, myId, playerPosition, scenePlayers } from './sync'
import { movePlayerTo } from '~system/RestrictedActions'
import { AGGRO, BOSS, CAROUSEL, CLIMB, COLLISION, EVOLVE, GRAB, PLATFORM_MOVES, ROUND, SEARCH, SECOND_HAND, SPECIAL } from './config'
import { sharedNow } from './clock'
import { playSound } from './sound'

// ============================================================================================
// The robotic arm boss, assembled from jointed parts (blender/robot_arm_boss.py exports them to
// assets/models/boss/). Code drives every joint, so the hand can reach any module on the wall:
//
//   base (static) -> turret (yaw) -> upper arm (shoulder pitch) -> forearm sleeve (elbow pitch)
//   -> telescope stages 1-3 (slide out along the arm) -> hand (wrist pitch + finger clips)
//
// Angles are degrees. Pitch is positive leaning forward, toward the turret's +Z.
// ============================================================================================

const PARTS = 'assets/models/boss/'
// rig dimensions in metres (printed by the Blender script as "RIG world metres")
const TURRET_Y = 5
const SHOULDER_Y = 12
const UPPER = 24.8
const FORE = 21.6
const TELE1_BASE = 1.6
const TELE_LEN = 20
const TELE_MAX = 18 // per stage
const HAND_REACH = 22 // wrist to curled fingertips
const SHOULDER_WORLD_Y = FLOOR_TOP + TURRET_Y + SHOULDER_Y

export type ArmPose = { T: number; S: number; E: number; W: number; ext: number }
export type HandClip = 'Idle' | 'Open' | 'Grab' | 'Release' | 'Clench'
const HAND_CLIPS: HandClip[] = ['Idle', 'Open', 'Grab', 'Release', 'Clench']

type Rig = {
  base: Entity
  turret: Entity
  shoulder: Entity
  elbow: Entity
  tele: Entity[]
  wrist: Entity
  hand: Entity
}
let rig: Rig
export let boss: Entity // the base, kept for anything that needs "the boss"
const pieces: Piece[] = [] // every model on the arm, for when it is blown apart (wreck.ts)

// ------------------------------------------------------------------ assembling the rig
function joint(parent: Entity | undefined, position: Vector3) {
  const e = engine.addEntity()
  Transform.create(e, { parent, position })
  return e
}

// ------------------------------------------------------------------ what a shot can hit
// Every piece of the arm is a target. Shots hit the visible meshes (the pointer layer), so the
// weapons can tell from the entity they struck which zone it was: the armoured arm, the hand, or
// a weak spot: one of the glowing cores let into the hand (blender/weapons.py models the core), or
// one of the red eyes and vents modelled into the arm, or the searchlight (EYE_SPOTS). Ten in all.
export type HitZone = 'arm' | 'hand' | 'weak'
const zones = new Map<Entity, HitZone>()

/** Which part of the boss is this entity, if any? A weak spot that is offline counts as plain armour. */
export function bossZone(entity: Entity): HitZone | undefined {
  const zone = zones.get(entity)
  if (zone === 'weak') {
    const i = spotIndex.get(entity)
    if (i !== undefined && spotOffline(i)) return spotBase(i)
  }
  return zone
}

// Cores, in the wrist's own frame: +Y runs along the fingers, the palm faces +Z, the back of the
// hand faces -Z, and the wrist hinge runs along X. The model looks along its own +Z.
const WEAK_SPOTS: { at: Vector3; yaw: number; size: number }[] = [
  { at: Vector3.create(0, 5.0, 1.3), yaw: 0, size: 1.5 }, // the middle of the palm: open to you when it reaches for you
  { at: Vector3.create(0, 6.4, -1.6), yaw: 180, size: 1.3 }, // the back of the hand, behind the knuckles
  { at: Vector3.create(3.05, -0.46, 0), yaw: 90, size: 1.2 }, // either end of the wrist hinge
  { at: Vector3.create(-3.05, -0.46, 0), yaw: -90, size: 1.2 }
]

function buildWeakSpots(wrist: Entity) {
  for (const spot of WEAK_SPOTS) {
    // its shutter: a dark cap that takes the glowing core's place while it is offline
    const shutter = engine.addEntity()
    Transform.create(shutter, { parent: wrist, position: spot.at, scale: Vector3.Zero() })
    MeshRenderer.setSphere(shutter)
    Material.setPbrMaterial(shutter, SHUTTER)
    const e = engine.addEntity()
    Transform.create(e, {
      parent: wrist,
      position: spot.at,
      rotation: Quaternion.fromEulerDegrees(0, spot.yaw, 0),
      scale: Vector3.create(spot.size, spot.size, spot.size)
    })
    if (!isHeadless()) GltfContainer.create(e, {
      src: 'assets/models/weapons/weak_core.gltf',
      visibleMeshesCollisionMask: ColliderLayer.CL_POINTER,
      invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
    })
    zones.set(e, 'weak')
    pieces.push({ entity: e, src: 'assets/models/weapons/weak_core.gltf', kind: 'core' })
    spotIndex.set(e, spotViews.length)
    spotViews.push({ glow: e, shutter, size: Vector3.create(spot.size * 0.8, spot.size * 0.8, spot.size * 0.8), glowSize: Vector3.create(spot.size, spot.size, spot.size), shown: true })
  }
}

// The red sensor eyes and heat vents modelled into the arm (blender/robot_arm_boss.py, the "Eye"
// material) are weak spots too, so that everything glowing red on the arm takes the extra damage.
// The models are one mesh per part, so each glow gets an invisible hit box a little bigger than it,
// placed in its joint's frame. MODEL_FLIP cancels the engine's half turn of the models, so a
// joint's frame is the model's own glTF frame: the positions are read straight from the models.
// BOSS.eyesFlipZ turns them all to the other side, if the turret's eye ever does not count.
// The searchlight's lamp is one too (joint 'lamp'): it is built by this code in the wrist's own
// frame, not modelled, so the flip does not apply to it, and its shutter is a plate over the lens
// only (the light still has to shine).
type EyeSpot = {
  joint: 'turret' | 'elbow' | 'wrist' | 'lamp'
  at: [number, number, number]
  size: [number, number, number]
  shutter?: { at: [number, number, number]; size: [number, number, number] }
  // also a hit box on the other side of the part (Z the other way), sharing this spot's number:
  // the engine's import turns models round, and these eyes' boxes have been found on the wrong
  // side (as the turret's was), so the glow counts whichever side it shows on
  mirror?: boolean
}
const EYE_SPOTS: EyeSpot[] = [
  { joint: 'turret', at: [0, 2.4, 9.0], size: [3.0, 3.0, 1.2] }, // the turret's big eye (on the same side as the arm leans: the -Z side was its back)
  { joint: 'elbow', at: [0, 18.8, -2.8], size: [1.7, 1.7, 0.9], mirror: true }, // the eye at the elbow (under the arm as it reaches)
  { joint: 'wrist', at: [0, 2.3, 2.0], size: [3.6, 2.6, 1.0], mirror: true }, // the sensor cluster on the palm: one big eye, two small
  { joint: 'wrist', at: [4.35, 4.28, 0.55], size: [0.9, 6.2, 0.9], mirror: true }, // the heat vents down each side of the palm
  { joint: 'wrist', at: [-4.35, 4.28, 0.55], size: [0.9, 6.2, 0.9], mirror: true },
  // the searchlight under the hand: the lamp housing and its lens (LAMP_OFFSET in searchlight.ts),
  // which glows red whenever the arm is after someone
  { joint: 'lamp', at: [LAMP_OFFSET.x, LAMP_OFFSET.y + 0.2, LAMP_OFFSET.z], size: [2.6, 2.8, 2.6], shutter: { at: [LAMP_OFFSET.x, LAMP_OFFSET.y + 1.0, LAMP_OFFSET.z], size: [2.4, 0.14, 2.4] } }
]

function buildEyeSpots(joints: { turret: Entity; elbow: Entity; wrist: Entity }) {
  for (const spot of EYE_SPOTS) {
    const z = BOSS.eyesFlipZ && spot.joint !== 'lamp' ? -1 : 1
    const parent = spot.joint === 'lamp' ? joints.wrist : joints[spot.joint]
    const e = engine.addEntity()
    Transform.create(e, {
      parent,
      position: Vector3.create(spot.at[0], spot.at[1], spot.at[2] * z),
      scale: Vector3.create(...spot.size)
    })
    MeshCollider.setBox(e, ColliderLayer.CL_POINTER) // shots only: nobody bumps into it
    zones.set(e, 'weak')
    if (spot.mirror) {
      const back = engine.addEntity()
      Transform.create(back, { parent, position: Vector3.create(spot.at[0], spot.at[1], -spot.at[2] * z), scale: Vector3.create(...spot.size) })
      MeshCollider.setBox(back, ColliderLayer.CL_POINTER)
      zones.set(back, 'weak')
      spotIndex.set(back, spotViews.length) // the same spot: it shuts and comes back with it
    }
    // its shutter: an armour plate that slams over the glow while it is offline
    const shutter = engine.addEntity()
    const plate = spot.shutter ?? { at: spot.at, size: [spot.size[0] * 1.04, spot.size[1] * 1.04, spot.size[2] * 1.04] as [number, number, number] }
    const size = Vector3.create(...plate.size)
    Transform.create(shutter, { parent, position: Vector3.create(plate.at[0], plate.at[1], plate.at[2] * z), scale: Vector3.Zero() })
    MeshRenderer.setBox(shutter)
    Material.setPbrMaterial(shutter, SHUTTER)
    spotIndex.set(e, spotViews.length)
    spotViews.push({ shutter, size, shown: true })
  }
}

// ------------------------------------------------------------------ weak spots burning out
// Each weak spot can take BOSS.spotHealth damage before it overloads and goes offline for
// BOSS.spotOffline seconds: its glow goes dark under a shutter and it counts as plain armour, so
// players have to move round the arm rather than hold one spot. The damage it has taken drains
// away again when it is left alone. The server keeps the count (spotHit) and tells every scene
// which spots are offline (the 'spots' message), so all players see the same ones shut.
// The spots are numbered: the four cores (WEAK_SPOTS) first, then the eyes and vents (EYE_SPOTS).
const SPOT_COUNT = WEAK_SPOTS.length + EYE_SPOTS.length
const SHUTTER = { albedoColor: Color4.create(0.09, 0.09, 0.1, 1), metallic: 0.85, roughness: 0.45 }
type SpotView = { glow?: Entity; glowSize?: Vector3; shutter: Entity; size: Vector3; shown: boolean }
const spotViews: SpotView[] = [] // in the scenes: what each spot looks like
const spotIndex = new Map<Entity, number>() // in the scenes: the entity shots hit, to its number
const spotHeat: number[] = new Array(SPOT_COUNT).fill(0) // on the server: damage taken lately
const spotOff: number[] = new Array(SPOT_COUNT).fill(0) // shared-clock second it comes back online (0: online)
let spotsDirty = true

/** What a spot counts as while it is offline: the hand for the hand's spots, armour for the rest. */
function spotBase(i: number): HitZone {
  if (i < WEAK_SPOTS.length) return 'hand'
  const joint = EYE_SPOTS[i - WEAK_SPOTS.length].joint
  return joint === 'wrist' || joint === 'lamp' ? 'hand' : 'arm'
}

function spotOffline(i: number): boolean {
  return spotOff[i] > sharedNow()
}

/** Which weak spot a shot struck (its number), if it struck one that is online. */
export function weakSpotIndex(entity: Entity): number | undefined {
  const i = spotIndex.get(entity)
  return i === undefined || spotOffline(i) ? undefined : i
}

/** How many weak spots are online right now, of how many. */
export function weakSpotsOnline(): { on: number; of: number } {
  let on = 0
  for (let i = 0; i < SPOT_COUNT; i++) if (!spotOffline(i)) on++
  return { on, of: SPOT_COUNT }
}

/** Server: a player's shots did this much damage to weak spot i. */
export function spotHit(i: number, damage: number) {
  if (!isLeader() || !(i >= 0 && i < SPOT_COUNT) || !(damage > 0) || spotOffline(i)) return
  if (isInvulnerable()) return
  spotHeat[i] += damage
  if (spotHeat[i] >= BOSS.spotHealth) {
    spotHeat[i] = 0
    spotOff[i] = sharedNow() + BOSS.spotOffline
    spotsDirty = true
    console.log('[SERVER] weak spot ' + i + ' overloaded: offline for ' + BOSS.spotOffline + ' s')
  }
}

function resetSpots() {
  spotHeat.fill(0)
  spotOff.fill(0)
  spotsDirty = true
}

/** Server: the damage drains away, and offline spots come back. */
function stepSpots(dt: number) {
  const now = sharedNow()
  for (let i = 0; i < SPOT_COUNT; i++) {
    spotHeat[i] = Math.max(0, spotHeat[i] - BOSS.spotHealth * BOSS.spotDrain * dt)
    if (spotOff[i] && spotOff[i] <= now) {
      spotOff[i] = 0
      spotsDirty = true
    }
  }
}

/** Server: the offline spots as they go out in the 'spots' message: seconds until each is back (0: online). */
export function spotsWire(): string {
  const now = sharedNow()
  return JSON.stringify(spotOff.map((t) => (t > now ? Math.round((t - now) * 10) / 10 : 0)))
}

export function takeSpotsDirty(): boolean {
  const was = spotsDirty
  spotsDirty = false
  return was
}

/** Scene: the server's 'spots' message has arrived. */
export function applySpots(json: string) {
  try {
    const left = JSON.parse(json) as number[]
    if (!Array.isArray(left)) return
    const now = sharedNow()
    for (let i = 0; i < SPOT_COUNT && i < left.length; i++) spotOff[i] = left[i] > 0 ? now + Number(left[i]) : 0
  } catch {
    // a message this scene cannot read: keep what it had
  }
}

/** Scene: show each spot glowing, or shut. */
function showSpots() {
  for (let i = 0; i < spotViews.length; i++) {
    const v = spotViews[i]
    const on = !spotOffline(i)
    if (on === v.shown) continue
    v.shown = on
    Transform.getMutable(v.shutter).scale = on ? Vector3.Zero() : v.size
    if (v.glow && v.glowSize) Transform.getMutable(v.glow).scale = on ? v.glowSize : Vector3.Zero()
    playSound(on ? 'power_up' : 'overheat', { volume: on ? 0.35 : 0.8 })
  }
}

function part(parent: Entity, file: string, solid: boolean) {
  const e = engine.addEntity()
  zones.set(e, file === 'boss_hand.gltf' ? 'hand' : 'arm')
  pieces.push({ entity: e, src: PARTS + file, kind: file === 'boss_base.gltf' ? 'base' : 'part' })
  // parts are turned by MODEL_FLIP about the arm's own axis so their front faces the turret's +Z
  Transform.create(e, { parent, rotation: Quaternion.fromEulerDegrees(0, MODEL_FLIP, 0) })
  if (isHeadless()) return e // the server works the joints but has nothing to show
  GltfContainer.create(e, {
    src: PARTS + file,
    // The visible meshes are what gets clicked and shot (pointer). What players bump into and
    // stand on is the simple invisible shape wrapped round every piece (blender/colliders.py).
    visibleMeshesCollisionMask: ColliderLayer.CL_POINTER,
    invisibleMeshesCollisionMask: solid ? ColliderLayer.CL_PHYSICS : ColliderLayer.CL_NONE
  })
  return e
}

// The hand is solid like the rest of the arm, except while it is busy grabbing (see COLLISION).
let handSolid = COLLISION.hand
function setHandSolid(solid: boolean) {
  if (solid === handSolid || isHeadless()) return
  handSolid = solid
  GltfContainer.getMutable(rig.hand).invisibleMeshesCollisionMask = solid ? ColliderLayer.CL_PHYSICS : ColliderLayer.CL_NONE
}

export function spawnBoss() {
  const base = joint(undefined, Vector3.create(CENTER, FLOOR_TOP, CENTER))
  part(base, 'boss_base.gltf', COLLISION.arm)
  const turret = joint(base, Vector3.create(0, TURRET_Y, 0))
  part(turret, 'boss_turret.gltf', COLLISION.arm)
  const shoulder = joint(turret, Vector3.create(0, SHOULDER_Y, 0))
  part(shoulder, 'boss_upper.gltf', COLLISION.arm)
  const elbow = joint(shoulder, Vector3.create(0, UPPER, 0))
  part(elbow, 'boss_fore.gltf', COLLISION.arm)
  const tele1 = joint(elbow, Vector3.create(0, TELE1_BASE, 0))
  part(tele1, 'boss_tele1.gltf', COLLISION.arm)
  const tele2 = joint(tele1, Vector3.create(0, 0, 0))
  part(tele2, 'boss_tele2.gltf', COLLISION.arm)
  const tele3 = joint(tele2, Vector3.create(0, 0, 0))
  part(tele3, 'boss_tele3.gltf', COLLISION.arm)
  const wrist = joint(tele3, Vector3.create(0, TELE_LEN, 0))
  const hand = part(wrist, 'boss_hand.gltf', COLLISION.hand)
  rig = { base, turret, shoulder, elbow, tele: [tele1, tele2, tele3], wrist, hand }
  boss = base
  applyPose(restPose(0))
  if (isHeadless()) return base // the server steps the arm itself (server.ts) and builds nothing to look at
  Animator.create(hand, {
    states: HAND_CLIPS.map((clip) => ({ clip, playing: clip === 'Idle', loop: clip === 'Idle', shouldReset: true }))
  })
  buildSearchlight(wrist)
  buildWeakSpots(wrist)
  buildEyeSpots({ turret, elbow, wrist })
  buildEvolution(turret, shoulder, elbow)
  engine.addSystem(bossStep)
  return base
}

/** Play one of the hand's finger clips. Idle loops; the others play once and hold. */
export function playHandClip(clip: HandClip) {
  blendClip(rig.hand, clip)
}

// The fingers never jump from one clip to the next: the new one fades in over CLIP_FADE seconds
// while the old one fades out (the clips' weights), for both hands.
const CLIP_FADE = 0.3
const fades = new Map<Entity, { now: HandClip; was?: HandClip; t: number }>()
function blendClip(hand: Entity, clip: HandClip) {
  if (isHeadless()) return
  const f = fades.get(hand) ?? { now: 'Idle' as HandClip, t: 1 }
  if (f.now === clip && f.t >= 1) return
  if (f.was && f.was !== clip) {
    const gone = Animator.getClipOrNull(hand, f.was) // a fade still going: the older clip goes now
    if (gone) {
      gone.playing = false
      gone.weight = 0
    }
  }
  const next = Animator.getClip(hand, clip)
  next.loop = clip === 'Idle'
  next.shouldReset = true
  if (f.now !== clip) next.weight = 0
  next.playing = true
  fades.set(hand, { now: clip, was: f.now === clip ? f.was : f.now, t: 0 })
}
function fadeClips(dt: number) {
  for (const [hand, f] of fades) {
    if (f.t >= 1) continue
    f.t = Math.min(1, f.t + dt / CLIP_FADE)
    const k = f.t * f.t * (3 - 2 * f.t)
    Animator.getClip(hand, f.now).weight = k
    if (!f.was) continue
    const old = Animator.getClip(hand, f.was)
    old.weight = 1 - k
    if (f.t >= 1) old.playing = false
  }
}

let shownT = 0 // the turret's yaw as last drawn (the second hand aims from it)
function applyPose(p: ArmPose) {
  shownT = p.T
  Transform.getMutable(rig.turret).rotation = Quaternion.fromEulerDegrees(0, p.T, 0)
  Transform.getMutable(rig.shoulder).rotation = Quaternion.fromEulerDegrees(p.S, 0, 0)
  Transform.getMutable(rig.elbow).rotation = Quaternion.fromEulerDegrees(p.E, 0, 0)
  Transform.getMutable(rig.wrist).rotation = Quaternion.multiply(Quaternion.fromEulerDegrees(p.W, 0, 0), Quaternion.fromEulerDegrees(0, spinDeg, 0))
  const each = Math.max(0, Math.min(TELE_MAX, p.ext / 3))
  Transform.getMutable(rig.tele[0]).position = Vector3.create(0, TELE1_BASE + each, 0)
  Transform.getMutable(rig.tele[1]).position = Vector3.create(0, each, 0)
  Transform.getMutable(rig.tele[2]).position = Vector3.create(0, each, 0)
}

// ------------------------------------------------------------------ poses
const yawToward = (angleRad: number) => 90 - (angleRad * 180) / Math.PI // turret +Z toward that angle
const SPAWN_ANGLE = 0 // players come out of the starting lab's blast door, on the +X side

// Searching: the searchlight flows smoothly through a chain of random look-points, one every
// SEARCH_STEP seconds. Close points give slow, lingering looks; far ones give fast swings. The
// whole search drifts round the arena so nowhere stays dark for long. The "random" choices are derived
// from the shared clock (clock.ts), so every player sees exactly the same search.
const SEARCH_STEP = SEARCH.step // seconds between look-points the search flows through
const SEARCH_DRIFT = SEARCH.drift // degrees the search centre creeps round the arena per look
const SEARCH_JUMP = SEARCH.jump // spread of each look either side of that centre (degrees)

/** Repeatable 0..1 pseudo-random value for any number (same on every player's machine). */
function hash(n: number) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}

function searchLook(k: number): ArmPose {
  const big = hash(k + 5.3) < 0.35 // about a third of the looks are wild swings
  return {
    T: k * SEARCH_DRIFT + (hash(k) - 0.5) * SEARCH_JUMP * (big ? 1 : 0.35),
    S: -14 + (hash(k + 0.71) - 0.5) * 12, // lean in and out
    E: 80 + (hash(k + 1.13) - 0.5) * 16,
    W: SEARCH.wristMin + (SEARCH.wristMax - SEARCH.wristMin) * hash(k + 0.37), // beam from the top deck down to the ring
    ext: 0
  }
}

/** Catmull-Rom spline: flows through each look without stopping, speeding up for big swings. */
function spline(p0: number, p1: number, p2: number, p3: number, t: number) {
  const t2 = t * t
  const t3 = t2 * t
  return 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (3 * p1 - p0 - 3 * p2 + p3) * t3)
}

function restPose(_t: number): ArmPose {
  const now = sharedNow()
  const k = Math.floor(now / SEARCH_STEP)
  const f = now / SEARCH_STEP - k
  const [a, b, c, d] = [searchLook(k - 1), searchLook(k), searchLook(k + 1), searchLook(k + 2)]
  const s = (key: keyof ArmPose) => spline(a[key], b[key], c[key], d[key], f)
  // a slow, organic sway on top, like something heavy breathing as it looks around
  const sway = Math.sin(now * 0.9) * 1.5 + Math.sin(now * 0.53 + 1.7) * 1.0
  return {
    T: yawToward(SPAWN_ANGLE) + s('T') + sway,
    S: s('S') + sway * 0.4,
    E: s('E'),
    W: s('W') + Math.sin(now * 0.71 + 0.4) * 1.5,
    ext: 0
  }
}

/**
 * Arm pose that puts the curled fingertips at a point on the wall side of the arena.
 * angle: radians around the arena; dist: metres from the centre; y: world height;
 * handDeg: hand direction from straight up (90 = level, pointing outward).
 */
export function reachPose(angle: number, dist: number, y: number, handDeg = 95): ArmPose {
  return { T: yawToward(angle), ...planePose(dist, y - SHOULDER_WORLD_Y, handDeg) }
}

/** The joints that put the fingertips this far out and this far above the shoulder, in the arm's own plane (its own metres). */
function planePose(dist: number, up: number, handDeg = 95): { S: number; E: number; W: number; ext: number } {
  const hd = (handDeg * Math.PI) / 180
  const wx = dist - HAND_REACH * Math.sin(hd) // wrist, in the arm's vertical plane
  const wy = up - HAND_REACH * Math.cos(hd)
  let d = Math.hypot(wx, wy)
  const lf = Math.min(Math.max(d - UPPER * 0.35, FORE), FORE + 3 * TELE_MAX)
  d = Math.min(Math.max(d, 1), UPPER + lf - 0.01)
  const inner = Math.acos(Math.max(-1, Math.min(1, (UPPER * UPPER + lf * lf - d * d) / (2 * UPPER * lf))))
  const alpha = Math.acos(Math.min(1, (UPPER * UPPER + d * d - lf * lf) / (2 * UPPER * d)))
  const phi1 = Math.atan2(wx, wy) - alpha // upper arm, from vertical (elbow raised)
  const phi2 = phi1 + Math.PI - inner // forearm
  const deg = 180 / Math.PI
  return { S: phi1 * deg, E: (phi2 - phi1) * deg, W: handDeg - phi2 * deg, ext: lf - FORE }
}

function lerpPose(a: ArmPose, b: ArmPose, t: number): ArmPose {
  const e = t * t * (3 - 2 * t)
  const dT = ((((b.T - a.T) % 360) + 540) % 360) - 180 // turn the short way round
  return {
    T: a.T + dT * e,
    S: a.S + (b.S - a.S) * e,
    E: a.E + (b.E - a.E) * e,
    W: a.W + (b.W - a.W) * e,
    ext: a.ext + (b.ext - a.ext) * e
  }
}

// ------------------------------------------------------------------ grabbing players and moving platforms
// Two kinds of grab:
//   player: the searchlight caught someone. The arm reaches for them (they can still run), closes its
//           hand, lifts them out over the portal and lets go: they drop in and respawn at the gate.
//   module: every so often while searching, it picks up a platform and puts it somewhere else.
// Hurting it draws it: a player who has done enough damage lately is gone for before anyone the
// light has merely seen, and it will drop a platform it was only reaching for to do so.
// Separately from the arm, the wall rearranges itself all the time (see rearrange()).
const SPOT_REACT = GRAB.spotReact // after a grab, how soon it can go for a player the light has spotted
const MOVE_EVERY_MIN = PLATFORM_MOVES.everyMin // seconds of searching between platform moves (random in this range)
const MOVE_EVERY_MAX = PLATFORM_MOVES.everyMax
const REACH_TIME = GRAB.reachTime
const GRAB_TIME = GRAB.grabTime
const MOVE_TIME = PLATFORM_MOVES.moveTime // carrying a platform to its new spot
const PLAYER_CARRY_TIME = GRAB.playerCarryTime // lifting a player out over the portal
const CATCH_RADIUS = GRAB.catchRadius // a player more than this far from the hand when it closes gets away
const DROP_R = GRAB.dropRadius // the player is let go over this radius: the middle of the portal
const DROP_Y = GRAB.dropHeight // and from this height
const RETURN_TIME = GRAB.returnTime
const GRAB_DIST = R_DECK - 1.5 // fingertips this far from the centre: just in front of the modules
// with the wall at the portal's edge the hand reaches every level, top included
const BOSS_MAX_LEVEL = CLIMB.topLevel

type Phase = 'idle' | 'reach' | 'grab' | 'carry' | 'release' | 'return' | 'down' | 'spin'
type Mode = 'module' | 'player'
let phase: Phase = 'idle'
let mode: Mode = 'module'
let phaseT = 0
let clock = 0
let nextMoveAt = randomMoveDelay()
let target: Module | undefined // module mode
let victim = '' // player mode: their id
let caughtAt = Vector3.Zero() // player mode: where the hand closes, then where they were caught
let lastSeen = Vector3.Zero() // player mode: last known position (if they vanish mid-reach)
let dest = { bay: 0, level: 0 }
let from: ArmPose = restPose(0)
let current: ArmPose = restPose(0)

// What a scene draws is never allowed to jump. The pose it works out can (a phase starting from a
// slightly different place than this scene had it, the server correcting where a grab closes, a
// player arriving mid-move), so the drawn pose follows it closely but smoothly: any jump is turned
// into a quick sweep. The server does not draw, and keeps the exact pose.
// It is a spring (critically damped: it settles without overshooting), so even its speed never
// changes in an instant: whatever the pose does, the arm drawn accelerates into it and eases out.
type Spring = { at: ArmPose; vel: ArmPose }
const KEYS: (keyof ArmPose)[] = ['T', 'S', 'E', 'W', 'ext']
function springTo(sp: Spring, target: ArmPose, dt: number): ArmPose {
  const w = BOSS.poseSmoothing
  let left = Math.min(dt, 0.25)
  while (left > 0) {
    const h = Math.min(left, 1 / 60) // small steps keep it steady when a frame is slow
    left -= h
    for (const k of KEYS) {
      const d = k === 'T' ? ((((target.T - sp.at.T) % 360) + 540) % 360) - 180 : target[k] - sp.at[k] // the turret turns the short way round
      sp.vel[k] += (w * w * d - 2 * w * sp.vel[k]) * h
      sp.at[k] += sp.vel[k] * h
    }
  }
  return sp.at
}
const still = (): ArmPose => ({ T: 0, S: 0, E: 0, W: 0, ext: 0 })
let shown: Spring | undefined
function smoothPose(target: ArmPose, dt: number): ArmPose {
  if (!shown) shown = { at: { ...target }, vel: still() }
  return springTo(shown, target, dt)
}
let carryStep = 0

// ------------------------------------------------------------------ the special attack
// Every SPECIAL.every of its health lost (10%), the arm overloads: it clenches its fist, raises
// it and spins it, and does one of its special attacks (SPECIAL.attacks, taking turns). The
// shuffle: part way through, SPECIAL.share of the wall's movable pieces (80%) tear out and land
// somewhere else, all at once. The carousel: every floor turns round the wall, one after another,
// clockwise and anticlockwise in turn (CAROUSEL; spinFloor in modules.ts). For the shuffle: It follows the same rules as any other move, so the climb
// always stays possible, and nobody standing on a piece has it pulled from under them. If the
// arm is holding someone when a mark is passed, it finishes with them first.
let spinDeg = 0 // the fist's turn about its own axis, on top of the pose
let spinRate = 0 // degrees a second it is turning at
let nextSpecialAt = SPECIAL.every // share of its health lost at which the next one comes
let specialQueued = false
let shuffleQueue: Module[] = [] // the pieces still to try in this attack's shuffle, in random order
let shuffleGoal = 0
let shuffleMoved = 0

type Attack = 'shuffle' | 'carousel'
let attack: Attack = 'shuffle' // the special attack under way (sent to scenes in the boss message's mode while it lasts)
let attacksDone = Math.floor(Math.random() * 2) // which of SPECIAL.attacks comes next
// The carousel: the floors still to turn, in order, and when the next may start (server clock).
// One floor turns at a time. It runs on after the arm's own part of the attack is over.
let carousel: { ring: number; dir: 1 | -1 }[] = []
let carouselNextAt = 0

/** What the hand is busy with: a player, or a platform (the soundscape picks the sound of the carry by it). */
export function grabbing(): 'player' | 'platform' {
  return mode === 'player' ? 'player' : 'platform'
}

/** The arm's pose this frame (its joints' angles and the telescope's reach). */
export function armPose(): ArmPose {
  return current
}

/** Is the arm in the middle of its special attack? */
export function isSpinning(): boolean {
  return phase === 'spin'
}

/** Can the arm be hurt right now? Not for the first SPECIAL.invulnerableTime seconds of a special attack. */
export function isInvulnerable(): boolean {
  return SPECIAL.invulnerable && phase === 'spin' && phaseT < SPECIAL.invulnerableTime
}

/** Server: is the wall still busy with a special attack (a floor to turn, or a piece in the air)? The next one waits for it. */
function wallBusy(): boolean {
  return carousel.length > 0 || allModules().some((m) => m.moving)
}

/** Which special attack is under way, if one is. */
export function specialAttack(): Attack | undefined {
  return phase === 'spin' ? attack : undefined
}

function resetSpecial() {
  nextSpecialAt = SPECIAL.every
  specialQueued = false
  attacksDone = Math.floor(Math.random() * SPECIAL.attacks.length)
  carousel = []
  resetEvolve()
}

/** The pose it strikes for the special attack: fist raised high, the turret turning (faster while it drives the floors round). */
function spinPose(): ArmPose {
  return { T: from.T + phaseT * (attack === 'carousel' ? CAROUSEL.turretTurn : SPECIAL.turretTurn), S: 6, E: 28, W: 8, ext: 6 }
}

/** Server: the carousel begins. Every floor gets its turn, one at a time in a random order, each the other way from the one before. */
function startCarousel() {
  // every floor but the bottom one: that hangs right outside the blast gates (the lab's among
  // them), and turned it would leave walkways across them
  const rings = RING_LEVELS.filter((r) => r > RING_LEVELS[0] && r + 2 <= MAX_LEVEL)
  for (let i = rings.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[rings[i], rings[j]] = [rings[j], rings[i]]
  }
  const first: 1 | -1 = Math.random() < 0.5 ? 1 : -1
  carousel = rings.map((ring, i) => ({ ring, dir: (i % 2 ? -first : first) as 1 | -1 }))
  carouselNextAt = clock + CAROUSEL.startAt
}

/** Server, every frame: when the last floor has landed, the next one turns. Stops if the arm is beaten or the fight ends. */
function stepCarousel() {
  if (!carousel.length) return
  if (!fighting || phase === 'down') {
    carousel = []
    return
  }
  if (clock < carouselNextAt) return
  if (allModules().some((m) => m.moving)) return // a piece still in the arm's hand: the floor waits for it to land
  const f = carousel.shift()!
  const k = spinFloor(f.ring, f.dir, CAROUSEL.turnTime, CAROUSEL.turnMin, CAROUSEL.turnMax)
  console.log(`[SERVER] carousel: floor on ring ${f.ring} turned ${k} bays`)
  carouselNextAt = clock + (k ? spinTime(CAROUSEL.turnTime, k, CAROUSEL.turnMax) + CAROUSEL.gap : 0)
}

// ------------------------------------------------------------------ evolution
// The arm changes twice as it is worn down (EVOLVE). At two thirds of its health left it grows a
// second arm out of the back of its turret, reaching for the other side of the arena. At one
// third left it armours up: from then on only part of every hit gets through, the rest taken by
// the armour. How much armour depends on how the players are doing: the server works out what
// they have been doing a second, and sets it so that, keeping that up, they would still beat
// it with EVOLVE.finishBy of the time that is left (the rest is for the climb to the dropship).
// It is worked out again every EVOLVE.armourEvery seconds, so it eases off as time runs short:
// it is always beatable. The server decides; scenes are told in the 'evolve' message.
const evolve = { stage: 0, armour: 0 }
let evolveDirty = false
let dealtTotal = 0 // damage the players have done this fight, before armour (server)
let armourIn = 0

function resetEvolve() {
  dealtTotal = 0
  if (evolve.stage === 0 && evolve.armour === 0) return
  evolve.stage = 0
  evolve.armour = 0
  evolveDirty = true
}

/** Server: has the arm moved on a stage (or its armour changed) since this was last asked? */
export function takeEvolveDirty(): boolean {
  const was = evolveDirty
  evolveDirty = false
  return was
}

/** Server: the stage and armour, as the 'evolve' message carries them. */
export function evolveWire() {
  return { stage: evolve.stage, armour: Math.round(evolve.armour * 1000) / 1000 }
}

/** For the HUD and the hit numbers: the arm's stage (0, 1 or 2) and the share of every hit its armour takes. */
export function bossEvolution() {
  return { stage: evolve.stage, armour: evolve.armour, since: clock - evolvedAt }
}

/** Server: does the health just lost take it to the next stage? */
function checkEvolve() {
  const left = health.hp / Math.max(1, health.max)
  if (evolve.stage < 1 && left <= EVOLVE.secondArmAt) {
    evolve.stage = 1
    evolveDirty = true
    console.log('[SERVER] the arm evolves: a second arm')
  }
  if (evolve.stage < 2 && left <= EVOLVE.repairAt) {
    // once a fight, at a third left: it repairs itself back up to between half and 60%
    evolve.stage = 2
    const [lo, hi] = EVOLVE.repairTo
    health.hp = Math.max(health.hp, health.max * (lo + Math.random() * (hi - lo)))
    healthDirty = true
    // the special attack marks carry on from where its health now is
    const lost = 1 - health.hp / Math.max(1, health.max)
    nextSpecialAt = (Math.floor(lost / SPECIAL.every + 1e-6) + 1) * SPECIAL.every
    evolveDirty = true
    console.log(`[SERVER] the arm repairs itself to ${Math.round((health.hp / health.max) * 100)}%`)
  }
}

/** Server: armour that still lets the players, hitting as hard as they have been, win in time. */
function workOutArmour() {
  const elapsed = Math.max(20, ROUND.fightTime * (1 - timeShare))
  const timeLeft = ROUND.fightTime * timeShare
  const perSecond = dealtTotal / elapsed
  const needed = health.hp // what is left to do
  const canDo = perSecond * timeLeft * EVOLVE.finishBy // what they would do, at that rate, in the time they have for it
  const armour = canDo > 0 ? 1 - needed / canDo : 0
  evolve.armour = Math.max(0, Math.min(EVOLVE.armourMax, armour))
}

/** Server, every frame: keep the armour fair as the clock runs down. */
function stepArmour(dt: number) {
  if (!EVOLVE.armour || evolve.stage < 2 || !fighting) return
  armourIn -= dt
  if (armourIn > 0) return
  armourIn = EVOLVE.armourEvery
  const was = evolve.armour
  workOutArmour()
  if (Math.abs(evolve.armour - was) >= 0.01) evolveDirty = true
}

// ---- in the scenes: the second arm and the armour
let secondShown: Spring | undefined
type Second = { root: Entity; shoulder: Entity; elbow: Entity; tele: Entity[]; wrist: Entity; hand: Entity; light: Entity }
let second: Second | undefined
let bands: { entity: Entity; radius: number; length: number; phase: number }[] = [] // the repair's light
let shownStage = -1 // the stage this scene shows (-1: not yet told)
let evolvedAt = -99 // when the last stage came (scene clock), for the animation and the HUD
let growT = 99 // seconds into the second arm growing (99: grown, or never)
const REPAIR_SHOW = 3.5 // seconds the repair's light shows for

function buildEvolution(turret: Entity, shoulder: Entity, elbow: Entity) {
  // the second arm: the same parts, mounted on the turret facing the other way
  // mounted behind the first arm's shoulder and a little lower, so the two upper arms never sit
  // inside each other (where they did, they flickered against one another)
  const root = joint(turret, Vector3.create(0, SHOULDER_Y - EVOLVE.secondArmDrop, -EVOLVE.secondArmBack))
  Transform.getMutable(root).rotation = Quaternion.fromEulerDegrees(0, 180, 0)
  Transform.getMutable(root).scale = Vector3.Zero()
  const sh = joint(root, Vector3.Zero())
  part(sh, 'boss_upper.gltf', COLLISION.arm)
  const el = joint(sh, Vector3.create(0, UPPER, 0))
  part(el, 'boss_fore.gltf', COLLISION.arm)
  const t1 = joint(el, Vector3.create(0, TELE1_BASE, 0))
  part(t1, 'boss_tele1.gltf', COLLISION.arm)
  const t2 = joint(t1, Vector3.Zero())
  part(t2, 'boss_tele2.gltf', COLLISION.arm)
  const t3 = joint(t2, Vector3.Zero())
  part(t3, 'boss_tele3.gltf', COLLISION.arm)
  const wr = joint(t3, Vector3.create(0, TELE_LEN, 0))
  const hand = part(wr, 'boss_hand.gltf', COLLISION.hand)
  Animator.create(hand, { states: HAND_CLIPS.map((clip) => ({ clip, playing: clip === 'Idle', loop: clip === 'Idle', shouldReset: true })) })
  // a burst of light where it tears out of the turret
  const light = engine.addEntity()
  Transform.create(light, { parent: turret, position: Vector3.create(0, SHOULDER_Y, -4) })
  LightSource.create(light, { type: LightSource.Type.Point({}), color: Color3.create(1, 0.45, 0.15), intensity: 0, range: 60 })
  second = { root, shoulder: sh, elbow: el, tele: [t1, t2, t3], wrist: wr, hand, light }
  // the repair: bands of amber light that sweep up each length of both arms, over and over,
  // while it heals itself (thin rings just proud of the armour; nothing flashes)
  const bandsOn = (parent: Entity, radius: number, length: number) => {
    for (let k = 0; k < 3; k++) {
      const e = engine.addEntity()
      Transform.create(e, { parent, position: Vector3.Zero(), scale: Vector3.Zero() })
      MeshRenderer.setCylinder(e, 1, 1)
      Material.setPbrMaterial(e, {
        albedoColor: Color4.create(1, 0.7, 0.2, 0.55),
        emissiveColor: Color3.create(1, 0.6, 0.15),
        emissiveIntensity: 4,
        metallic: 0,
        roughness: 1,
        castShadows: false,
        transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
      })
      bands.push({ entity: e, radius, length, phase: k / 3 })
    }
  }
  bandsOn(shoulder, 6.6, UPPER)
  bandsOn(elbow, 5.6, FORE)
  bandsOn(sh, 6.6, UPPER)
  bandsOn(el, 5.6, FORE)
}

/** Scene: the server's 'evolve' message has arrived. */
export function applyEvolve(stage: number, armour: number) {
  if (!(stage >= 0) || !(armour >= 0)) return
  evolve.armour = armour
  if (stage === evolve.stage && shownStage >= 0) return
  const live = shownStage >= 0 && stage > evolve.stage // watched it happen, rather than arriving to find it so
  evolve.stage = stage
  shownStage = stage
  evolvedAt = clock
  if (!second) return
  if (stage >= 1 && live && growT >= 99) {
    growT = 0 // grow it before their eyes
    playSound('power_up', { pitch: 0.45, volume: 1 })
    playSound('explosion', { volume: 0.5, pitch: 0.7 })
  } else if (stage < 1) growT = 99
  if (stage >= 2 && live) {
    playSound('clamp', { volume: 1, pitch: 0.6 })
    playSound('power_up', { pitch: 0.7, volume: 0.8 })
  }
}

const ease = (x: number) => {
  const c = Math.min(1, Math.max(0, x))
  return c * c * (3 - 2 * c)
}

/** Scene, every frame: the second arm (growing, then moving on its own) and the armour. */
function stepEvolution(dt: number) {
  const s = second
  if (!s) return
  // the second arm: tucked away, growing, or out
  const out = evolve.stage >= 1
  if (growT < 99) growT += dt
  const g = out ? (growT < 99 ? growT : EVOLVE.growTime) : 0
  const size = out ? ease(g / (EVOLVE.growTime * 0.4)) * EVOLVE.secondArmSize : 0
  Transform.getMutable(s.root).scale = Vector3.create(size, size, size)
  if (out) {
    const now = sharedNow()
    const idle: ArmPose =
      phase === 'spin'
        ? { T: 0, S: 6, E: 28, W: 8, ext: 6 } // raised with the other one in a special attack
        : // out over the arena toward the far wall, swaying, its fingertips a few metres short of the decks
          { T: 0, S: 25 + Math.sin(now * 0.5) * 4, E: 45 + Math.sin(now * 0.37 + 1) * 6, W: -10 + Math.sin(now * 0.6) * 6, ext: 2 + Math.sin(now * 0.3) * 2 }
    const folded: ArmPose = { T: 0, S: -10, E: 160, W: 90, ext: 0 }
    const attack = growT >= 99 && phase !== 'spin' ? secondHandPose(s, dt) : undefined
    if (!attack) secondYaw += (0 - secondYaw) * Math.min(1, dt * 3) // back to straight out
    Transform.getMutable(s.root).rotation = Quaternion.fromEulerDegrees(0, 180 + secondYaw, 0)
    const wanted = attack ?? lerpPose(folded, idle, ease((g - EVOLVE.growTime * 0.25) / (EVOLVE.growTime * 0.75)))
    if (!secondShown) secondShown = { at: { ...wanted }, vel: still() }
    const p = springTo(secondShown, wanted, dt) // never jumps either (into a special attack and out)
    Transform.getMutable(s.shoulder).rotation = Quaternion.fromEulerDegrees(p.S, 0, 0)
    Transform.getMutable(s.elbow).rotation = Quaternion.fromEulerDegrees(p.E, 0, 0)
    Transform.getMutable(s.wrist).rotation = Quaternion.multiply(Quaternion.fromEulerDegrees(p.W, 0, 0), Quaternion.fromEulerDegrees(0, -spinDeg, 0))
    const each = Math.max(0, Math.min(TELE_MAX, p.ext / 3))
    Transform.getMutable(s.tele[0]).position = Vector3.create(0, TELE1_BASE + each, 0)
    Transform.getMutable(s.tele[1]).position = Vector3.create(0, each, 0)
    Transform.getMutable(s.tele[2]).position = Vector3.create(0, each, 0)
    // the hand closes as it finishes unfolding, then rests
    if (growT < 99 && growT - dt < EVOLVE.growTime * 0.85 && growT >= EVOLVE.growTime * 0.85) blendClip(s.hand, 'Clench')
    if (growT < 99 && growT >= EVOLVE.growTime + 0.6) {
      growT = 99
      blendClip(s.hand, 'Idle')
    }
  }
  // the flash as it tears out
  const flash = growT < 99 ? Math.max(0, 1 - growT / 1.6) : 0
  LightSource.getMutable(s.light).intensity = flash * 900000
  // as it repairs itself: bands of light sweep up both arms for a few seconds, then fade
  const since = clock - evolvedAt
  const repairing = evolve.stage >= 2 && since < REPAIR_SHOW
  const strength = repairing ? ease(since / 0.4) * (1 - ease((since - (REPAIR_SHOW - 0.8)) / 0.8)) : 0
  for (const b of bands) {
    if (strength <= 0) {
      Transform.getMutable(b.entity).scale = Vector3.Zero()
      continue
    }
    const f = (since * 0.8 + b.phase) % 1 // how far up its length (one sweep every 1.25 s)
    const thick = 0.7 * Math.sin(f * Math.PI) * strength // thin at either end of the sweep
    const t = Transform.getMutable(b.entity)
    t.position = Vector3.create(0, f * b.length, 0)
    t.scale = Vector3.create(b.radius, Math.max(0.001, thick), b.radius)
  }
}

// ---- in the scenes: the second hand's attacks
// Once it has grown, the second arm goes for players on its own, on the side of the arena behind
// the first arm (it is mounted on the same turret facing the other way, and turns up to
// SECOND_HAND.maxYaw either side). Every SECOND_HAND.every seconds it picks someone on the wall in
// its reach (never the first hand's victim) and swipes at them, knocking them off wherever they
// stand, or grabs them, holds them up and throws them in towards the portal.
// There is no server in this: every scene works out the same attack from the shared clock and the
// players it sees (sorted, the pick made from the attack's number), and only the victim's own
// scene moves them. A player who gets clear of where they stood when it struck is not hit.
type SecondAttack = { slot: number; victim: string; kind: 'swipe' | 'grab'; at: Vector3; struck: boolean; caught: boolean; thrown: boolean; step: number; heard: number }
let secondAttack: SecondAttack | undefined
let secondYaw = 0 // degrees the second arm is turned from straight out behind the first (as drawn)
const SECOND_TOTAL = SECOND_HAND.windUp + SECOND_HAND.strike + SECOND_HAND.hold + SECOND_HAND.back

/** A number from 0 to 1 that every scene gets the same for the same n. */
function shared01(n: number) {
  const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453
  return x - Math.floor(x)
}

/** Where the second arm's shoulder is in the world (it rides the turret). */
function secondShoulder(): Vector3 {
  const t = (shownT * Math.PI) / 180
  const back = EVOLVE.secondArmBack
  return Vector3.create(CENTER - back * Math.sin(t), FLOOR_TOP + TURRET_Y + SHOULDER_Y - EVOLVE.secondArmDrop, CENTER - back * Math.cos(t))
}

/** The turn (degrees from straight out behind the first arm) that faces the second arm at a point. */
function secondYawFor(p: Vector3, from: Vector3) {
  const a = Math.atan2(p.z - from.z, p.x - from.x)
  return ((((90 - (a * 180) / Math.PI - shownT - 180) % 360) + 540) % 360) - 180
}

/** The second arm's joints for its fingertips at a point, turned `yawOff` degrees past facing it. */
function secondAim(p: Vector3, yawOff: number, handDeg = 95) {
  const from = secondShoulder()
  const k = EVOLVE.secondArmSize
  const pose = planePose(Math.hypot(p.x - from.x, p.z - from.z) / k, (p.y - from.y) / k, handDeg)
  return { pose: { T: 0, ...pose }, yaw: secondYawFor(p, from) + yawOff }
}

/** Who the second hand goes for in attack `slot`, and how; undefined if nobody is in its reach. */
function pickSecond(slot: number): SecondAttack | undefined {
  const from = secondShoulder()
  const reach = EVOLVE.secondArmSize * (UPPER + FORE + 3 * TELE_MAX + HAND_REACH) * 0.9
  const busy = bossVictim()
  const list = scenePlayers()
    .filter((p) => p.id !== busy && p.pos.y > FLOOR_TOP + 2 && Math.hypot(p.pos.x - from.x, p.pos.z - from.z) < reach && Math.abs(secondYawFor(Vector3.create(p.pos.x, p.pos.y, p.pos.z), from)) <= SECOND_HAND.maxYaw)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  if (!list.length) return undefined
  const who = list[Math.min(list.length - 1, Math.floor(shared01(slot) * list.length))]
  const kind = shared01(slot + 0.5) < SECOND_HAND.grabChance ? 'grab' : 'swipe'
  return { slot, victim: who.id, kind, at: Vector3.create(who.pos.x, who.pos.y, who.pos.z), struck: false, caught: false, thrown: false, step: 0, heard: -1 }
}

/** The second hand's attack on this player, if one is coming (for the HUD): what, and seconds until it strikes. */
export function secondHandOnMe(): { kind: 'swipe' | 'grab'; left: number } | undefined {
  const a = secondAttack
  if (!a || a.victim !== myId() || a.struck) return undefined
  const t = sharedNow() - a.slot * SECOND_HAND.every
  return t >= 0 && t < SECOND_HAND.windUp + SECOND_HAND.strike ? { kind: a.kind, left: Math.max(0, SECOND_HAND.windUp - t) } : undefined
}

/** Scene, every frame while the second arm is out: its attack, if it is making one (the pose it wants), and what it does to its victim. */
function secondHandPose(s: Second, dt: number): ArmPose | undefined {
  if (!SECOND_HAND.attacks || !fighting || phase === 'down') {
    secondAttack = undefined
    return undefined
  }
  const now = sharedNow()
  const slot = Math.floor(now / SECOND_HAND.every)
  const t = now - slot * SECOND_HAND.every
  if (!secondAttack || secondAttack.slot !== slot) secondAttack = t < 0.5 ? pickSecond(slot) : undefined // only from the start of a slot
  const a = secondAttack
  if (!a || t >= SECOND_TOTAL) return undefined
  const W = SECOND_HAND.windUp
  const K = SECOND_HAND.strike
  const H = a.kind === 'grab' && a.caught ? SECOND_HAND.hold : 0
  const mine = a.victim === myId()
  // sounds, once each, as it goes
  const stage = t < W ? 0 : t < W + K ? 1 : 2
  if (stage > a.heard) {
    if (stage === 0) {
      playSound('arm2_strike') // its swing round and its strike, timed to SECOND_HAND.windUp and .strike
      blendClip(s.hand, 'Open')
    } else if (stage === 1) {
      if (a.kind === 'grab') {
        playSound('clamp', { pitch: 1.1 })
        blendClip(s.hand, 'Clench')
      } else playSound('portal', { pitch: 1.7, volume: 0.7 }) // the swish of the swipe
    } else blendClip(s.hand, 'Idle')
    a.heard = stage
  }
  // while it winds up it follows its victim; it strikes where they were when the strike began
  if (t < W) {
    const p = playerPosition(a.victim)
    if (p) a.at = Vector3.create(p.x, p.y, p.z)
  }
  const half = SECOND_HAND.swipeArc / 2
  let aim: { pose: ArmPose; yaw: number } | undefined
  let follow = 6 // how fast the turn follows (per second)
  if (t < W) aim = secondAim(Vector3.add(a.at, Vector3.create(0, 4, 0)), a.kind === 'swipe' ? -half : 0)
  else if (t < W + K) {
    const f = (t - W) / K
    follow = 30
    aim = a.kind === 'swipe' ? secondAim(Vector3.add(a.at, Vector3.create(0, 1, 0)), -half + 2 * half * f) : secondAim(Vector3.add(a.at, Vector3.create(0, 4 - 3 * f, 0)), 0)
  } else if (t < W + K + H) aim = secondAim(secondFist(a, (t - W - K) / Math.max(0.01, H)), 0)
  // the victim's own scene: hit, held, thrown
  if (mine && !a.struck && t >= W + K * (a.kind === 'swipe' ? 0.5 : 1)) {
    a.struck = true
    const me = playerPosition(a.victim)
    const near = !!me && Math.hypot(me.x - a.at.x, me.y - a.at.y, me.z - a.at.z) <= SECOND_HAND.hitRadius
    if (near && a.kind === 'swipe') {
      cancelClimb()
      knock(a.at, SECOND_HAND.knockIn, SECOND_HAND.knockUp)
      playSound('hit', { pitch: 0.55, volume: 1 })
    } else if (near) {
      cancelClimb()
      a.caught = true
    }
  }
  if (!mine && !a.struck && t >= W + K) {
    a.struck = true
    // everyone else's scene: does it look like it caught them? (it holds them up if so)
    const p = playerPosition(a.victim)
    a.caught = a.kind === 'grab' && !!p && Math.hypot(p.x - a.at.x, p.y - a.at.y, p.z - a.at.z) <= SECOND_HAND.hitRadius
  }
  if (mine && a.caught && !a.thrown) {
    const f = (t - W - K) / SECOND_HAND.hold
    if (f >= 1) {
      a.thrown = true
      knock(secondFist(a, 1), SECOND_HAND.throwIn, SECOND_HAND.throwUp)
    } else {
      a.step += dt
      if (a.step >= 0.05) {
        a.step = 0
        movePlayerTo({ newRelativePosition: secondFist(a, Math.max(0, f)) }).catch(() => {})
      }
    }
  }
  if (!aim) return undefined
  secondYaw += (aim.yaw - secondYaw) * Math.min(1, dt * follow)
  return aim.pose
}

/** Where a caught player is held: lifted up and in towards the middle as the hold goes on (f: 0..1). */
function secondFist(a: SecondAttack, f: number): Vector3 {
  const e = ease(f)
  const out = Math.atan2(a.at.z - CENTER, a.at.x - CENTER)
  return Vector3.create(a.at.x - Math.cos(out) * 4 * e, a.at.y + 1 + 6 * e, a.at.z - Math.sin(out) * 4 * e)
}

/** Throw this player in towards the middle of the arena (and up), from about `from`. */
function knock(from: Vector3, inward: number, up: number) {
  const out = Math.atan2(from.z - CENTER, from.x - CENTER)
  Physics.applyImpulseToPlayer(Vector3.create(-Math.cos(out) * inward, up, -Math.sin(out) * inward))
}

/**
 * How far round from this piece a point is (radians), if it is standing on or climbing it;
 * undefined if it is not on it.
 */
function offPiece(mod: Module, pos: { x: number; y: number; z: number }): number | undefined {
  const seen = moduleWorldPose(mod)
  const top = mod.y + (mod.kind === 'walkway' || mod.kind === 'platform' ? 2.5 : (mod.span + 1) * 6.2)
  const dx = pos.x - CENTER
  const dz = pos.z - CENTER
  let d = Math.atan2(dz, dx) - seen.angle
  d = Math.abs(Math.atan2(Math.sin(d), Math.cos(d)))
  const r = Math.hypot(dx, dz)
  return d < (7 * Math.PI) / 180 && r > R_DECK - 4 && r < R_WALL + 1 && pos.y > mod.y - 1 && pos.y < top ? d : undefined
}

/** Is anyone standing on (or climbing) this piece? */
function someoneOn(mod: Module): boolean {
  for (const p of scenePlayers()) if (offPiece(mod, p.pos) !== undefined) return true
  return false
}

/** The piece of the wall someone at this point is standing on or climbing, if any (the closest, if two would do). */
function pieceUnder(pos: Vector3): Module | undefined {
  let best: Module | undefined
  let bestD = Infinity
  for (const m of allModules()) {
    const d = offPiece(m, pos)
    if (d !== undefined && d < bestD) {
      best = m
      bestD = d
    }
  }
  return best
}

const INTO_PORTAL = -1 // dest.bay while the arm is taking a piece to the portal

/** Is the arm going for a piece of the wall to throw into the portal (with whoever is on it)? */
function isTakingPiece(): boolean {
  return mode === 'module' && dest.bay === INTO_PORTAL && !!target
}

/** Could the arm throw this piece away for good? Not one the climb needs, nor one whose going leaves a neighbour hanging. */
function removable(m: Module) {
  if (m.fixed || m.moving || m.level > BOSS_MAX_LEVEL) return false
  return !GRAB.keepClimbable || (!strandsNeighbour(m) && routeCount(m.id, MIN_ROUTES) >= MIN_ROUTES)
}

/**
 * Server: it has picked a player (victim, at lastSeen). If they are on a piece it can take, it
 * goes for the piece instead: the victim stays named, so they get the warning.
 */
let directGrab = false // this time it goes for the player, platform or not (GRAB.playerGrabChance)

function aimAtTheirPiece() {
  if (!GRAB.takePlatform || directGrab) return
  const mod = pieceUnder(lastSeen)
  if (!mod || !removable(mod)) return
  mode = 'module'
  target = mod
  dest = { bay: INTO_PORTAL, level: 0 }
}

/** Server: the special attack's shuffle begins: SPECIAL.share of the movable pieces, in random order. */
function startShuffle() {
  const pieces = allModules().filter((m) => !m.fixed && m.level <= BOSS_MAX_LEVEL)
  for (let i = pieces.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[pieces[i], pieces[j]] = [pieces[j], pieces[i]]
  }
  shuffleQueue = pieces
  shuffleGoal = Math.round(pieces.length * SPECIAL.share)
  shuffleMoved = 0
}

/**
 * Server: the shuffle goes on, a wave of pieces tearing out over SPECIAL.shuffleSpread seconds
 * rather than all on one frame. `k` is how far through the wave it is (0 to 1): by then this
 * share of the goal should have moved.
 */
function stepShuffle(k: number) {
  const due = Math.min(shuffleGoal, Math.ceil(shuffleGoal * k))
  while (shuffleMoved < due && shuffleQueue.length) {
    const mod = shuffleQueue.shift()!
    if (mod.moving || !movable(mod) || someoneOn(mod)) continue
    const to = findDestination(mod, 1)
    const time = SPECIAL.moveMin + Math.random() * (SPECIAL.moveMax - SPECIAL.moveMin)
    if (to && moveModule(mod, to.bay, to.level, time)) shuffleMoved++
  }
  if (k >= 1 && shuffleQueue.length + shuffleMoved > 0) {
    console.log('[SERVER] special attack: moved ' + shuffleMoved + ' pieces (aimed for ' + shuffleGoal + ')')
    shuffleQueue = []
    shuffleGoal = 0
  }
}

function randomMoveDelay() {
  return MOVE_EVERY_MIN + Math.random() * (MOVE_EVERY_MAX - MOVE_EVERY_MIN)
}

function grabPoint(mod: Module) {
  const p = moduleWorldPose(mod)
  const deck = mod.kind === 'walkway' || mod.kind === 'platform'
  // follows it out from the wall; lets it sink out of its grip at the portal's surface
  return reachPose(p.angle, GRAB_DIST - p.pull, Math.max(p.y + (deck ? 0.4 : 3), FLOOR_TOP + 4))
}

/** Arm pose with the fingertips at a world point (a player's body). */
function poseAt(p: Vector3) {
  const dx = p.x - CENTER
  const dz = p.z - CENTER
  return reachPose(Math.atan2(dz, dx), Math.hypot(dx, dz), p.y + 1)
}

function victimPosition(): Vector3 {
  const p = playerPosition(victim)
  if (p) lastSeen = Vector3.create(p.x, p.y, p.z)
  return lastSeen
}

/** Where a caught player is during the carry: lifted, swung in over the portal, lowered. t: 0..1 */
function carryPoint(t: number): Vector3 {
  const e = t * t * (3 - 2 * t)
  const angle = Math.atan2(caughtAt.z - CENTER, caughtAt.x - CENTER)
  const r0 = Math.hypot(caughtAt.x - CENTER, caughtAt.z - CENTER)
  const r = r0 + (DROP_R - r0) * e
  const y = caughtAt.y + (DROP_Y - caughtAt.y) * e + 8 * Math.sin(Math.PI * e) // up, over, down
  return Vector3.create(CENTER + r * Math.cos(angle), y, CENTER + r * Math.sin(angle))
}

const MIN_ROUTES = CLIMB.minRoutes // there must always be at least this many separate climbs to the top

/** Can the boss take this module without cutting the climbs to the top below MIN_ROUTES? */
function movable(m: Module) {
  // never one whose neighbour would be left hanging on its own, never one the routes depend on,
  // and never one anybody is standing on (being carried off on one throws the camera about). It is
  // asked again as the hand closes, so a player who steps on while it reaches is safe too.
  return !m.fixed && !m.moving && m.level <= BOSS_MAX_LEVEL && !someoneOn(m) && !strandsNeighbour(m) && routeCount(m.id, MIN_ROUTES) >= MIN_ROUTES
}

/** Somewhere else this module could go: a few bays round, up to three levels up or down. */
function findDestination(mod: Module, minShift: number) {
  for (let tries = 0; tries < 30; tries++) {
    const shift = (minShift + Math.floor(Math.random() * (7 - minShift))) * (Math.random() < 0.5 ? -1 : 1)
    const level = mod.level + Math.floor(Math.random() * 7) - 3
    if (level > BOSS_MAX_LEVEL || !canPlace(mod.kind, mod.bay + shift, level, mod.id, mod.span)) continue
    return { bay: mod.bay + shift, level }
  }
  return undefined
}

function tryDestination(mod: Module, minShift: number): boolean {
  const to = findDestination(mod, minShift)
  if (!to) return false
  target = mod
  dest = to
  return true
}

// ------------------------------------------------------------------ the wall rearranges itself
// All the time, whatever the arm is doing, pieces of the wall pull out, travel and settle
// somewhere else by themselves. They obey the same rules as the arm's moves: never a fixed
// piece, never one whose going would strand a neighbour or leave fewer than CLIMB.minRoutes
// climbs to the top. The server decides; the moves reach everyone through the wall message.
let rearrangeIn = PLATFORM_MOVES.selfEveryMax

function rearrange(dt: number) {
  if (!PLATFORM_MOVES.selfEnabled) return
  rearrangeIn -= dt
  if (rearrangeIn > 0) return
  rearrangeIn = PLATFORM_MOVES.selfEveryMin + Math.random() * (PLATFORM_MOVES.selfEveryMax - PLATFORM_MOVES.selfEveryMin)
  const all = allModules()
  if (all.filter((m) => m.moving).length >= PLATFORM_MOVES.selfMax) return // enough of it is in the air already
  const wanted = mode === 'module' && phase !== 'idle' ? target : undefined // the piece the arm is going for is the arm's
  const list = all.filter((m) => !m.fixed && !m.moving && m !== wanted && m.level <= BOSS_MAX_LEVEL)
  for (let tries = 0; tries < 12 && list.length; tries++) {
    const mod = list[Math.floor(Math.random() * list.length)]
    if (!movable(mod)) continue
    const to = findDestination(mod, 1)
    if (to && moveModule(mod, to.bay, to.level, PLATFORM_MOVES.selfMoveTime)) return
  }
}

// ------------------------------------------------------------------ aggro
// Who has been hurting it. The server keeps a running total of each player's recent damage,
// which fades with time. Past AGGRO.threshold a player is worth going for: the worst offender
// first. Going for someone spends their total, so they have to hurt it again to draw it again.
const threat = new Map<string, number>()

function coolThreat(dt: number) {
  for (const [id, v] of threat) {
    const left = v - AGGRO.cooling * dt
    if (left > 0) threat.set(id, left)
    else threat.delete(id)
  }
}

/** Is this player out in the arena, where the arm can get at them (not back in the starting lab)? */
function inArena(id: string) {
  const p = playerPosition(id)
  return !!p && Math.hypot(p.x - CENTER, p.z - CENTER) <= R_WALL
}

// The opening grab (GRAB.openingGrab): when it is due (server clock), and whether the grab under
// way is it (a sure catch: the player cannot get out of the lab in time anyway).
let openingAt = 0
let openingCatch = false

/** Server: the fight has just started and the door is opening: one player, picked at random. */
function pickOpening(): boolean {
  const all = scenePlayers()
  if (!all.length) return false
  const p = all[Math.floor(Math.random() * all.length)]
  mode = 'player'
  victim = p.id
  lastSeen = Vector3.create(p.pos.x, p.pos.y, p.pos.z)
  target = undefined
  openingCatch = true
  return true
}

/** Somebody has hurt it enough: go for them. */
function pickAttacker(): boolean {
  if (!AGGRO.enabled) return false
  let worst = ''
  let most = AGGRO.threshold
  for (const [id, v] of threat) {
    if (v < most || !inArena(id)) continue
    worst = id
    most = v
  }
  const p = worst ? playerPosition(worst) : undefined
  if (!p) return false
  threat.delete(worst)
  mode = 'player'
  victim = worst
  lastSeen = Vector3.create(p.x, p.y, p.z)
  target = undefined
  directGrab = Math.random() < GRAB.playerGrabChance
  aimAtTheirPiece()
  return true
}

/** The searchlight has caught someone: go for them. */
function pickSpotted(): boolean {
  const seen = spottedPlayers()
  if (!seen.length) return false
  mode = 'player'
  victim = seen[0].id
  lastSeen = Vector3.create(seen[0].pos.x, seen[0].pos.y, seen[0].pos.z)
  target = undefined
  directGrab = Math.random() < GRAB.playerGrabChance
  aimAtTheirPiece()
  return true
}

/** Now and then while searching: move a random platform somewhere else. */
function pickPlatformMove(): boolean {
  const list = allModules().filter((m) => !m.fixed && !m.moving && m.level <= BOSS_MAX_LEVEL)
  for (let tries = 0; tries < 25 && list.length; tries++) {
    const mod = list[Math.floor(Math.random() * list.length)]
    if (movable(mod) && tryDestination(mod, 1)) {
      mode = 'module'
      victim = ''
      return true
    }
  }
  return false
}

// ------------------------------------------------------------------ health
// One health pool for the whole arm, kept by the server and sent to everyone. Players' scenes
// work out their own hits and send the damage to the server (weapons.ts). At zero the arm powers
// down: it lets go of whatever it holds and hangs limp, and that wins the round. It stays down
// until round.ts starts the next round. It only takes damage while a fight is on.
const health = { hp: BOSS.health, max: BOSS.health }
let healthDirty = true
let fighting = false // is a round's fight on? (round.ts says so, every frame)

/** The arm's health right now, and its full health for this round. */
export function bossHealth() {
  const max = health.max > 0 ? health.max : BOSS.health
  return { hp: health.hp, max }
}

/** Server: has the health changed since this was last asked? */
export function takeHealthDirty(): boolean {
  const was = healthDirty
  healthDirty = false
  return was
}

/** Scene: the server's health message has arrived. */
export function applyHealth(hp: number, max: number) {
  if (!(max > 0) || !(hp >= 0)) return
  health.hp = Math.min(hp, max)
  health.max = max
}

/** Full health for a fight with this many players: more players, more of it. */
export function healthFor(players: number) {
  const extra = Math.max(0, Math.min(BOSS.healthPlayersMax, Math.floor(players)) - 1)
  return BOSS.health + extra * BOSS.healthPerExtraPlayer
}

/** round.ts: only during a fight does the arm go for players and take damage. */
export function setBossFighting(on: boolean, clockShare = 1) {
  fighting = on
  timeShare = clockShare
}
let timeShare = 1 // share of the fight's clock still to run (round.ts says so, every frame)

/** Server only: the door is opening. Full health, sized for the players who are here. */
export function startBossFight(players: number) {
  if (!isLeader()) return
  resetSpots()
  resetSpecial()
  openingAt = GRAB.openingGrab ? clock + GRAB.openingDelay : 0
  health.max = healthFor(players)
  health.hp = health.max
  healthDirty = true
}

/**
 * Server only: this many more players have joined a fight already under way. The arm gains a
 * player's worth of health for each, on its total and on what it has left.
 */
export function reinforceBoss(joined: number) {
  if (!isLeader() || phase === 'down' || !(joined > 0)) return
  const more = Math.floor(joined) * BOSS.healthPerExtraPlayer
  health.max += more
  health.hp += more
  healthDirty = true
}

/** Server only: a new round. A beaten arm powers back up at full health, and old grudges are forgotten. */
export function reviveBoss() {
  if (!isLeader()) return
  resetSpots()
  resetSpecial()
  health.hp = health.max > 0 ? health.max : BOSS.health
  healthDirty = true
  threat.clear()
  if (phase === 'down') go('return')
}

/** What the arm is doing right now (for the sounds). */
export function bossPhase(): string {
  return phase
}

/** The player the arm is after right now, if any (their id). */
export function bossVictim(): string {
  return (mode === 'player' || isTakingPiece()) && (phase === 'reach' || phase === 'grab' || phase === 'carry') ? victim : ''
}

/** Is the arm reaching for this player right now? (they can still get away) */
/** While the hand is reaching for this player: seconds until it closes (0 once it has). Otherwise undefined. */
export function grabCountdown(): number | undefined {
  if (!isHuntingMe()) return undefined
  return phase === 'reach' ? Math.max(0, REACH_TIME - phaseT) : 0
}

/** How long the hand takes to reach, from spotting someone to closing on them (seconds). */
export const GRAB_REACH_TIME = GRAB.reachTime

export function isHuntingMe(): boolean {
  const me = myId()
  if (!me) return false
  if (mode === 'player') return victim === me && (phase === 'reach' || phase === 'grab')
  return isOnTakenPiece()
}

/**
 * Is the arm about to throw away the piece this player is on? From the reach until the shake
 * ends, while there is still time to jump clear.
 */
export function isOnTakenPiece(): boolean {
  if (!isTakingPiece() || isHeadless()) return false
  const shaking = phase === 'carry' && phaseT < GRAB.platformDropTime * 0.25
  if (phase !== 'reach' && phase !== 'grab' && !shaking) return false
  const id = myId()
  if (phase === 'reach' && id && victim === id) return true // it will take whatever they are standing on when it closes
  const me = id ? playerPosition(id) : undefined
  return !!me && offPiece(target!, me) !== undefined
}

/** Has the arm been beaten (and not yet powered back up)? */
export function isBossDown() {
  return phase === 'down'
}

/** How much of a shot's damage gets through, by where it landed. */
export function zoneDamage(zone: HitZone, damage: number) {
  return damage * (zone === 'weak' ? BOSS.weakDamage : zone === 'hand' ? BOSS.handDamage : BOSS.armDamage)
}

/**
 * Server only: take this much off the arm's health. Everyone else's call does nothing.
 * `by` is the player who did it. It draws the arm's attention to them, and it only counts from
 * out in the arena: shots fired from the shelter of the starting lab do nothing.
 */
export function damageBoss(amount: number, by?: string) {
  if (!isLeader() || !fighting || phase === 'down' || !(amount > 0)) return
  if (isInvulnerable()) return // overloading: nothing gets through
  if (by && playerPosition(by) && !inArena(by)) return // known to be in the lab (someone whose place is not known still counts)
  dealtTotal += amount // before armour: how hard the players are hitting
  health.hp = Math.max(0, health.hp - amount * (1 - evolve.armour))
  healthDirty = true
  checkEvolve()
  if (by) threat.set(by, (threat.get(by) ?? 0) + amount)
  const lost = 1 - health.hp / Math.max(1, health.max)
  while (lost >= nextSpecialAt - 1e-6 && nextSpecialAt < 1 - 1e-6) {
    // Only for players who are beating the clock: the mark at, say, 50% health left only sets
    // off an attack if more than 50% of the time is left too. Behind the clock, it passes quietly.
    const healthLeftAtMark = 1 - nextSpecialAt
    if (!SPECIAL.onlyAheadOfClock || timeShare > healthLeftAtMark) specialQueued = true // several marks at once (a rocket) still make one attack
    else console.log(`[SERVER] special attack skipped at ${Math.round(healthLeftAtMark * 100)}% health: only ${Math.round(timeShare * 100)}% of the time left`)
    nextSpecialAt += SPECIAL.every
  }
}

/** The limp pose it hangs in once beaten: forearm folded down, hand dangling open. */
function downPose(): ArmPose {
  return { T: from.T, S: 10, E: 115, W: 35, ext: 0 }
}

// ------------------------------------------------------------------ multiplayer sync of the boss
// The server makes every decision and sends each phase change to everyone (the boss message);
// every scene's boss replays the same phases, so all players see the same reach, grab and carry.
// A caught player's own scene moves them along with the hand (a scene can only move its own
// player).
type BossWire = {
  /** When this server started: a restarted server counts from 1 again, and this tells the two apart. */
  e: number
  seq: number
  phase: string
  mode: string
  targetId: number
  victim: string
  caught: [number, number, number]
  dest: [number, number]
}
const EPOCH = Date.now()
let wire: BossWire = { e: 0, seq: 0, phase: 'idle', mode: 'module', targetId: 0, victim: '', caught: [0, 0, 0], dest: [0, 0] }
let bossSeq = 0
let bossEpoch = 0
let bossDirty = true

/** Server: what the arm is doing, as it goes out in the boss message. */
export function bossWire(): string {
  return JSON.stringify(wire)
}

/** Server: has the arm changed phase since this was last asked? */
export function takeBossDirty(): boolean {
  const was = bossDirty
  bossDirty = false
  return was
}

/** Scene: the server's boss message has arrived. */
export function applyBossWire(json: string) {
  try {
    const w = JSON.parse(json) as BossWire
    if (w && typeof w.seq === 'number' && typeof w.phase === 'string' && Array.isArray(w.caught) && Array.isArray(w.dest)) wire = w
  } catch {
    // a message this scene cannot read: keep what it had
  }
}

const PHASE_CLIP: Partial<Record<Phase, HandClip>> = { idle: 'Idle', reach: 'Open', grab: 'Grab', release: 'Release', down: 'Release', spin: 'Clench' }

/** Hide everything from the turret up (it is in pieces), or put it back. The base stays either way. */
function showArm(on: boolean) {
  const s = on ? 1 : 0
  Transform.getMutable(rig.turret).scale = Vector3.create(s, s, s)
  setSearchlightOn(on)
}

let liveChange = true // false while a scene takes in its first word from the server (it has just arrived)

function enter(next: Phase) {
  const was = phase
  if (!isHeadless()) {
    if (next === 'down' && was !== 'down') wreckArm(pieces, { hide: () => showArm(false), show: () => showArm(true) }, liveChange)
    else if (next !== 'down' && was === 'down') restoreArm()
  }
  phase = next
  phaseT = 0
  from = current
  // red from the moment it goes for a spotted player until it lets go of them
  setPursuing((mode === 'player' || isTakingPiece()) && (next === 'reach' || next === 'grab' || next === 'carry'))
  const clip = next === 'carry' && mode === 'player' ? 'Clench' : PHASE_CLIP[next] // a fist round whoever it caught
  if (clip) playHandClip(clip)
  if (next === 'spin' && was !== 'spin' && !isHeadless()) {
    playSound('power_up', { pitch: 0.55, volume: 1 })
    playSound('clamp', { volume: 1 })
  }
  if (next === 'idle') {
    target = undefined
    victim = ''
    openingCatch = false
    directGrab = false
  }
}

/** Server only: change phase and tell everyone else. */
function go(next: Phase) {
  enter(next)
  bossSeq += 1
  bossEpoch = EPOCH
  wire = {
    e: EPOCH,
    seq: bossSeq,
    phase: next,
    mode: next === 'spin' ? attack : mode, // during a special attack: which one
    targetId: target?.id ?? 0,
    victim,
    caught: [caughtAt.x, caughtAt.y, caughtAt.z],
    dest: [dest.bay, dest.level]
  }
  bossDirty = true
}

// Order matters: a phase travels as its name, but new ones only ever go on the end.
const PHASES: Phase[] = ['idle', 'reach', 'grab', 'carry', 'release', 'return', 'down', 'spin']

/** Scenes: pick up the server's latest phase change. */
function followLeader() {
  const s = wire
  if (s.seq === bossSeq && s.e === bossEpoch) return
  liveChange = bossEpoch !== 0 // the first word from the server describes what was already going on
  bossSeq = s.seq
  bossEpoch = s.e
  mode = s.mode === 'player' ? 'player' : 'module'
  if (s.phase === 'spin') attack = s.mode === 'carousel' ? 'carousel' : 'shuffle'
  target = getModule(s.targetId)
  victim = s.victim
  caughtAt = Vector3.create(s.caught[0], s.caught[1], s.caught[2])
  dest = { bay: s.dest[0], level: s.dest[1] }
  const known = mode === 'player' ? !!victim : !!target
  const next = PHASES.indexOf(s.phase as Phase) >= 0 ? (s.phase as Phase) : 'return'
  enter(known || next === 'idle' || next === 'return' || next === 'down' || next === 'spin' ? next : 'return')
}

/** Is the boss holding this player right now? (Being carried must not count as reaching a checkpoint.) */
export function isCarryingMe(): boolean {
  return mode === 'player' && (phase === 'carry' || phase === 'release') && victim !== '' && victim === myId()
}

/** If this player is the one being carried, keep them in the boss's hand. */
function carryMe(dt: number) {
  if (isHeadless() || mode !== 'player' || phase !== 'carry' || victim !== myId()) return
  cancelClimb() // caught off a ladder: let go of it
  carryStep += dt
  if (carryStep < 0.05) return
  carryStep = 0
  const p = carryPoint(Math.min(1, phaseT / PLAYER_CARRY_TIME))
  movePlayerTo({ newRelativePosition: p }).catch(() => {})
}

/** The player the hand has in its fist right now, if any (their id): hidden from everyone while it does. */
export function carriedPlayer(): string {
  return mode === 'player' && phase === 'carry' ? victim : ''
}

// While the hand has a player in its fist they are out of sight: an area that hides avatars rides
// with the fist (on every scene, so nobody sees them dangling), and their gun is hidden by
// weapons.ts. The caught player's own view is a camera of the scene's that follows the fist
// smoothly from behind and above, looking at it, rather than their own camera being jolted along
// with every step of the carry; it hands back to their own camera as the hand lets go.
let hideBox: Entity | undefined
let carryCam: Entity | undefined
let carryLook: Entity | undefined
let camOn = false
const CARRY_CAM_MAX_R = 57 // how far from the middle the carry camera may go (metres)
let camAt = Vector3.Zero()
let lookAt = Vector3.Zero()
function carryView(dt: number) {
  if (isHeadless()) return
  const held = carriedPlayer()
  const fist = held ? carryPoint(Math.min(1, phaseT / PLAYER_CARRY_TIME)) : undefined
  // the hiding area, round the fist
  if (fist) {
    if (!hideBox) {
      hideBox = engine.addEntity()
      Transform.create(hideBox, { position: fist })
      const others = scenePlayers().filter((p) => p.id !== held).map((p) => p.id) // only the one in the fist
      AvatarModifierArea.create(hideBox, { area: Vector3.create(5, 6, 5), modifiers: [AvatarModifierType.AMT_HIDE_AVATARS], excludeIds: others })
    }
    Transform.getMutable(hideBox).position = fist
  } else if (hideBox) {
    engine.removeEntity(hideBox)
    hideBox = undefined
  }
  // the caught player's view
  const mine = !!fist && held === myId()
  if (mine && fist) {
    // behind the fist (out towards the wall it came from), above it, and a little to one side
    const a = Math.atan2(fist.z - CENTER, fist.x - CENTER)
    const raw = Vector3.create(fist.x + Math.cos(a) * 13 + Math.cos(a + Math.PI / 2) * 5, fist.y + 7, fist.z + Math.sin(a) * 13 + Math.sin(a + Math.PI / 2) * 5)
    // never out through the wall (its face is at 63.1 m from the middle, its columns 1.4 m in from
    // that): a fist caught near the wall is watched from just inside it instead
    const out = Math.hypot(raw.x - CENTER, raw.z - CENTER)
    const k = out > CARRY_CAM_MAX_R ? CARRY_CAM_MAX_R / out : 1
    const want = Vector3.create(CENTER + (raw.x - CENTER) * k, raw.y, CENTER + (raw.z - CENTER) * k)
    if (!carryCam || !carryLook) {
      carryCam = engine.addEntity()
      carryLook = engine.addEntity()
      Transform.create(carryLook, { position: fist })
      Transform.create(carryCam, { position: want })
      VirtualCamera.create(carryCam, { lookAtEntity: carryLook, defaultTransition: { transitionMode: VirtualCamera.Transition.Time(0.7) } })
    }
    if (!camOn) {
      camAt = want
      lookAt = fist
      camOn = true
      MainCamera.createOrReplace(engine.CameraEntity, { virtualCameraEntity: carryCam })
    }
    // eased after the fist, never jumping
    camAt = Vector3.lerp(camAt, want, 1 - Math.exp(-dt * 3))
    lookAt = Vector3.lerp(lookAt, fist, 1 - Math.exp(-dt * 6))
    Transform.getMutable(carryCam).position = camAt
    Transform.getMutable(carryLook).position = lookAt
  } else if (camOn) {
    camOn = false
    MainCamera.createOrReplace(engine.CameraEntity, { virtualCameraEntity: undefined })
  }
}

/** The arm, one step on. Scenes run this every frame; the server steps it itself (server.ts). */
export function bossStep(dt: number) {
  clock += dt
  phaseT += dt
  const leader = isLeader() // the server
  if (!leader) followLeader()
  if (leader) {
    stepSpots(dt)
    stepArmour(dt)
  }
  else showSpots()

  // ---- pose for the current phase (the same on the server and in every scene)
  const playerMode = mode === 'player'
  switch (phase) {
    case 'idle':
      current = restPose(clock)
      break
    case 'reach':
      current = lerpPose(from, playerMode ? poseAt(victimPosition()) : grabPoint(target!), Math.min(1, phaseT / REACH_TIME))
      break
    case 'grab':
      current = playerMode ? poseAt(caughtAt) : grabPoint(target!) // committed: the hand closes here
      break
    case 'carry':
      current = playerMode ? poseAt(carryPoint(Math.min(1, phaseT / PLAYER_CARRY_TIME))) : grabPoint(target!)
      break
    case 'release':
      current = playerMode ? poseAt(carryPoint(1)) : grabPoint(target!)
      break
    case 'return':
      current = lerpPose(from, restPose(clock), Math.min(1, phaseT / RETURN_TIME))
      break
    case 'down':
      current = lerpPose(from, downPose(), Math.min(1, phaseT / BOSS.collapseTime))
      break
    case 'spin':
      current = lerpPose(from, spinPose(), Math.min(1, phaseT / SPECIAL.raiseTime))
      break
  }
  // the fist spins up to speed in its first second and keeps spinning to the end of the attack
  // ...and after it, winds down and comes to rest the right way up, rather than snapping back
  if (phase === 'spin') {
    spinRate = SPECIAL.spinSpeed * Math.min(1, phaseT)
    spinDeg = (spinDeg + spinRate * dt) % 360
  } else if (spinDeg !== 0) {
    spinRate = Math.max(90, spinRate * Math.exp(-1.5 * dt))
    spinDeg += spinRate * dt
    if (spinDeg >= 360) spinDeg = spinRate = 0
  }
  applyPose(isHeadless() ? current : smoothPose(current, dt))
  stepEvolution(dt)
  if (!isHeadless()) fadeClips(dt)
  const grabbing = phase === 'reach' || phase === 'grab' || phase === 'carry' || phase === 'release'
  setHandSolid(COLLISION.hand && !(COLLISION.handGhostWhileGrabbing && grabbing))
  updateSearchlight(dt, { turretPos: Vector3.create(CENTER, FLOOR_TOP + TURRET_Y, CENTER), ...current })
  carryMe(dt)
  carryView(dt)
  if (!leader) return

  // ---- decisions: only the server makes these
  rearrange(dt)
  coolThreat(dt)
  if (phase !== 'down' && bossHealth().hp <= 0) {
    go('down') // beaten: whatever it was doing, it stops (a player in its hand is simply let go)
    return
  }
  // the special attack, when it is due and the arm is not holding anyone
  // (not while it has someone: grab, carry and release run their course first)
  stepCarousel()
  if (specialQueued && fighting && !wallBusy() && (phase === 'idle' || phase === 'return' || phase === 'reach')) {
    specialQueued = false
    attack = SPECIAL.attacks[attacksDone++ % SPECIAL.attacks.length] ?? 'shuffle'
    if (attack === 'carousel') startCarousel()
    else startShuffle()
    mode = 'module'
    target = undefined
    victim = ''
    go('spin')
    return
  }
  // the fight has just begun: the opening grab, through the lab's door as it opens. Whatever the
  // hand was doing it drops (a platform it was moving finishes the move by itself).
  if (openingAt > 0 && fighting && clock >= openingAt && phase !== 'down' && phase !== 'spin') {
    openingAt = 0
    if (pickOpening()) {
      go('reach')
      return
    }
  }
  switch (phase) {
    case 'idle':
      // always searching: whoever is hurting it comes first, then anyone the light has caught, otherwise the odd platform move
      if (fighting && phaseT > SPOT_REACT && (pickAttacker() || pickSpotted())) go('reach') // between fights it searches but goes for nobody
      else if (PLATFORM_MOVES.armEnabled && phaseT > nextMoveAt && !wallBusy() && pickPlatformMove()) go('reach')
      break
    case 'reach':
      // reaching for a platform when somebody starts hurting it: it turns on them instead
      if (!playerMode && !isTakingPiece() && fighting && pickAttacker()) {
        go('reach')
        break
      }
      if (phaseT >= REACH_TIME) {
        if (playerMode) caughtAt = victimPosition() // the hand commits to where they are now
        // and always to the platform they are on now: if they have stepped onto another piece
        // (or onto one from a ring), that is the one it closes on
        if (victim && playerPosition(victim) && !openingCatch) {
          victimPosition()
          aimAtTheirPiece()
        }
        go('grab')
      }
      break
    case 'grab':
      if (phaseT >= GRAB_TIME) {
        if (playerMode) {
          // did they get away? only caught if they're still where the hand closed
          const p = playerPosition(victim)
          if (p && (openingCatch || Vector3.distance(Vector3.create(p.x, p.y, p.z), caughtAt) <= CATCH_RADIUS)) {
            caughtAt = Vector3.create(p.x, p.y, p.z)
            go('carry')
          } else go('release')
        } else if (isTakingPiece()) {
          // into the portal with it, and anyone who has not jumped clear
          if (removable(target!) && dropModule(target!, GRAB.platformDropTime)) go('carry')
          else go('release')
        } else if (movable(target!) && moveModule(target!, dest.bay, dest.level, MOVE_TIME)) go('carry')
        else go('release')
      }
      break
    case 'carry':
      if (playerMode ? phaseT >= PLAYER_CARRY_TIME : !target!.moving) go('release')
      break
    case 'release':
      if (phaseT >= GRAB_TIME) go('return')
      break
    case 'return':
      if (phaseT >= RETURN_TIME) {
        nextMoveAt = randomMoveDelay()
        go('idle')
      }
      break
    case 'down':
      break // it stays down until round.ts starts a new round (reviveBoss)
    case 'spin':
      // the arm's own part lasts SPECIAL.spinTime either way; the carousel's floors carry on turning after
      if (attack === 'shuffle' && phaseT >= SPECIAL.shuffleAt && (shuffleGoal > 0 || shuffleQueue.length)) stepShuffle(Math.min(1, (phaseT - SPECIAL.shuffleAt) / SPECIAL.shuffleSpread))
      if (phaseT >= SPECIAL.spinTime) go('return')
      break
  }
}
