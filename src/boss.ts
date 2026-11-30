import { engine, Entity, Transform, GltfContainer, Animator, ColliderLayer, MeshCollider, MeshRenderer, Material } from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color4 } from '@dcl/sdk/math'
import { FLOOR_TOP, CENTER } from './floor'
import { buildSearchlight, updateSearchlight, spottedPlayers, setPursuing, setSearchlightOn } from './searchlight'
import { wreckArm, restoreArm, Piece } from './wreck'
import { canPlace, moveModule, allModules, moduleWorldPose, routeCount, getModule, Module, MODEL_FLIP, R_DECK, R_WALL, cancelClimb, strandsNeighbour, spinFloor, spinTime, RING_LEVELS, MAX_LEVEL } from './modules'
import { isHeadless, isLeader, myId, playerPosition, scenePlayers } from './sync'
import { movePlayerTo } from '~system/RestrictedActions'
import { AGGRO, BOSS, CAROUSEL, CLIMB, COLLISION, GRAB, PLATFORM_MOVES, SEARCH, SPECIAL } from './config'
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
// one of the red eyes and vents modelled into the arm (EYE_SPOTS). Nine in all.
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
type EyeSpot = { joint: 'turret' | 'elbow' | 'wrist'; at: [number, number, number]; size: [number, number, number] }
const EYE_SPOTS: EyeSpot[] = [
  { joint: 'turret', at: [0, 2.4, -9.0], size: [3.0, 3.0, 1.2] }, // the turret's big eye
  { joint: 'elbow', at: [0, 18.8, -2.8], size: [1.7, 1.7, 0.9] }, // the eye at the elbow
  { joint: 'wrist', at: [0, 2.3, 2.0], size: [3.6, 2.6, 1.0] }, // the sensor cluster on the palm: one big eye, two small
  { joint: 'wrist', at: [4.35, 4.28, 0.55], size: [0.9, 6.2, 0.9] }, // the heat vents down each side of the palm
  { joint: 'wrist', at: [-4.35, 4.28, 0.55], size: [0.9, 6.2, 0.9] }
]

