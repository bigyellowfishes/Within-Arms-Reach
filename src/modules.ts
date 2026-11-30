import {
  engine,
  Entity,
  Transform,
  GltfContainer,
  ColliderLayer,
  inputSystem,
  pointerEventsSystem,
  InputAction,
  InputModifier,
  MeshCollider,
  MeshRenderer,
  Material,
  MaterialTransparencyMode
} from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color4, Color3 } from '@dcl/sdk/math'
import { movePlayerTo, triggerSceneEmote, stopEmote } from '~system/RestrictedActions'
import { CENTER } from './floor'
import { isHeadless } from './sync'
import { CLIMB, LADDER, LIFT, UNLOCK } from './config'
import { sharedNow } from './clock'

// ============================================================================================
// Modular wall structures: walkways, platforms, stairs, ladders and lifts on a curved grid that
// hugs the lab wall. Models come from blender/modules.py; keep the grid constants in sync.
//
//   Bays    BAYS slices of BAY_DEG degrees around the wall
//   Levels  LEVEL_H apart from the outer walkway (level 0, LEVEL0 = 4m). Level 3 is the fixed
//           ring catwalk at the blast gates (22.4m), where players spawn.
//   Rings   CLIMB.ringLevels are fixed ring catwalks all the way round. They never move, so they
//           are safe ground, checkpoints, and a deck that every route has to cross.
//   Band    ONE band, against the wall (R_DECK..R_WALL). Nothing is built in front of it.
//           Walkways are decks. Stairs, ladders and lifts are one-bay towers with their own decks.
//   A connector in bay b at level L links the deck at (b, L) with the deck at (b, L+1).
//
// Everything except the rings can be moved with moveModule(); the boss drives that.
// ============================================================================================

export const BAYS = 40
export const BAY_DEG = 360 / BAYS
export const LEVEL0 = 4
export const LEVEL_H = (22.4 - LEVEL0) / 3
export const RING_LEVEL = 3
export const MAX_LEVEL = CLIMB.topLevel // highest deck level
/** Fixed ring catwalks, lowest first. Only levels from the spawn ring up to the top count. */
export const RING_LEVELS = CLIMB.ringLevels.filter((l) => l >= RING_LEVEL && l <= MAX_LEVEL)
export const isRing = (level: number) => RING_LEVELS.indexOf(level) >= 0
export const R_DECK = 57.1 // front edge of the deck band
export const R_BACK = 62.1 // back edge beam of the deck band
export const R_WALL = 63.1 // the wall face: a cover plate and the deck's collision carry on back to here
// Every module model is built around the arena centre, already curved into place for the bay at
// angle 0. Putting it in bay b is just a rotation about the centre, so it always follows the
// wall's curve whichever way the engine orients imported models.
const DOOR_ANGLES = [0, 90, 180, 270]

export type ModuleKind = 'walkway' | 'platform' | 'stairs' | 'ladder' | 'lift'

const MODEL = 'assets/models/kit/'
const SRC = {
  walkway: MODEL + 'mod_walkway.gltf',
  stairsA: MODEL + 'mod_stairs_a.gltf',
  stairsB: MODEL + 'mod_stairs_b.gltf',
  ladderA: MODEL + 'mod_ladder_a.gltf',
  ladderB: MODEL + 'mod_ladder_b.gltf',
  liftFrame: ['', MODEL + 'mod_lift_frame_1.gltf', MODEL + 'mod_lift_frame_2.gltf', MODEL + 'mod_lift_frame_3.gltf'],
  liftCar: MODEL + 'mod_lift_car.gltf'
}

export type Module = {
  id: number
  kind: ModuleKind
  bay: number
  level: number
  entity: Entity
  car?: Entity
  /** ladders: the box you click to climb */
  clickBox?: Entity
  variant: number
  /** levels a lift climbs (1-3); 1 for everything else */
  span: number
  /** part of the permanent structure: the boss never moves it */
  fixed?: boolean
  moving?: { fromBay: number; fromLevel: number; t: number; duration: number; drop?: boolean; spin?: boolean }
  /** where it is right now (radians around the arena in placement terms, and floor height) */
  angle: number
  y: number
  /** how far it's currently pulled out from the wall toward the arena centre (metres) */
  pull: number
}

const modules = new Map<number, Module>()
const deckCells = new Map<string, number>()
let nextId = 1

// Which way the engine turns Blender models: 180 means a model's +X ends up pointing along -X.
// Modules don't care (they rotate about the arena centre), but anything that has to find them in
// the world does: a module placed at angle a is actually seen at a + MODEL_FLIP. The boss uses this
// to aim its hand. If the boss reaches for empty wall opposite the module it's moving, set it to 0.
export const MODEL_FLIP = 180

/** Where a module actually is in the world right now: angle (radians, from +X toward +Z) and height. */
export function moduleWorldPose(mod: Module) {
  return { angle: mod.angle + (MODEL_FLIP * Math.PI) / 180, y: mod.y, pull: mod.pull }
}

// ------------------------------------------------------------------ grid helpers
const key = (b: number, l: number) => `${b}:${l}`
const wrap = (b: number) => ((b % BAYS) + BAYS) % BAYS
export const levelY = (level: number) => LEVEL0 + level * LEVEL_H
const bayAngle = (bay: number) => ((bay + 0.5) * BAY_DEG * Math.PI) / 180

function polar(r: number, angle: number, y: number) {
  return Vector3.create(CENTER + r * Math.cos(angle), y, CENTER + r * Math.sin(angle))
}

function slotTransform(angle: number, y: number, pull = 0) {
  // pull slides the whole module straight in from the wall toward the centre (where it's seen)
  const seen = angle + (MODEL_FLIP * Math.PI) / 180
  return {
    position: Vector3.create(CENTER - pull * Math.cos(seen), y, CENTER - pull * Math.sin(seen)),
    rotation: Quaternion.fromEulerDegrees(0, (-angle * 180) / Math.PI, 0)
  }
}

// Which slots a piece fills. There is one band, against the wall, and nothing is built in front
// of it. A walkway is one deck. Stairs, ladders and lifts are one-bay towers: they bring their own
// deck at the foot and at the head (lifts: at every level they serve), with the stairwell, hatch
// or shaft cut through the upper ones, so they fill a slot at each of those levels.
function cellsFor(kind: ModuleKind, b: number, l: number, span = 1) {
  const deck: string[] = []
  const top = kind === 'walkway' || kind === 'platform' ? l : l + (kind === 'lift' ? span : 1)
  for (let k = l; k <= top; k++) deck.push(key(b, k))
  return { deck, front: [] as string[] }
}

function blockedByGate(b: number, l: number) {
  // decks just above the ring would hang in front of the blast gates (22.4-32m)
  if (l !== RING_LEVEL + 1) return false
  const centre = (b + 0.5) * BAY_DEG
  return DOOR_ANGLES.some((d) => Math.abs(((centre - d + 540) % 360) - 180) < 3.75 + BAY_DEG / 2)
}

/** Is there something to stand on at deck cell (b, l)? (floor, ring, or a deck module) */
export function hasDeck(b: number, l: number) {
  return l === 0 || isRing(l) || deckCells.has(key(wrap(b), l))
}

