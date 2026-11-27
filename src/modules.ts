import {
  Schemas,
  engine,
  Entity,
  Transform,
  GltfContainer,
  ColliderLayer,
  inputSystem,
  pointerEventsSystem,
  InputAction
} from '@dcl/sdk/ecs'
import { Vector3, Quaternion } from '@dcl/sdk/math'
import { movePlayerTo } from '~system/RestrictedActions'
import { CENTER } from './floor'
import { syncEntity } from '@dcl/sdk/network'
import { SyncIds } from './sync'
import { CLIMB, LADDER, LIFT } from './config'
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
//   Bands   deck band (against the wall): walkway, platform, ring
//           front band (in front of it):  stairs, ladder, lift, platform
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
export const R_FRONT = 53.1 // front edge of the connector band (hangs over the portal)
export const R_DECK = 57.1 // front edge of the deck band
export const R_BACK = 62.1 // back of the deck band (against the wall at 63.1)
// Every module model is built around the arena centre, already curved into place for the bay at
// angle 0. Putting it in bay b is just a rotation about the centre, so it always follows the
// wall's curve whichever way the engine orients imported models.
const DOOR_ANGLES = [0, 90, 180, 270]

export type ModuleKind = 'walkway' | 'platform' | 'stairs' | 'ladder' | 'lift'

const MODEL = 'assets/models/modules/'
const SRC = {
  ring: MODEL + 'ring_catwalk.glb',
  walkway: MODEL + 'mod_walkway.glb',
  platform: MODEL + 'mod_platform.glb',
  stairsA: MODEL + 'mod_stairs_a.glb',
  stairsB: MODEL + 'mod_stairs_b.glb',
  ladder: MODEL + 'mod_ladder.glb',
  liftFrame: ['', MODEL + 'mod_lift_frame_1.glb', MODEL + 'mod_lift_frame_2.glb', MODEL + 'mod_lift_frame_3.glb'],
  liftCar: MODEL + 'mod_lift_car.glb'
}

export type Module = {
  id: number
  kind: ModuleKind
  bay: number
  level: number
  entity: Entity
  car?: Entity
  variant: number
  /** levels a lift climbs (1-3); 1 for everything else */
  span: number
  /** part of the permanent structure: the boss never moves it */
  fixed?: boolean
  moving?: { fromBay: number; fromLevel: number; t: number; duration: number; drop?: boolean }
  /** where it is right now (radians around the arena in placement terms, and floor height) */
  angle: number
  y: number
  /** how far it's currently pulled out from the wall toward the arena centre (metres) */
  pull: number
}

const modules = new Map<number, Module>()
const deckCells = new Map<string, number>()
const frontCells = new Map<string, number>()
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

function cellsFor(kind: ModuleKind, b: number, l: number, span = 1) {
  switch (kind) {
    case 'walkway':
      return { deck: [key(b, l)], front: [] as string[] }
    case 'platform':
      return { deck: [key(b, l)], front: [key(b, l)] }
    case 'stairs':
    case 'ladder':
      return { deck: [] as string[], front: [key(b, l)] }
    case 'lift': { // the car rises through every cell up to its top stop
      const front: string[] = []
      for (let k = 0; k <= span; k++) front.push(key(b, l + k))
      return { deck: [] as string[], front }
    }
  }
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
  // nothing below the spawn ring: decks start one level above it, connectors start from it.
  // A ring level is already a deck all the way round, so no deck module goes there.
  if (isDeck && (level <= RING_LEVEL || isRing(level) || level > MAX_LEVEL)) return false
  if (!isDeck && (level < RING_LEVEL || level + span > MAX_LEVEL)) return false
  if (isDeck && blockedByGate(b, level)) return false
  const cells = cellsFor(kind, b, level, span)
  const free = (map: Map<string, number>, k: string) => !map.has(k) || map.get(k) === ignoreId
  return cells.deck.every((k) => free(deckCells, k)) && cells.front.every((k) => free(frontCells, k))
}

function claim(mod: Module) {
  const cells = cellsFor(mod.kind, mod.bay, mod.level, mod.span)
  cells.deck.forEach((k) => deckCells.set(k, mod.id))
  cells.front.forEach((k) => frontCells.set(k, mod.id))
}

function release(mod: Module) {
  const cells = cellsFor(mod.kind, mod.bay, mod.level, mod.span)
  cells.deck.forEach((k) => deckCells.get(k) === mod.id && deckCells.delete(k))
  cells.front.forEach((k) => frontCells.get(k) === mod.id && frontCells.delete(k))
}