function buildEyeSpots(joints: { turret: Entity; elbow: Entity; wrist: Entity }) {
  const z = BOSS.eyesFlipZ ? -1 : 1
  for (const spot of EYE_SPOTS) {
    const e = engine.addEntity()
    Transform.create(e, {
      parent: joints[spot.joint],
      position: Vector3.create(spot.at[0], spot.at[1], spot.at[2] * z),
      scale: Vector3.create(...spot.size)
    })
    MeshCollider.setBox(e, ColliderLayer.CL_POINTER) // shots only: nobody bumps into it
    zones.set(e, 'weak')
    // its shutter: an armour plate that slams over the glow while it is offline
    const shutter = engine.addEntity()
    const size = Vector3.create(spot.size[0] * 1.04, spot.size[1] * 1.04, spot.size[2] * 1.04)
    Transform.create(shutter, { parent: joints[spot.joint], position: Vector3.create(spot.at[0], spot.at[1], spot.at[2] * z), scale: Vector3.Zero() })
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
  return EYE_SPOTS[i - WEAK_SPOTS.length].joint === 'wrist' ? 'hand' : 'arm'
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
  engine.addSystem(bossStep)
  return base
}

/** Play one of the hand's finger clips. Idle loops; the others play once and hold. */
export function playHandClip(clip: HandClip) {
  if (isHeadless()) return
  Animator.stopAllAnimations(rig.hand, false)
  Animator.playSingleAnimation(rig.hand, clip, true)
  Animator.getClip(rig.hand, clip).loop = clip === 'Idle'
}

function applyPose(p: ArmPose) {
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
  const hd = (handDeg * Math.PI) / 180
  const wx = dist - HAND_REACH * Math.sin(hd) // wrist, in the arm's vertical plane
  const wy = y - SHOULDER_WORLD_Y - HAND_REACH * Math.cos(hd)
  let d = Math.hypot(wx, wy)
  const lf = Math.min(Math.max(d - UPPER * 0.35, FORE), FORE + 3 * TELE_MAX)
  d = Math.min(Math.max(d, 1), UPPER + lf - 0.01)
  const inner = Math.acos((UPPER * UPPER + lf * lf - d * d) / (2 * UPPER * lf))
  const alpha = Math.acos(Math.min(1, (UPPER * UPPER + d * d - lf * lf) / (2 * UPPER * d)))
  const phi1 = Math.atan2(wx, wy) - alpha // upper arm, from vertical (elbow raised)
  const phi2 = phi1 + Math.PI - inner // forearm
  const deg = 180 / Math.PI
  return { T: yawToward(angle), S: phi1 * deg, E: (phi2 - phi1) * deg, W: handDeg - phi2 * deg, ext: lf - FORE }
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

/** Is anyone standing on (or climbing) this piece? */
function someoneOn(mod: Module): boolean {
  const seen = moduleWorldPose(mod)
  const top = mod.y + (mod.kind === 'walkway' || mod.kind === 'platform' ? 2.5 : (mod.span + 1) * 6.2)
  for (const p of scenePlayers()) {
    const dx = p.pos.x - CENTER
    const dz = p.pos.z - CENTER
    let d = Math.atan2(dz, dx) - seen.angle
    d = Math.atan2(Math.sin(d), Math.cos(d))
    const r = Math.hypot(dx, dz)
    if (Math.abs(d) < (7 * Math.PI) / 180 && r > R_DECK - 4 && p.pos.y > mod.y - 1 && p.pos.y < top) return true
  }
  return false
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
  // never one whose neighbour would be left hanging on its own, and never one the routes depend on
  return !m.fixed && !m.moving && m.level <= BOSS_MAX_LEVEL && !strandsNeighbour(m) && routeCount(m.id, MIN_ROUTES) >= MIN_ROUTES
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
  return mode === 'player' && (phase === 'reach' || phase === 'grab' || phase === 'carry') ? victim : ''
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
  return !!me && mode === 'player' && victim === me && (phase === 'reach' || phase === 'grab')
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
  health.hp = Math.max(0, health.hp - amount)
  healthDirty = true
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
  setPursuing(mode === 'player' && (next === 'reach' || next === 'grab' || next === 'carry'))
  const clip = PHASE_CLIP[next]
  if (clip) playHandClip(clip)
  if (next === 'spin' && was !== 'spin' && !isHeadless()) {
    playSound('power_up', { pitch: 0.55, volume: 1 })
    playSound('clamp', { volume: 1 })
  }
  if (next === 'idle') {
    target = undefined
    victim = ''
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

/** The arm, one step on. Scenes run this every frame; the server steps it itself (server.ts). */
export function bossStep(dt: number) {
  clock += dt
  phaseT += dt
  const leader = isLeader() // the server
  if (!leader) followLeader()
  if (leader) stepSpots(dt)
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
  if (phase === 'spin') spinDeg = (spinDeg + SPECIAL.spinSpeed * Math.min(1, phaseT) * dt) % 360
  else spinDeg = 0
  applyPose(current)
  const grabbing = phase === 'reach' || phase === 'grab' || phase === 'carry' || phase === 'release'
  setHandSolid(COLLISION.hand && !(COLLISION.handGhostWhileGrabbing && grabbing))
  updateSearchlight(dt, { turretPos: Vector3.create(CENTER, FLOOR_TOP + TURRET_Y, CENTER), ...current })
  carryMe(dt)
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
  switch (phase) {
    case 'idle':
      // always searching: whoever is hurting it comes first, then anyone the light has caught, otherwise the odd platform move
      if (fighting && phaseT > SPOT_REACT && (pickAttacker() || pickSpotted())) go('reach') // between fights it searches but goes for nobody
      else if (PLATFORM_MOVES.armEnabled && phaseT > nextMoveAt && !wallBusy() && pickPlatformMove()) go('reach')
      break
    case 'reach':
      // reaching for a platform when somebody starts hurting it: it turns on them instead
      if (!playerMode && fighting && pickAttacker()) {
        go('reach')
        break
      }
      if (phaseT >= REACH_TIME) {
        if (playerMode) caughtAt = victimPosition() // the hand commits to where they are now
        go('grab')
      }
      break
    case 'grab':
      if (phaseT >= GRAB_TIME) {
        if (playerMode) {
          // did they get away? only caught if they're still where the hand closed
          const p = playerPosition(victim)
          if (p && Vector3.distance(Vector3.create(p.x, p.y, p.z), caughtAt) <= CATCH_RADIUS) {
            caughtAt = Vector3.create(p.x, p.y, p.z)
            go('carry')
          } else go('release')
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