export function canPlace(kind: ModuleKind, bay: number, level: number, ignoreId?: number, span = 1) {
  const b = wrap(bay)
  const isDeck = kind === 'walkway' || kind === 'platform'
  if (!isDeck && kind !== 'lift') span = 1
  // nothing below the spawn ring: decks start one level above it, towers start from it.
  // A ring level is already a deck all the way round, so no loose walkway goes there. (A tower
  // may: its own decks take the place of the ring's in that bay.)
  if (isDeck && (level <= RING_LEVEL || isRing(level) || level > MAX_LEVEL)) return false
  if (!isDeck && (level < RING_LEVEL || level + span > MAX_LEVEL)) return false
  // a lift stops at the next ring up: it never runs on past it into the floor above, so each
  // floor (ring to ring) is complete in itself and can turn on its own (spinFloor)
  if (kind === 'lift' && RING_LEVELS.some((r) => r > level && r < level + span)) return false
  // decks just above the spawn ring would hang in front of the blast gates
  const top = isDeck ? level : level + span
  if (level <= RING_LEVEL + 1 && top >= RING_LEVEL + 1 && blockedByGate(b, RING_LEVEL + 1)) return false
  const cells = cellsFor(kind, b, level, span)
  if (!cells.deck.every((k) => !deckCells.has(k) || deckCells.get(k) === ignoreId)) return false
  // nothing may hang on its own: its foot has to stand on a ring level or meet a deck beside it
  return footJoined(b, level, ignoreId)
}

/** Is there a deck for a piece's foot at (b, level) to join on to: a ring, or a deck in the bay either side? */
function footJoined(b: number, level: number, ...ignore: (number | undefined)[]) {
  if (isRing(level)) return true
  return [b - 1, b + 1].some((n) => {
    const id = deckCells.get(key(wrap(n), level))
    return id !== undefined && ignore.indexOf(id) < 0 && !modules.get(id)?.moving
  })
}

/** Would taking this piece away leave one beside it hanging on its own? */
export function strandsNeighbour(mod: Module): boolean {
  const seen = new Set<number>()
  for (let l = mod.level; l <= mod.level + (mod.kind === 'walkway' || mod.kind === 'platform' ? 0 : mod.span); l++) {
    for (const n of [mod.bay - 1, mod.bay + 1]) {
      const id = deckCells.get(key(wrap(n), l))
      if (id === undefined || id === mod.id || seen.has(id)) continue
      seen.add(id)
      const other = modules.get(id)!
      if (other.level === l && !footJoined(other.bay, other.level, mod.id, other.id)) return true
    }
  }
  return false
}

// The ring catwalks are rows of walkway decks, one per bay, that never move. Where a tower
// stands on a ring level its own deck takes that bay's place; when it leaves, the ring's deck
// comes back. So a ring is always whole.
const ringDecks = new Map<string, Entity>()
function refreshRing(keys: string[]) {
  for (const k of keys) {
    const [b, l] = k.split(':').map(Number)
    if (!isRing(l)) continue
    const have = ringDecks.get(k)
    const occupant = deckCells.get(k) // a tower on a floor that is turning: the ring keeps its deck under it
    if (occupant !== undefined && !modules.get(occupant)?.moving?.spin) {
      if (have !== undefined) {
        engine.removeEntity(have)
        ringDecks.delete(k)
      }
    } else if (have === undefined) {
      const e = engine.addEntity()
      Transform.create(e, slotTransform(bayAngle(b), levelY(l)))
      gltf(e, SRC.walkway)
      ringDecks.set(k, e)
    }
  }
}

function claim(mod: Module) {
  const cells = cellsFor(mod.kind, mod.bay, mod.level, mod.span)
  cells.deck.forEach((k) => deckCells.set(k, mod.id))
  refreshRing(cells.deck)
}

function release(mod: Module) {
  const cells = cellsFor(mod.kind, mod.bay, mod.level, mod.span)
  cells.deck.forEach((k) => deckCells.get(k) === mod.id && deckCells.delete(k))
  refreshRing(cells.deck)
}

// ------------------------------------------------------------------ placing modules
function gltf(entity: Entity, src: string) {
  if (isHeadless()) return // the server keeps the wall's layout but has nothing to show
  GltfContainer.create(entity, {
    src,
    // The visible meshes are detail to look at. Every kit piece carries simple invisible
    // *_collider meshes, and players walk on, bump into and click those alone.
    visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
    invisibleMeshesCollisionMask: ColliderLayer.CL_PHYSICS | ColliderLayer.CL_POINTER
  })
}

export function placeModule(kind: ModuleKind, bay: number, level: number, variant = 0, span = 1, fixed = false): Module | undefined {
  const b = wrap(bay)
  if (kind !== 'lift') span = 1
  if (!fixed && !canPlace(kind, b, level, undefined, span)) return undefined
  const entity = engine.addEntity()
  Transform.create(entity, slotTransform(bayAngle(b), levelY(level)))
  const mod: Module = { id: nextId++, kind, bay: b, level, entity, variant, span, fixed, angle: bayAngle(b), y: levelY(level), pull: 0 }

  if (kind === 'walkway') gltf(entity, SRC.walkway)
  if (kind === 'platform') gltf(entity, SRC.walkway) // there is no separate platform piece any more
  if (kind === 'stairs') gltf(entity, variant % 2 ? SRC.stairsB : SRC.stairsA)
  if (kind === 'ladder') {
    gltf(entity, variant % 2 ? SRC.ladderB : SRC.ladderA)
  }
  if (kind === 'ladder' && !isHeadless()) {
    // a box round the rungs to click on (the module's own collision is mostly deck)
    const a = ladderSide(mod) * (LADDER_OFF / LADDER_R)
    const box = engine.addEntity()
    Transform.create(box, {
      parent: entity,
      position: Vector3.create(-LADDER_R * Math.cos(a), LEVEL_H / 2 + 0.5, -LADDER_R * Math.sin(a)), // model space: see MODEL_FLIP
      scale: Vector3.create(0.8, LEVEL_H + 1, 0.3)
    })
    MeshCollider.setBox(box, ColliderLayer.CL_POINTER)
    pointerEventsSystem.onPointerDown(
      { entity: box, opts: { button: InputAction.IA_POINTER, hoverText: 'Climb up (or walk into it)', maxDistance: 10 } },
      () => clickLadder(mod)
    )
    mod.clickBox = box
  }
  if (kind === 'lift') {
    gltf(entity, SRC.liftFrame[span])
    const car = engine.addEntity()
    Transform.create(car, { parent: entity })
    gltf(car, SRC.liftCar)
    mod.car = car
  }
  modules.set(mod.id, mod)
  claim(mod)
  return mod
}

/** One ring catwalk per ring level. The model is built at the spawn ring's height, so the others are lifted. */
export function buildRingCatwalks() {
  const all: string[] = []
  for (const l of RING_LEVELS) for (let b = 0; b < BAYS; b++) all.push(key(b, l))
  refreshRing(all)
}

