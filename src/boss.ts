import { engine, Entity, Transform, GltfContainer, Animator, ColliderLayer } from '@dcl/sdk/ecs'
import { Vector3, Quaternion } from '@dcl/sdk/math'
import { FLOOR_TOP, CENTER } from './floor'
import { buildSearchlight, updateSearchlight, spottedPlayers, setPursuing, setSearchlightOn } from './searchlight'
import { wreckArm, restoreArm, Piece } from './wreck'
import { canPlace, moveModule, allModules, moduleWorldPose, routeCount, getModule, Module, MODEL_FLIP, R_DECK, R_WALL, cancelClimb, strandsNeighbour } from './modules'
import { isHeadless, isLeader, myId, playerPosition } from './sync'
import { movePlayerTo } from '~system/RestrictedActions'
import { AGGRO, BOSS, CLIMB, COLLISION, GRAB, PLATFORM_MOVES, SEARCH } from './config'
import { sharedNow } from './clock'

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
// one of the glowing cores let into the hand (blender/weapons.py models the core).
export type HitZone = 'arm' | 'hand' | 'weak'
const zones = new Map<Entity, HitZone>()

/** Which part of the boss is this entity, if any? */
export function bossZone(entity: Entity): HitZone | undefined {
  return zones.get(entity)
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
  Transform.getMutable(rig.wrist).rotation = Quaternion.fromEulerDegrees(p.W, 0, 0)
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

type Phase = 'idle' | 'reach' | 'grab' | 'carry' | 'release' | 'return' | 'down'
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
export function setBossFighting(on: boolean) {
  fighting = on
}

/** Server only: the door is opening. Full health, sized for the players who are here. */
export function startBossFight(players: number) {
  if (!isLeader()) return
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
  if (by && playerPosition(by) && !inArena(by)) return // known to be in the lab (someone whose place is not known still counts)
  health.hp = Math.max(0, health.hp - amount)
  healthDirty = true
  if (by) threat.set(by, (threat.get(by) ?? 0) + amount)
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

const PHASE_CLIP: Partial<Record<Phase, HandClip>> = { idle: 'Idle', reach: 'Open', grab: 'Grab', release: 'Release', down: 'Release' }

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
    mode,
    targetId: target?.id ?? 0,
    victim,
    caught: [caughtAt.x, caughtAt.y, caughtAt.z],
    dest: [dest.bay, dest.level]
  }
  bossDirty = true
}

const PHASES: Phase[] = ['idle', 'reach', 'grab', 'carry', 'release', 'return', 'down']

/** Scenes: pick up the server's latest phase change. */
function followLeader() {
  const s = wire
  if (s.seq === bossSeq && s.e === bossEpoch) return
  liveChange = bossEpoch !== 0 // the first word from the server describes what was already going on
  bossSeq = s.seq
  bossEpoch = s.e
  mode = s.mode === 'player' ? 'player' : 'module'
  target = getModule(s.targetId)
  victim = s.victim
  caughtAt = Vector3.create(s.caught[0], s.caught[1], s.caught[2])
  dest = { bay: s.dest[0], level: s.dest[1] }
  const known = mode === 'player' ? !!victim : !!target
  const next = PHASES.indexOf(s.phase as Phase) >= 0 ? (s.phase as Phase) : 'return'
  enter(known || next === 'idle' || next === 'return' || next === 'down' ? next : 'return')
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
  }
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
  switch (phase) {
    case 'idle':
      // always searching: whoever is hurting it comes first, then anyone the light has caught, otherwise the odd platform move
      if (fighting && phaseT > SPOT_REACT && (pickAttacker() || pickSpotted())) go('reach') // between fights it searches but goes for nobody
      else if (phaseT > nextMoveAt && pickPlatformMove()) go('reach')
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
  }
}