// ------------------------------------------------------------------ placing modules
function gltf(entity: Entity, src: string, walkOnVisible = true) {
  GltfContainer.create(entity, {
    src,
    // stairs use their invisible *_collider ramp for walking; everything else its visible mesh
    visibleMeshesCollisionMask: walkOnVisible ? ColliderLayer.CL_PHYSICS | ColliderLayer.CL_POINTER : ColliderLayer.CL_POINTER,
    invisibleMeshesCollisionMask: ColliderLayer.CL_PHYSICS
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
  if (kind === 'platform') gltf(entity, SRC.platform)
  if (kind === 'stairs') gltf(entity, variant % 2 ? SRC.stairsB : SRC.stairsA, false)
  if (kind === 'ladder') {
    gltf(entity, SRC.ladder)
    pointerEventsSystem.onPointerDown(
      { entity, opts: { button: InputAction.IA_POINTER, hoverText: 'Climb (or walk into it holding W)', maxDistance: 10 } },
      () => autoClimb(mod)
    )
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
  for (const level of RING_LEVELS) {
    const ring = engine.addEntity()
    Transform.create(ring, { position: Vector3.create(CENTER, levelY(level) - levelY(RING_LEVEL), CENTER) })
    gltf(ring, SRC.ring)
  }
}

// ------------------------------------------------------------------ ladders
// Avatars can't climb, so we carry the player up or down the rungs in small steps:
//   - walk into a ladder holding W (forward) to climb up, S (back) to climb down, or
//   - click a ladder: it carries you all the way to the other end on its own.
// At the end you're stepped onto the deck (or the walkway floor at the bottom).
const LADDER_R = R_DECK - 1.0 // where the player's body sits while climbing, just in front of the rungs
const CLIMB_SPEED = LADDER.climbSpeed // metres per second
const CLIMB_STEP = 0.05 // seconds between position updates
const STEP_OFF = 0.6 // put the player this far above the deck when they step off
let climb: { mod: Module; y: number; t: number; auto: number } | undefined

function ladderNear(p: Vector3): Module | undefined {
  for (const m of modules.values()) {
    if (m.kind !== 'ladder' || m.moving) continue
    const w = moduleWorldPose(m)
    const ladder = polar(LADDER_R, w.angle, 0)
    const close = Math.hypot(p.x - ladder.x, p.z - ladder.z) < 1.6
    if (close && p.y > w.y - 1 && p.y < w.y + LEVEL_H + 1) return m
  }
  return undefined
}

/** Click a ladder: climb it to the far end without holding a key. */
function autoClimb(mod: Module) {
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (!player || mod.moving) return
  const w = moduleWorldPose(mod)
  const goingUp = player.position.y < w.y + LEVEL_H / 2
  const y = Math.min(Math.max(player.position.y, w.y), w.y + LEVEL_H)
  climb = { mod, y, t: 0, auto: goingUp ? 1 : -1 }
  console.log(`Ladder: auto-climbing ${goingUp ? 'up' : 'down'} module ${mod.id}`)
}

function ladderSystem(dt: number) {
  const player = Transform.getOrNull(engine.PlayerEntity)
  if (!player) return
  const auto = climb?.auto ?? 0
  const up = auto ? auto > 0 : inputSystem.isPressed(InputAction.IA_FORWARD)
  const down = auto ? auto < 0 : inputSystem.isPressed(InputAction.IA_BACKWARD)
  if (!up && !down) {
    climb = undefined
    return
  }
  const mod = climb?.mod ?? ladderNear(player.position)
  if (!mod || mod.moving) {
    climb = undefined
    return
  }
  if (!climb) {
    climb = { mod, y: player.position.y, t: 0, auto: 0 }
    console.log(`Ladder: climbing ${up ? 'up' : 'down'} module ${mod.id}`)
  }
  const w = moduleWorldPose(climb.mod)
  const base = w.y
  const top = w.y + LEVEL_H
  climb.y += (up ? 1 : -1) * CLIMB_SPEED * dt
  climb.t += dt

  // reached an end of this section
  const atTop = up && climb.y >= top - 0.2
  const atBottom = down && climb.y <= base + 0.05
  if (atTop || atBottom) {
    const m = climb.mod
    const level = atTop ? m.level + 1 : m.level
    if (!hasDeck(m.bay, level)) {
      // no deck here: carry on into the ladder section above/below, or stop at the end
      const id = frontCells.get(key(m.bay, atTop ? m.level + 1 : m.level - 1))
      const nextLadder = id === undefined ? undefined : modules.get(id)
      if (nextLadder && nextLadder.kind === 'ladder' && !nextLadder.moving) climb.mod = nextLadder
      else if (climb.auto) climb = undefined // a clicked climb just stops at a dead end
      else climb.y = Math.min(Math.max(climb.y, base), top)
      return
    }
    // step off onto the deck behind the ladder, or the walkway floor in front of it at the bottom
    climb = undefined
    const r = level === 0 ? R_DECK - 2.5 : (R_DECK + R_BACK) / 2
    console.log(`Ladder: stepping off at level ${level}`)
    movePlayerTo({ newRelativePosition: polar(r, w.angle, levelY(level) + STEP_OFF) }).catch((e) =>
      console.log('Ladder step-off failed', e)
    )
    return
  }
  if (climb.t >= CLIMB_STEP) {
    climb.t = 0
    movePlayerTo({ newRelativePosition: polar(LADDER_R, w.angle, climb.y) }).catch((e) =>
      console.log('Ladder move failed', e)
    )
  }
}

// ------------------------------------------------------------------ moving modules
// A move has three stages: pull the module out from the wall toward the arm, carry it sideways
// (and up or down) to its new bay, then push it back into the wall.
const PULL_OUT = 8 // metres pulled toward the arena centre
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

function startMove(mod: Module, bay: number, level: number, duration: number) {
  if (mod.moving) landNow(mod) // a newer move arrived before the last one finished
  release(mod)
  const from = { fromBay: mod.bay, fromLevel: mod.level }
  mod.bay = bay
  mod.level = level
  claim(mod) // reserve the destination straight away
  mod.moving = { ...from, t: 0, duration }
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
// match. After that, every move the leader makes is published here with the full layout:
// followers animate the move; anyone who joined late (or missed one) snaps to the layout.
const WallState = engine.defineComponent('boss-fight::WallState', {
  seq: Schemas.Int,
  cells: Schemas.Array(Schemas.Int), // id, bay, level for every module
  moveId: Schemas.Int,
  moveBay: Schemas.Int,
  moveLevel: Schemas.Int,
  moveDuration: Schemas.Number
})
let wallSync: Entity
let wallSeq = 0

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

function publishMove(mod: Module, duration: number) {
  const s = WallState.getMutable(wallSync)
  wallSeq = s.seq + 1
  s.seq = wallSeq
  s.cells = encodeCells()
  s.moveId = mod.id
  s.moveBay = mod.bay
  s.moveLevel = mod.level
  s.moveDuration = duration
}

const DROP = -1 // moveBay value meaning "dropped into the portal"

function publishDrop(mod: Module, duration: number) {
  const s = WallState.getMutable(wallSync)
  wallSeq = s.seq + 1
  s.seq = wallSeq
  s.cells = encodeCells(mod.id) // the layout once it's gone
  s.moveId = mod.id
  s.moveBay = DROP
  s.moveLevel = 0
  s.moveDuration = duration
}

function wallSyncSystem() {
  const s = WallState.getOrNull(wallSync)
  if (!s || s.seq === wallSeq) return
  const mod = modules.get(s.moveId)
  if (s.seq === wallSeq + 1 && mod && s.moveBay === DROP) startDrop(mod, s.moveDuration)
  else if (s.seq === wallSeq + 1 && mod) startMove(mod, s.moveBay, s.moveLevel, s.moveDuration)
  else applyCells(s.cells) // joined late or missed a move: jump straight to the current layout
  wallSeq = s.seq
}

function setupWallSync() {
  wallSync = engine.addEntity()
  WallState.create(wallSync, { seq: 0, cells: encodeCells(), moveId: 0, moveBay: 0, moveLevel: 0, moveDuration: 0 })
  syncEntity(wallSync, [WallState.componentId], SyncIds.Wall)
  engine.addSystem(wallSyncSystem)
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
  engine.removeEntity(mod.entity)
  modules.delete(mod.id)
}

export function isRemoved(mod: Module) {
  return !modules.has(mod.id)
}

function moveSystem(dt: number) {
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
    const out = m.t < SLIDE_END ? ease(m.t / PULL_END) : 1 - ease((m.t - SLIDE_END) / (1 - SLIDE_END))
    const slide = ease((m.t - PULL_END) / (SLIDE_END - PULL_END))
    let a0 = bayAngle(m.fromBay)
    let a1 = bayAngle(mod.bay)
    if (a1 - a0 > Math.PI) a1 -= 2 * Math.PI // go the short way round
    if (a0 - a1 > Math.PI) a1 += 2 * Math.PI
    const tr = Transform.getMutable(mod.entity)
    mod.angle = a0 + (a1 - a0) * slide
    mod.y = levelY(m.fromLevel) + (levelY(mod.level) - levelY(m.fromLevel)) * slide + LIFT_UP * out
    mod.pull = PULL_OUT * out
    const t = slotTransform(mod.angle, mod.y, mod.pull)
    tr.position = t.position
    tr.rotation = t.rotation
    if (m.t >= 1) {
      mod.moving = undefined
      mod.pull = 0
    }
  }
}

// ------------------------------------------------------------------ lifts
const LIFT_TRAVEL = LIFT.travel // seconds moving
const LIFT_WAIT = LIFT.wait // seconds parked at each end

function liftSystem() {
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
    Transform.getMutable(mod.car).position = Vector3.create(0, s * LEVEL_H * mod.span, 0)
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
  return !modules.get(id)!.moving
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
    if (m.id === excludeId || m.moving || !(m.kind === 'stairs' || m.kind === 'ladder' || m.kind === 'lift')) continue
    const top = m.level + m.span
    if (!deckHere(m.bay, m.level, excludeId) || !deckHere(m.bay, top, excludeId)) continue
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
  if (r < R_FRONT - 0.5 || r > R_BACK + 0.5) return undefined
  let a = Math.atan2(dz, dx) - (MODEL_FLIP * Math.PI) / 180 // back into placement angles
  a = ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
  const b = Math.floor(a / ((BAY_DEG * Math.PI) / 180)) % BAYS
  const lf = (p.y - LEVEL0) / LEVEL_H
  let id: number | undefined
  if (r >= R_DECK) {
    const l = Math.round(lf)
    if (Math.abs(lf - l) * LEVEL_H < 1.5) id = deckCells.get(key(b, l))
  } else {
    id = frontCells.get(key(b, Math.floor(lf + 0.15))) // on stairs, a ladder, a lift or a platform
  }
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

/** Walk sideways at `level` onto the next bay, laying a walkway if needed. */
function stepSideways(bay: number, level: number, dir: number): boolean {
  return hasDeck(bay + dir, level) || !!placeModule('walkway', bay + dir, level)
}

/** One complete climb from the ring to the top deck level, starting in `startBay`. */
function buildRoute(startBay: number, rand: () => number) {
  let bay = startBay
  let level = RING_LEVEL
  while (level < MAX_LEVEL) {
    let climbed = false
    for (let tries = 0; tries < 6 && !climbed; tries++) {
      const order = shuffled(CONNECTORS, rand)
      for (const kind of order) {
        // lifts climb 1-3 levels; everything else 1
        const span = kind === 'lift' ? Math.min(1 + Math.floor(rand() * 3), MAX_LEVEL - level) : 1
        const next = level + span
        // need somewhere to arrive and a free connector slot here
        if (!(hasDeck(bay, next) || canPlace('walkway', bay, next))) continue
        if (!placeModule(kind, bay, level, Math.floor(rand() * 2), span)) continue
        // somewhere to step off (a lift's shaft fills the front slot at its top, so no platform there)
        if (!hasDeck(bay, next) && !(next === MAX_LEVEL && placeModule('platform', bay, next))) {
          placeModule('walkway', bay, next)
        }
        if (kind === 'lift') {
          // the shaft fills the slots above, so the next climb starts one bay along
          stepSideways(bay, next, 1)
          bay += 1
        }
        level = next
        climbed = true
        break
      }
      if (!climbed) {
        if (!stepSideways(bay, level, 1)) break
        bay += 1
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
  // walkway spurs branching off the routes
  for (const start of starts) {
    for (let level = RING_LEVEL + 1; level < MAX_LEVEL; level++) {
      if (rand() > 0.45) continue
      const dir = rand() < 0.5 ? -1 : 1
      let b = start + dir
      for (let k = 0, len = 1 + Math.floor(rand() * 3); k < len; k++, b += dir) {
        if (!placeModule(rand() < 0.3 ? 'platform' : 'walkway', b, level)) break
      }
    }
  }
  // extra platforms scattered round the whole wall, often in pairs
  for (let i = 0; i < CLIMB.extraDecks; i++) {
    const b = Math.floor(rand() * BAYS)
    const level = RING_LEVEL + 1 + Math.floor(rand() * (MAX_LEVEL - RING_LEVEL))
    if (placeModule(rand() < 0.6 ? 'platform' : 'walkway', b, level) && rand() < 0.5) {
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
  setupWallSync()
  engine.addSystem(moveSystem)
  engine.addSystem(ladderSystem)
  engine.addSystem(liftSystem)
  engine.addSystem(shuffleSystem)
}

export function allModules() {
  return [...modules.values()]
}