// ------------------------------------------------------------------ ladders
// A ladder is a one-bay tower: a deck at its foot and a deck at its head, which it comes up
// through by a hatch. Its rungs run in and out from the wall, so it is
// climbed side-on: facing along the wall one way (variant even) or the other (variant odd).
// Avatars can't climb on their own, so a climb is staged:
//   1. approach  the player is slid to the rungs, facing them, and their movement keys go off
//   2. ride      a small invisible step under their feet carries them up through the hatch (or
//                down from it) while the climbing emote loops (assets/emotes/ladder_*_emote.glb,
//                made by blender/ladder_emote.py). The emote is timed to LADDER.climbSpeed.
//   3. leave     at the head they are slid sideways off the hatch onto the deck; at the foot
//                they are simply standing on the deck. Either way they get their keys back.
// Start one by clicking the ladder, or by walking into its foot or its head.
// Why this way: the engine drops an emote the moment the player is teleported or presses a
// movement key, so a climb made of small teleports can never show one.
// These three match blender/modules.py (LADDER_R, LADDER_OFF, LADDER_STAND):
const LADDER_R = R_DECK + 1.7 // the ladder's distance from the arena centre
const LADDER_OFF = 0.6 // metres along the wall from the bay centre to the rungs
const LADDER_STAND = 0.4 // the climber's body is this far in front of the rungs
const CLIMB_SPEED = LADDER.climbSpeed // metres per second
const SLIDE_TIME = 0.28 // seconds to slide on to and off the ladder
const LADDER_EMOTE = { up: 'assets/emotes/ladder_up_emote.glb', down: 'assets/emotes/ladder_down_emote.glb' }
type Climb = { mod: Module; dir: 1 | -1; y: number; stage: 'approach' | 'ride' | 'leave'; t: number; step: Entity }
let climb: Climb | undefined
let climbCooldown = 0

/** +1 or -1: which way along the wall this ladder's climber faces. */
function ladderSide(mod: Module) {
  return mod.variant % 2 ? -1 : 1
}
/** A point on this ladder's line: `along` metres past the rungs in the direction the climber faces. */
function ladderPoint(mod: Module, along: number, y: number, r = LADDER_R) {
  const w = moduleWorldPose(mod)
  return polar(r, w.angle + (ladderSide(mod) * (LADDER_OFF + along)) / LADDER_R, y)
}

const lockKeys = () =>
  InputModifier.createOrReplace(engine.PlayerEntity, {
    mode: InputModifier.Mode.Standard({ disableWalk: true, disableJog: true, disableRun: true, disableJump: true, disableDoubleJump: true, disableGliding: true })
  })
const freeKeys = () => InputModifier.deleteFrom(engine.PlayerEntity)

function placeStep(c: Climb) {
  // the step's top face is exactly at the player's feet
  Transform.getMutable(c.step).position = ladderPoint(c.mod, -LADDER_STAND, c.y - 0.1)
}

function startClimb(mod: Module, dir: 1 | -1) {
  if (climb || mod.moving) return
  if (dir < 0 && !LADDER.climbDown) return // ladders only go up: the way down is a drop, stairs or a lift
  if (dir > 0 && sealLevel !== undefined && mod.level + 1 >= sealLevel) return sealBlocked() // the floors above are shut
  const w = moduleWorldPose(mod)
  const y = dir > 0 ? w.y : w.y + LEVEL_H
  const step = engine.addEntity()
  Transform.create(step, { scale: Vector3.create(1.1, 0.2, 1.1) })
  MeshCollider.setBox(step, ColliderLayer.CL_PHYSICS)
  climb = { mod, dir, y, stage: 'approach', t: 0, step }
  placeStep(climb)
  lockKeys()
  const mine = climb
  console.log(`Ladder: climbing ${dir > 0 ? 'up' : 'down'} module ${mod.id}`)
  movePlayerTo({
    newRelativePosition: ladderPoint(mod, -LADDER_STAND, y),
    avatarTarget: ladderPoint(mod, 3, y), // face the rungs
    duration: SLIDE_TIME
  })
    .catch((e) => console.log('Ladder approach failed', e))
    .then(() => beginRide(mine))
}

function beginRide(c: Climb) {
  if (climb !== c || c.stage !== 'approach') return
  c.stage = 'ride'
  c.t = 0
  triggerSceneEmote({ src: c.dir > 0 ? LADDER_EMOTE.up : LADDER_EMOTE.down, loop: true }).catch((e) => console.log('Ladder emote failed', e))
}

function endClimb(cooldown: number) {
  if (!climb) return
  engine.removeEntity(climb.step)
  climb = undefined
  climbCooldown = cooldown
  freeKeys()
}

/** Stop a climb where it is and hand control back (the ladder was taken, or the boss has the player). */
export function cancelClimb() {
  if (!climb) return
  endClimb(1)
  stopEmote({}).catch(() => {})
}

/** Click a ladder: go up it from the lower half, down it from the upper half (if ladders go down: LADDER.climbDown). */
function clickLadder(mod: Module) {
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (!player || climb) return
  startClimb(mod, player.position.y < moduleWorldPose(mod).y + LEVEL_H / 2 ? 1 : -1)
}

/** Is the player walking into the foot or the head of a ladder? */
function walkedIntoLadder(p: Vector3, facing: Vector3): { mod: Module; dir: 1 | -1 } | undefined {
  for (const m of modules.values()) {
    if (m.kind !== 'ladder' || m.moving) continue
    const rungs = ladderPoint(m, 0, 0)
    const dx = rungs.x - p.x
    const dz = rungs.z - p.z
    const dist = Math.hypot(dx, dz)
    if (dist > 1.2 || dist < 0.01) continue
    if ((facing.x * dx + facing.z * dz) / dist < 0.5) continue // not heading for it
    if (Math.abs(p.y - m.y) < 1.0) return { mod: m, dir: 1 }
    if (Math.abs(p.y - (m.y + LEVEL_H)) < 1.0) return { mod: m, dir: -1 }
  }
  return undefined
}

function ladderSystem(dt: number) {
  climbCooldown = Math.max(0, climbCooldown - dt)
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (!player) return
  if (!climb) {
    if (climbCooldown > 0 || !inputSystem.isPressed(InputAction.IA_FORWARD)) return
    const hit = walkedIntoLadder(player.position, Vector3.rotate(Vector3.Forward(), player.rotation))
    if (hit) startClimb(hit.mod, hit.dir)
    return
  }
  const c = climb
  if (c.mod.moving || isRemoved(c.mod)) return cancelClimb() // the boss has taken this ladder (or the wall was rebuilt)
  c.t += dt
  if (c.stage === 'approach') {
    if (c.t > SLIDE_TIME + 0.4) beginRide(c) // in case the slide never reported back
    return
  }
  if (c.stage === 'leave') {
    if (c.t > SLIDE_TIME + 0.15) endClimb(0.8)
    return
  }

  // ---- riding the rungs
  const base = c.mod.y
  const top = c.mod.y + LEVEL_H
  c.y += c.dir * CLIMB_SPEED * dt
  if (c.dir > 0 ? c.y < top : c.y > base) return placeStep(c)
  c.y = c.dir > 0 ? top : base
  placeStep(c)
  stopEmote({}).catch(() => {})
  if (c.dir < 0) {
    console.log('Ladder: down at the foot')
    return endClimb(0.8) // already standing on the foot deck
  }
  // up through the hatch: step sideways off it, toward the wall, onto the head deck
  c.stage = 'leave'
  c.t = 0
  console.log('Ladder: stepping off at the head')
  movePlayerTo({ newRelativePosition: ladderPoint(c.mod, -LADDER_STAND, top, LADDER_R + 1.35), duration: SLIDE_TIME }).catch((e) =>
    console.log('Ladder step-off failed', e)
  )
}

// ------------------------------------------------------------------ moving modules
// A move has three stages: pull the module out from the wall toward the arm, carry it sideways
// (and up or down) to its new bay, then push it back into the wall.
const PULL_OUT = 8 // metres pulled toward the arena centre
/**
 * Pieces moving at the same time travel at one of three depths out from the wall (6, 8.8 and
 * 11.6 metres), by id, so that neighbours sliding past each other do not pass through each other.
 * The same on the server and in every scene.
 */
const pullLane = (mod: { id: number }) => 0.75 + 0.35 * (mod.id % 3)
const LIFT_UP = 2 // and raised a little while it's out
const PULL_END = 0.3 // fraction of the move spent pulling out ...
const SLIDE_END = 0.72 // ... then sliding sideways, then pushing back in

/** Move a module to another cell: it lifts, swings round the wall to its new bay and settles.
 *  Returns false if the target isn't valid. */
export function moveModule(mod: Module, bay: number, level: number, duration = 5): boolean {
  const b = wrap(bay)
  if (mod.moving || !canPlace(mod.kind, b, level, mod.id, mod.span)) return false
  startMove(mod, b, level, duration)
  publishMove(mod, duration)
  return true
}

/** Grab a module and drop it into the portal, where it's destroyed. Returns false if it's busy. */
export function dropModule(mod: Module, duration = 9): boolean {
  if (mod.moving || mod.fixed || !modules.has(mod.id)) return false
  startDrop(mod, duration)
  publishDrop(mod, duration)
  return true
}

function startDrop(mod: Module, duration: number) {
  if (mod.moving) landNow(mod)
  mod.moving = { fromBay: mod.bay, fromLevel: mod.level, t: 0, duration, drop: true }
}

function startMove(mod: Module, bay: number, level: number, duration: number, spin = false) {
  if (mod.moving) landNow(mod) // a newer move arrived before the last one finished
  release(mod)
  const from = { fromBay: mod.bay, fromLevel: mod.level }
  mod.bay = bay
  mod.level = level
  mod.moving = { ...from, t: 0, duration, spin }
  claim(mod) // reserve the destination straight away
}

function landNow(mod: Module) {
  mod.moving = undefined
  mod.pull = 0
  mod.angle = bayAngle(mod.bay)
  mod.y = levelY(mod.level)
  const t = slotTransform(mod.angle, mod.y)
  const tr = Transform.getMutable(mod.entity)
  tr.position = t.position
  tr.rotation = t.rotation
}

export function getModule(id: number) {
  return modules.get(id)
}

// ------------------------------------------------------------------ multiplayer sync of the wall
// The starting layout is built from a fixed seed, so it's identical for everyone, and module ids
// match. After that, every move the server makes goes out in the wall message with the full
// layout. Several pieces can be on the move at once (the wall rearranges itself while the arm
// moves pieces too), and two moves can go out before a scene next looks, so the last few moves
// are kept in a short list: scenes animate every one they have not seen yet. Anyone who joined
// late, or has missed more moves than the list holds, snaps to the layout instead.
type WallWire = {
  /** When this server started: a restarted server counts from 1 again, and this tells the two apart. */
  e: number
  seq: number
  cells: number[] // id, bay, level for every module
  recent: number[] // the latest moves, oldest first: seq, id, bay (or DROP), level, milliseconds
  /** How many times the wall has been rebuilt since the server started (a new round's wall: see rebuildWall). */
  b?: number
}
// How many moves the list holds: enough for the arm's special attack, which moves most of the
// wall within a couple of seconds. (With too short a list, scenes miss moves and snap the whole
// wall into place instead of showing the pieces travel.)
const RECENT_MOVES = 120
const MOVE_FIELDS = 5
const EPOCH = Date.now()
let wire: WallWire = { e: 0, seq: 0, cells: [], recent: [] }
let wallSeq = 0
let wallEpoch = 0
let wallDirty = true
let wallBuild = 0 // how many times the wall has been rebuilt (the server's count; scenes follow it)
let dropQueue: { at: number; id: number }[] = [] // server: pieces still to go into the portal (dropEverything)

/** Server: the wall as it goes out in the wall message. */
export function wallWire(): string {
  if (wire.e !== EPOCH) wire = { e: EPOCH, b: wallBuild, seq: wallSeq, cells: encodeCells(), recent: [] } // nothing has moved yet
  return JSON.stringify(wire)
}

/** Server: has a piece of the wall been moved since this was last asked? */
export function takeWallDirty(): boolean {
  const was = wallDirty
  wallDirty = false
  return was
}

/** Scene: the server's wall message has arrived. */
export function applyWallWire(json: string) {
  try {
    const w = JSON.parse(json) as WallWire
    if (w && typeof w.seq === 'number' && Array.isArray(w.cells) && Array.isArray(w.recent)) wire = w
  } catch {
    // a message this scene cannot read: keep what it had
  }
}

function encodeCells(skipId = 0) {
  const out: number[] = []
  for (const m of modules.values()) if (m.id !== skipId) out.push(m.id, m.bay, m.level)
  return out
}

function applyCells(cells: readonly number[]) {
  const targets: [Module, number, number][] = []
  const keep = new Set<number>()
  for (let i = 0; i + 2 < cells.length; i += 3) {
    keep.add(cells[i])
    const m = modules.get(cells[i])
    if (m) targets.push([m, cells[i + 1], cells[i + 2]])
  }
  // anything missing from the layout has already been dropped into the portal
  for (const m of [...modules.values()]) if (!keep.has(m.id)) removeModule(m)
  for (const [m] of targets) release(m)
  for (const [m, b, l] of targets) {
    m.bay = b
    m.level = l
    landNow(m)
  }
  for (const [m] of targets) claim(m)
}

const DROP = -1 // bay value meaning "dropped into the portal"

function publish(mod: Module, bay: number, level: number, duration: number, cells: number[]) {
  wallSeq += 1
  wallEpoch = EPOCH
  const recent = wire.e === EPOCH ? wire.recent : []
  wire = { e: EPOCH, b: wallBuild, seq: wallSeq, cells, recent: [...recent, wallSeq, mod.id, bay, level, Math.round(duration * 1000)].slice(-RECENT_MOVES * MOVE_FIELDS) }
  wallDirty = true
}

function publishMove(mod: Module, duration: number) {
  publish(mod, mod.bay, mod.level, duration, encodeCells())
}

function publishDrop(mod: Module, duration: number) {
  publish(mod, DROP, 0, duration, encodeCells(mod.id)) // the layout once it's gone
}

// ------------------------------------------------------------------ a new round's wall
// Every round starts with the whole wall back as it was built (the arm throws pieces away during a
// round, and a lost round drops the lot). The layout comes from a fixed seed, so the server and
// every scene build exactly the same pieces with the same ids; the wall message carries a build
// count (b), and a scene that sees a new one rebuilds too, then takes the layout as sent.

function resetLayout() {
  for (const m of [...modules.values()]) {
    m.moving = undefined
    removeModule(m)
  }
  nextId = 1
  if (BUILD_STARTING_LAYOUT) buildInitialLayout()
}

/** Server: put the whole wall back for a new round. */
export function rebuildWall() {
  dropQueue = []
  wallBuild += 1
  resetLayout()
  wallSeq += 1
  wallEpoch = EPOCH
  wire = { e: EPOCH, b: wallBuild, seq: wallSeq, cells: encodeCells(), recent: [] }
  wallDirty = true
}

/**
 * Server: the round is lost. Every piece of the wall goes into the portal, one after another in
 * no particular order, over `over` seconds (each drop then takes `each`).
 */
export function dropEverything(over = 5, each = 4.5) {
  const now = Date.now() / 1000
  const all = [...modules.values()].filter((m) => !m.fixed)
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[all[i], all[j]] = [all[j], all[i]]
  }
  dropQueue = all.map((m, i) => ({ at: now + (over * i) / Math.max(1, all.length), id: m.id }))
  dropEach = each
}
let dropEach = 4.5

function dropQueued() {
  if (!dropQueue.length) return
  const now = Date.now() / 1000
  let sent = 0
  while (dropQueue.length && dropQueue[0].at <= now && sent < 3) {
    const q = dropQueue.shift()!
    const m = modules.get(q.id)
    if (!m) continue
    if (m.moving) landNow(m)
    if (dropModule(m, dropEach)) sent++
  }
}

/** Scenes: catch up with the wall as the server last sent it. */
function followWall() {
  const s = wire
  if (s.e !== 0 && (s.b ?? 0) !== wallBuild) {
    // the server has rebuilt the wall for a new round: do the same, then take its layout
    wallBuild = s.b ?? 0
    resetLayout()
    applyCells(s.cells)
    wallSeq = s.seq
    wallEpoch = s.e
    return
  }
  if (s.e === 0 || (s.seq === wallSeq && s.e === wallEpoch)) return
  // every move since the last one this scene saw, in order, if the list still holds them all
  const steps: { mod: Module; bay: number; level: number; duration: number }[] = []
  let whole = s.e === wallEpoch && s.seq > wallSeq
  for (let q = wallSeq + 1; whole && q <= s.seq; q++) {
    let found = false
    for (let i = 0; i + MOVE_FIELDS <= s.recent.length; i += MOVE_FIELDS) {
      const mod = s.recent[i] === q ? modules.get(s.recent[i + 1]) : undefined
      if (!mod) continue
      steps.push({ mod, bay: s.recent[i + 2], level: s.recent[i + 3], duration: s.recent[i + 4] / 1000 })
      found = true
      break
    }
    whole = found
  }
  if (whole) {
    for (const step of steps) {
      if (step.bay === DROP) startDrop(step.mod, step.duration)
      else startMove(step.mod, step.bay, step.level, Math.abs(step.duration), step.duration < 0) // a negative time: a floor turning
    }
  } else applyCells(s.cells) // joined late or missed too many moves: jump straight to the current layout
  wallSeq = s.seq
  wallEpoch = s.e
}

// Dropping into the portal: the arm grips and shakes the module first (the players' chance to
// jump clear), hauls it out from the wall, carries it in over the portal, then sinks it and it's gone.
const DROP_SHAKE_END = 0.25 // fraction of the drop spent gripping and shaking
const DROP_HAUL_END = 0.42 // ... hauling it out from the wall
const DROP_CARRY_END = 0.72 // ... carrying it in over the portal, then sinking
const PORTAL_PULL = 16 // pulled this far in from the wall: out over the middle of the portal
const SINK_Y = -2 // sinks to here, below the portal surface, then disappears

function dropStep(mod: Module, m: NonNullable<Module['moving']>) {
  const ease = (x: number) => {
    const c = Math.min(1, Math.max(0, x))
    return c * c * (3 - 2 * c)
  }
  const now = Date.now() / 1000
  const shaking = m.t < DROP_SHAKE_END ? 1 : 0
  const jolt = shaking * (Math.sin(now * 41) * 0.25 + Math.sin(now * 67) * 0.15)
  const haul = ease((m.t - DROP_SHAKE_END) / (DROP_HAUL_END - DROP_SHAKE_END))
  const carry = ease((m.t - DROP_HAUL_END) / (DROP_CARRY_END - DROP_HAUL_END))
  const sink = ease((m.t - DROP_CARRY_END) / (1 - DROP_CARRY_END))
  const base = levelY(m.fromLevel)
  mod.angle = bayAngle(m.fromBay)
  mod.pull = jolt + PULL_OUT * haul + (PORTAL_PULL - PULL_OUT) * carry
  mod.y = base + jolt * 0.6 + LIFT_UP * haul * (1 - sink) + (SINK_Y - base) * sink
  const t = slotTransform(mod.angle, mod.y, mod.pull)
  const tr = Transform.getMutable(mod.entity)
  tr.position = t.position
  tr.rotation = t.rotation
  if (m.t >= 1) {
    mod.moving = undefined
    removeModule(mod)
  }
}

function removeModule(mod: Module) {
  if (!modules.has(mod.id)) return
  release(mod)
  if (mod.car) engine.removeEntity(mod.car)
  if (mod.clickBox) engine.removeEntity(mod.clickBox)
  engine.removeEntity(mod.entity)
  modules.delete(mod.id)
}

export function isRemoved(mod: Module) {
  return !modules.has(mod.id)
}

/** The wall, one step on: pieces on the move travel. Scenes run this every frame; the server steps it itself (server.ts). */
export function wallStep(dt: number) {
  if (!isHeadless()) followWall()
  else dropQueued()
  for (const mod of modules.values()) {
    const m = mod.moving
    if (!m) continue
    m.t = Math.min(1, m.t + dt / m.duration)
    if (m.drop) {
      dropStep(mod, m)
      continue
    }
    const ease = (x: number) => {
      const c = Math.min(1, Math.max(0, x))
      return c * c * (3 - 2 * c)
    }
    // a floor turning slides along the wall (through empty bays only: see spinFloor); the others
    // come out from the wall, go round and go back in
    const out = m.spin ? 0 : m.t < SLIDE_END ? ease(m.t / PULL_END) : 1 - ease((m.t - SLIDE_END) / (1 - SLIDE_END))
    const slide = m.spin ? ease(m.t) : ease((m.t - PULL_END) / (SLIDE_END - PULL_END))
    let a0 = bayAngle(m.fromBay)
    let a1 = bayAngle(mod.bay)
    if (a1 - a0 > Math.PI) a1 -= 2 * Math.PI // go the short way round
    if (a0 - a1 > Math.PI) a1 += 2 * Math.PI
    const tr = Transform.getMutable(mod.entity)
    mod.angle = a0 + (a1 - a0) * slide
    // a turning floor rides a few centimetres low, so where its decks pass along a ring catwalk
    // they sit just under the ring's own and do not flicker against them
    mod.y = levelY(m.fromLevel) + (levelY(mod.level) - levelY(m.fromLevel)) * slide + (m.spin ? (m.t < 1 ? -SPIN_SINK : 0) : LIFT_UP * out)
    mod.pull = m.spin ? 0 : PULL_OUT * pullLane(mod) * out
    const t = slotTransform(mod.angle, mod.y, mod.pull)
    tr.position = t.position
    tr.rotation = t.rotation
    if (m.t >= 1) {
      mod.moving = undefined
      mod.pull = 0
      if (m.spin) refreshRing(cellsFor(mod.kind, mod.bay, mod.level, mod.span).deck) // the ring gives way to it now it has landed
    }
  }
}

// ------------------------------------------------------------------ a floor turning
// The arm's carousel attack. A "floor" is everything between two ring catwalks: the towers
// standing on the lower ring, the decks between, and the towers up to the next ring. (Lifts stop
// at the next ring, so nothing belongs to two floors.) The whole floor goes round together, so
// the climb through it stays whole (the rings above and below are complete circles, and do not
// move). Players standing on it are carried with it.
// It slides along the wall, and only into empty space: every bay it passes through has to be
// clear, so it never goes through anything. One floor turns at a time (boss.ts), so nothing else
// moves while it does. Where its towers' decks run along a ring catwalk, the ring keeps its own
// decks and the floor rides a few centimetres under them.
const SPIN_SINK = 0.04

/**
 * Server: turn the floor that stands on ring `ring` by between turnMin and turnMax bays in
 * direction `dir` (1 or -1; the other way if that will not fit), over `duration` seconds. Pieces
 * already on the move stay out of it. Returns the bays it turned (signed), or 0 if it could not.
 */
/** Seconds a floor takes to turn `k` bays, if `duration` is the time for `turnMax`, or fewer. */
export const spinTime = (duration: number, k: number, turnMax: number) => duration * Math.min(2, Math.max(1, Math.abs(k) / turnMax)) // up to twice as long, then faster

/** How many pieces of the wall are on the move right now (in this scene). */
export function movingPieces(): number {
  let n = 0
  for (const m of modules.values()) if (m.moving) n++
  return n
}

/** Is a floor turning right now? (For the HUD.) */
export function floorsTurning(): boolean {
  for (const m of modules.values()) if (m.moving?.spin) return true
  return false
}

export function spinFloor(ring: number, dir: 1 | -1, duration: number, turnMin: number, turnMax: number): number {
  const members = [...modules.values()].filter((m) => !m.fixed && !m.moving && (m.level === ring || m.level === ring + 1))
  if (!members.length) return 0
  const home = members.map((m) => m.bay)
  for (const m of members) release(m)
  // is every piece's space empty, `k` bays round from where it is?
  const emptyAt = (k: number) =>
    members.every((m, i) =>
      cellsFor(m.kind, home[i] + k, m.level, m.span).deck.every((c) => {
        const [b, l] = c.split(':').map(Number)
        return !deckCells.has(key(wrap(b), l)) && !(l === RING_LEVEL + 1 && blockedByGate(wrap(b), l))
      })
    )
  // A floor only moves into empty space: every bay it passes through on the way, not just the
  // one it ends in, has to be clear of everything that is not part of it.
  const fits = (k: number) => {
    for (let j = 1; j <= Math.abs(k); j++) if (!emptyAt(Math.sign(k) * j)) return false
    return true
  }
  // as far as asked, the way asked; then less far; then the other way; then a single bay
  const tries: number[] = []
  for (const d of [dir, -dir]) for (let n = turnMax; n >= Math.min(turnMin, 1); n--) tries.push(d * n)
  for (const k of tries) {
    if (!fits(k)) continue
    members.forEach((m, i) => (m.bay = wrap(home[i] + k)))
    for (const m of members) claim(m)
    if (routeCount(undefined, CLIMB.minRoutes) >= CLIMB.minRoutes) {
      const time = spinTime(duration, k, turnMax) // a long way round takes longer, at the same speed
      const touched = new Set<string>()
      members.forEach((m, i) => {
        m.moving = { fromBay: home[i], fromLevel: m.level, t: 0, duration: time, spin: true }
        for (const c of cellsFor(m.kind, home[i], m.level, m.span).deck) touched.add(c)
        for (const c of cellsFor(m.kind, m.bay, m.level, m.span).deck) touched.add(c)
      })
      refreshRing([...touched])
      for (const m of members) publish(m, m.bay, m.level, -time, encodeCells()) // a negative time tells scenes it is a turn
      return k
    }
    for (const m of members) release(m)
  }
  members.forEach((m, i) => (m.bay = home[i]))
  for (const m of members) claim(m)
  return 0
}

// ------------------------------------------------------------------ lifts
const LIFT_TRAVEL = LIFT.travel // seconds moving
const LIFT_WAIT = LIFT.wait // seconds parked at each end

function liftSystem(dt: number) {
  const now = sharedNow() // shared clock: every player's lifts line up
  for (const mod of modules.values()) {
    if (!mod.car) continue
    const travel = LIFT_TRAVEL * (0.6 + 0.4 * mod.span)
    const cyc = 2 * (travel + LIFT_WAIT)
    const t = (now + mod.bay * 1.7) % cyc // stagger lifts so they don't move in sync
    let s: number
    if (t < LIFT_WAIT) s = 0
    else if (t < LIFT_WAIT + travel) s = (t - LIFT_WAIT) / travel
    else if (t < 2 * LIFT_WAIT + travel) s = 1
    else s = 1 - (t - 2 * LIFT_WAIT - travel) / travel
    s = s * s * (3 - 2 * s)
    // a lift up into sealed floors waits at the bottom, and eases back into its run once they open
    const blocked = sealLevel !== undefined && mod.level + mod.span >= sealLevel
    const open = Math.max(0, Math.min(1, (liftOpen.get(mod.id) ?? 1) + (blocked ? -dt * 4 : dt / 2)))
    liftOpen.set(mod.id, open)
    s *= open
    Transform.getMutable(mod.car).position = Vector3.create(0, s * LEVEL_H * mod.span, 0)
  }
}

// ------------------------------------------------------------------ the sealed floors
// The upper floors open as the arm is worn down (round.ts says how far: UNLOCK in config.ts).
// A red containment field hangs right round the wall just under the lowest floor still shut. It
// is solid, so stairs end in it; ladders up into it will not start; lifts up into it wait at the
// bottom. Anyone who still gets above it (a jump pad, a glide) is put back where they last stood
// below it. As floors open the field moves up; once the arm is destroyed it is gone.
let sealLevel: number | undefined = UNLOCK.levels[0] // the lowest level that is shut (undefined: all open)
const liftOpen = new Map<number, number>() // each lift: 0 waiting at the bottom .. 1 running
let sealParts: { e: Entity; dy: number }[] = []
let sealNoticeAt = -99
let unlockedAt = -99
let lastBelow: Vector3 | undefined
let lastBelowAt = 0
const SEAL_Y = () => levelY(sealLevel ?? MAX_LEVEL) - 0.7 // the field's middle, just under the lowest shut floor

function sealBlocked() {
  sealNoticeAt = sharedNow()
}

/** For the HUD: seconds since the player last ran into the field. */
export function sinceTopSealBlocked() {
  return sharedNow() - sealNoticeAt
}

/** For the HUD: seconds since more floors opened. */
export function sinceUnlock() {
  return sharedNow() - unlockedAt
}

/** Is any of the wall still shut, and from which level up. */
export function isTopSealed() {
  return sealLevel !== undefined
}
export function sealedFrom() {
  return sealLevel
}

/** round.ts: shut everything from this level up (undefined: open it all). */
export function setSealLevel(level: number | undefined) {
  if (level === sealLevel) return
  if (sealLevel !== undefined && (level === undefined || level > sealLevel)) unlockedAt = sharedNow()
  sealLevel = level
  const y = SEAL_Y()
  for (const part of sealParts) {
    const t = Transform.getMutable(part.e)
    t.position = Vector3.create(t.position.x, y + part.dy, t.position.z)
    t.scale = level === undefined ? Vector3.Zero() : sealScale.get(part.e)! // at no size it neither shows nor blocks
  }
}
const sealScale = new Map<Entity, Vector3>()

function buildTopSeal() {
  const depth = R_WALL - R_DECK + 1.5
  const rMid = (R_WALL + R_DECK - 1.5) / 2
  const width = ((2 * Math.PI * R_WALL) / BAYS) * 1.04
  const glow = Color3.create(1, 0.12, 0.06)
  for (let b = 0; b < BAYS; b++) {
    const angle = (b * 2 * Math.PI) / BAYS
    const yaw = Quaternion.fromEulerDegrees(0, (-angle * 180) / Math.PI, 0)
    const at = polar(rMid, angle, SEAL_Y())
    // solid: local X runs out from the centre, Z along the wall
    const solid = engine.addEntity()
    const solidScale = Vector3.create(depth, 0.2, width)
    Transform.create(solid, { position: at, rotation: yaw, scale: solidScale })
    MeshCollider.setBox(solid, ColliderLayer.CL_PHYSICS)
    // seen: a glowing red sheet, seen from below and above
    const sheet = engine.addEntity()
    const sheetScale = Vector3.create(depth, width, 1)
    Transform.create(sheet, { position: Vector3.create(at.x, at.y - 0.12, at.z), rotation: Quaternion.multiply(yaw, Quaternion.fromEulerDegrees(90, 0, 0)), scale: sheetScale })
    MeshRenderer.setPlane(sheet)
    Material.setPbrMaterial(sheet, {
      albedoColor: Color4.create(1, 0.15, 0.08, 0.28),
      emissiveColor: glow,
      emissiveIntensity: 1.6,
      castShadows: false,
      transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
    })
    sealScale.set(solid, solidScale)
    sealScale.set(sheet, sheetScale)
    sealParts.push({ e: solid, dy: 0 }, { e: sheet, dy: -0.12 })
  }
}

/** Every frame while sealed: tell the player when they reach it, and put back anyone who got past it. */
function topSealSystem() {
  if (sealLevel === undefined) return
  const me = Transform.getOrNull(engine.PlayerEntity)
  if (!me) return
  const p = me.position
  const r = Math.hypot(p.x - CENTER, p.z - CENTER)
  if (r < R_DECK - 4) return // out over the arena (the arm has them, or they are falling)
  const ceiling = SEAL_Y()
  const now = sharedNow()
  if (p.y < ceiling - 3) {
    if (now - lastBelowAt > 0.5) {
      lastBelow = Vector3.clone(p)
      lastBelowAt = now
    }
    return
  }
  if (p.y < ceiling - 2.6) return
  sealBlocked() // right under it: say why they can go no higher
  if (p.y > ceiling - 0.3 && p.y < ceiling + LEVEL_H * 2 && lastBelow) {
    console.log('Sealed floors: putting the player back below the field')
    cancelClimb()
    movePlayerTo({ newRelativePosition: lastBelow }).catch(() => {})
  }
}

// ------------------------------------------------------------------ demo shuffle (until the boss does it)
export const SHUFFLE = { enabled: false, every: 8 } // seconds between moves; off now the boss moves them
let shuffleClock = 0

function shuffleSystem(dt: number) {
  if (!SHUFFLE.enabled) return
  shuffleClock += dt
  if (shuffleClock < SHUFFLE.every) return
  shuffleClock = 0
  const list = [...modules.values()].filter((m) => !m.moving)
  for (let tries = 0; tries < 20 && list.length; tries++) {
    const mod = list[Math.floor(Math.random() * list.length)]
    const bay = mod.bay + Math.floor(Math.random() * 9) - 4
    const level = mod.level + Math.floor(Math.random() * 5) - 2
    if (moveModule(mod, bay, level)) return
  }
}

// ------------------------------------------------------------------ routes to the top
// The wall as a graph: deck cells joined sideways (walking) and by connectors (stairs, ladders,
// lifts) going up a level. routeCount() is the number of completely separate climbs from the
// ring catwalk (where players spawn) to the top deck level: routes may share decks, but never a stair, ladder or lift.

/** Is there a deck to stand on at (b, l), ignoring one module and anything mid-move? */
function deckHere(b: number, l: number, excludeId?: number) {
  if (l === 0 || isRing(l)) return true
  const id = deckCells.get(key(wrap(b), l))
  if (id === undefined || id === excludeId) return false
  const m = modules.get(id)!.moving
  return !m || !!m.spin // a floor turning lands whole, where it says it is going: it still counts
}

/** Separate ring-to-top routes (capped at `limit`), optionally pretending one module is gone. */
export function routeCount(excludeId?: number, limit = 3): number {
  // label runs of connected decks on each level
  const comp = new Map<string, number>()
  let n = 0
  for (let l = 0; l <= MAX_LEVEL; l++) {
    for (let b = 0; b < BAYS; b++) {
      if (comp.has(key(b, l)) || !deckHere(b, l, excludeId)) continue
      const id = n++
      comp.set(key(b, l), id)
      for (const dir of [1, -1]) {
        let c = b + dir
        while (deckHere(c, l, excludeId) && !comp.has(key(wrap(c), l))) {
          comp.set(key(wrap(c), l), id)
          c += dir
        }
      }
    }
  }
  const SINK = -1
  const node = (b: number, l: number) => (l === MAX_LEVEL ? SINK : comp.get(key(wrap(b), l))!)
  // each usable connector is one unit of capacity between the decks it joins
  const cap = new Map<number, Map<number, number>>()
  const inc = (u: number, v: number, d: number) => {
    if (!cap.has(u)) cap.set(u, new Map())
    cap.get(u)!.set(v, (cap.get(u)!.get(v) ?? 0) + d)
  }
  for (const m of modules.values()) {
    if (m.id === excludeId || (m.moving && !m.moving.spin) || !(m.kind === 'stairs' || m.kind === 'ladder' || m.kind === 'lift')) continue
    const top = m.level + m.span
    // a tower joins the deck at its foot to the deck at its head (both are its own)
    const u = node(m.bay, m.level)
    const v = node(m.bay, top)
    if (u === v) continue
    inc(u, v, 1)
    inc(v, u, 1)
  }
  // max flow from the floor to the top, one augmenting path at a time
  const source = node(0, RING_LEVEL) // players start on the ring
  let flow = 0
  while (flow < limit) {
    const prev = new Map<number, number>([[source, source]])
    const queue = [source]
    while (queue.length && !prev.has(SINK)) {
      const u = queue.shift()!
      for (const [v, c] of cap.get(u) ?? []) {
        if (c > 0 && !prev.has(v)) {
          prev.set(v, u)
          queue.push(v)
        }
      }
    }
    if (!prev.has(SINK)) break
    for (let v = SINK; v !== source; v = prev.get(v)!) {
      const u = prev.get(v)!
      inc(u, v, -1)
      inc(v, u, 1)
    }
    flow++
  }
  return flow
}

// ------------------------------------------------------------------ who is standing where
/** The module under a world position (a player's feet), if any. */
export function moduleAt(p: Vector3): Module | undefined {
  const dx = p.x - CENTER
  const dz = p.z - CENTER
  const r = Math.hypot(dx, dz)
  if (r < R_DECK - 0.5 || r > R_WALL + 0.1) return undefined
  let a = Math.atan2(dz, dx) - (MODEL_FLIP * Math.PI) / 180 // back into placement angles
  a = ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
  const b = Math.floor(a / ((BAY_DEG * Math.PI) / 180)) % BAYS
  const lf = (p.y - LEVEL0) / LEVEL_H
  // on a deck, or part way up a tower between two of its decks
  const l = Math.round(lf)
  const id = Math.abs(lf - l) * LEVEL_H < 1.5 ? deckCells.get(key(b, l)) : deckCells.get(key(b, Math.floor(lf)))
  return id === undefined ? undefined : modules.get(id)
}

// ------------------------------------------------------------------ initial layout
function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
}

const CONNECTORS: ModuleKind[] = ['stairs', 'ladder', 'lift']

/**
 * The connectors in the order to try them for one step of a climb: a random order weighted by
 * CLIMB.connectorWeights (ladders most, lifts least), so the first that fits is usually a ladder.
 * Drawn from the seeded generator, so every player builds the same wall.
 */
/**
 * The kinds of connector to try for the next step of a climb, best first: whichever kind is
 * furthest behind its share (CLIMB.connectorWeights, 4 ladders : 2 stairs : 1 lift) comes first,
 * so the wall ends up close to that mix. The others follow in case it will not fit there.
 */
function weightedOrder(rand: () => number): ModuleKind[] {
  const placed: Record<string, number> = {}
  for (const m of modules.values()) placed[m.kind] = (placed[m.kind] ?? 0) + 1
  const weight = (k: ModuleKind) => CLIMB.connectorWeights[k as 'stairs' | 'ladder' | 'lift']
  const behind = (k: ModuleKind) => ((placed[k] ?? 0) + 1) / weight(k)
  const jitter = new Map(CONNECTORS.map((k) => [k, rand() * 0.001])) // seeded tie-break
  return [...CONNECTORS].sort((a, b) => behind(a) + jitter.get(a)! - (behind(b) + jitter.get(b)!))
}

/** Shuffled copy of a list, from the seeded generator. The same on every JavaScript engine. */
function shuffled<T>(list: readonly T[], rand: () => number): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const t = out[i]
    out[i] = out[j]
    out[j] = t
  }
  return out
}

/** Levels from `level` up to the next ring catwalk above it. */
function toNextRing(level: number) {
  const r = RING_LEVELS.find((l) => l > level)
  return r === undefined ? MAX_LEVEL - level : r - level
}

/** One complete climb from the ring to the top deck level, starting in `startBay`. */
function buildRoute(startBay: number, rand: () => number) {
  let bay = startBay
  let level = RING_LEVEL
  let dir = 1 // which way along the wall it steps: it zigzags, one way on one floor and back on the next
  while (level < MAX_LEVEL) {
    let climbed = false
    for (let tries = 0; tries < 6 && !climbed; tries++) {
      const order = weightedOrder(rand)
      for (const kind of order) {
        // lifts climb 1-3 levels; everything else 1
        const span = kind === 'lift' ? Math.min(1 + Math.floor(rand() * 3), MAX_LEVEL - level, toNextRing(level)) : 1
        const next = level + span
        // a tower stands in this bay and brings its own decks, so it needs the bay clear above
        if (!placeModule(kind, bay, level, Math.floor(rand() * 2), span)) continue
        // the next tower can't stand on this one's head deck: it goes in the bay beside it,
        // where its own foot deck meets this head deck
        bay += dir
        level = next
        // Where a route crosses a ring catwalk it steps along it a few bays before climbing on,
        // and then climbs the next floor back the other way. That leaves empty space between one
        // floor's towers and the next (room for a floor to turn without anything in its way:
        // spinFloor), and keeps each route in its own few bays, clear of the others.
        if (isRing(level)) {
          bay += dir * CLIMB.ringGap
          dir = -dir
        }
        climbed = true
        break
      }
      if (!climbed) {
        // no room for a tower in this bay: lay a walkway here instead and try the next bay along
        if (!hasDeck(bay, level) && !placeModule('walkway', bay, level)) break
        bay += dir
      }
    }
    if (!climbed) break
  }
}

function buildInitialLayout() {
  const rand = seeded(CLIMB.layoutSeed)
  const ROUTES = CLIMB.routes
  const starts: number[] = []
  for (let r = 0; r < ROUTES; r++) {
    starts.push(Math.round(2 + (r * BAYS) / ROUTES))
    buildRoute(starts[r], rand)
  }
  // a tower fills its bay at two levels or more, so a route can be crowded out
  // part way up: keep starting new ones from other bays until there are as many as asked for
  for (let extra = 0; extra < 16 && routeCount(undefined, ROUTES) < ROUTES; extra++) {
    buildRoute(Math.floor(rand() * BAYS), rand)
  }
  // walkway spurs branching off the routes
  for (const start of starts) {
    for (let level = RING_LEVEL + 1; level < MAX_LEVEL; level++) {
      if (rand() > 0.45) continue
      const dir = rand() < 0.5 ? -1 : 1
      let b = start + dir
      for (let k = 0, len = 1 + Math.floor(rand() * 3); k < len; k++, b += dir) {
        if (!placeModule('walkway', b, level)) break
      }
    }
  }
  // extra platforms scattered round the whole wall, often in pairs
  for (let i = 0; i < CLIMB.extraDecks; i++) {
    const b = Math.floor(rand() * BAYS)
    const level = RING_LEVEL + 1 + Math.floor(rand() * (MAX_LEVEL - RING_LEVEL))
    if (placeModule('walkway', b, level) && rand() < 0.5) {
      placeModule('walkway', b + 1, level)
    }
  }
  console.log(`Modules: ${modules.size} placed, ${routeCount(undefined, 10)} separate routes to the top`)
}

// With this off the wall starts bare apart from the rings. The whole module system (walkways,
// platforms, stairs, ladders, lifts, moving and portal drops) still runs.
export const BUILD_STARTING_LAYOUT = CLIMB.buildStartingLayout

export function buildModules() {
  buildRingCatwalks()
  if (BUILD_STARTING_LAYOUT) buildInitialLayout()
  if (isHeadless()) return // the server steps the wall itself, and nobody climbs or rides there
  engine.addSystem(wallStep)
  engine.addSystem(ladderSystem)
  engine.addSystem(liftSystem)
  buildTopSeal()
  engine.addSystem(topSealSystem)
  engine.addSystem(shuffleSystem)
}

export function allModules() {
  return [...modules.values()]
}
