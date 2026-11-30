import {
  engine,
  Entity,
  Transform,
  MeshRenderer,
  Material,
  MaterialTransparencyMode,
  LightSource,
  PlayerIdentityData
} from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, Color4 } from '@dcl/sdk/math'
import { CENTER, FLOOR_TOP } from './floor'
import { scenePlayers, ScenePlayer } from './sync'
import { GRAB, SEARCHLIGHT } from './config'

// ============================================================================================
// A searchlight on the back of the boss's hand. It points wherever the claw points, so the
// boss's search path is the searchlight's sweep.
//
// A real spotlight alone doesn't throw a strong pool of light this far, so we also trace the beam
// to where it hits (the wall, or the walkway floor) and put a bright glowing pool of light there,
// sized from the distance and cone angle like a real searchlight, with a visible beam reaching it.
// The lamp is parented to the forearm, so we work out where the forearm is in the world (from the
// arm's joint angles) and turn the lamp to point at the target from there.
// ============================================================================================

export type ArmFrame = { turretPos: Vector3; T: number; S: number; E: number; W: number; ext: number }

const SHOULDER_UP = 12 // turret -> shoulder
const UPPER = 24.8 // shoulder -> elbow
const FORE = 21.6 // elbow -> wrist with the telescope retracted
// on the back of the hand (the wrist frame: +Y runs along the fingers, the palm faces +Z),
// pointing where the claw points
export const LAMP_OFFSET = Vector3.create(0, 2.5, -2.6)
const LAMP_ROT = Quaternion.fromEulerDegrees(-90, 0, 0) // the light shines along +Z; turn it to +Y
const RANGE = SEARCHLIGHT.range // players further than this can't be spotted

const CONE_DEG = SEARCHLIGHT.coneDeg // half-angle of the beam
const WALL_R = 62.5 // the beam stops here (just in front of the wall panels at 63.1)
const POOL_OFFSET = 0.35 // the light pool floats this far off the surface it lands on
const POOL_MIN = 3 // smallest pool radius (metres), even close up

let lamp: Entity
let lens: Entity
let beam: Entity
let pool: Entity

// Spotting: the light turns red the moment a player is in the beam, and stays red for
// ALARM_HOLD seconds after losing them (and while the boss is going after them). Being held in the
// beam for SPOT_TIME counts as "seen", which is what the boss reacts to.
const SPOT_TIME = GRAB.spotTime // seconds in the beam before the boss reacts
const SPOT_CONE = GRAB.spotCone // a little forgiving: counts as in the beam within this x the beam angle
const ALARM_HOLD = GRAB.alarmHold // seconds the light stays red after the player leaves the beam
let lockT = 0
let spotted: ScenePlayer[] = [] // players currently seen (id + feet position)
let alarm = false
let alarmT = 0 // red until this runs out
let pursuing = false

/** The boss calls this while it's going after a spotted player, to keep the light red. */
export function setPursuing(on: boolean) {
  pursuing = on
}

/** Off once the arm is destroyed, on again when it is rebuilt for a new round. */
let lightOn = true
export function setSearchlightOn(on: boolean) {
  if (on === lightOn || !lamp) return
  lightOn = on
  LightSource.getMutable(lamp).active = on
}

/** Is the arm after somebody right now? (for the alarm) */
export function isPursuing() {
  return pursuing
}

const ALONG_Z = Quaternion.fromEulerDegrees(90, 0, 0) // cylinders run along +Y; this turns them to +Z

function glow(color: Color3, strength: number, alpha: number) {
  return {
    albedoColor: Color4.create(color.r, color.g, color.b, alpha),
    emissiveColor: color,
    emissiveIntensity: strength,
    metallic: 0,
    roughness: 1,
    ...(alpha < 1 ? { transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND } : {})
  }
}

const POOL_TEX = Material.Texture.Common({ src: 'assets/textures/searchlight_pool.png' })
const BEAM_TEX = Material.Texture.Common({ src: 'assets/textures/searchlight_beam.png' })

/** Glowing, see-through material whose shape comes from a soft white gradient texture. */
function softGlow(color: Color3, strength: number, alpha: number, tex: typeof POOL_TEX) {
  return {
    texture: tex,
    emissiveTexture: tex,
    albedoColor: Color4.create(color.r, color.g, color.b, alpha),
    emissiveColor: color,
    emissiveIntensity: strength,
    metallic: 0,
    roughness: 1,
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
  }
}

const WHITE = { lens: Color3.create(1, 0.97, 0.88), beam: Color3.create(0.9, 0.92, 0.85), halo: Color3.create(1, 0.95, 0.8), core: Color3.create(1, 0.98, 0.9), light: Color3.create(1, 0.96, 0.88) }
const RED = { lens: Color3.create(1, 0.2, 0.12), beam: Color3.create(1, 0.25, 0.15), halo: Color3.create(1, 0.2, 0.1), core: Color3.create(1, 0.35, 0.25), light: Color3.create(1, 0.25, 0.18) }

function paint(c: typeof WHITE) {
  Material.setPbrMaterial(lens, glow(c.lens, 20, 1))
  Material.setPbrMaterial(beam, softGlow(c.beam, 1.4, 0.16, BEAM_TEX)) // fades with distance
  Material.setPbrMaterial(pool, softGlow(c.core, 7, 1, POOL_TEX)) // bright centre, soft edges
  LightSource.getMutable(lamp).color = c.light
}

/** Build the lamp on the back of the hand (fixed to the arm: it points wherever the claw points). */
export function buildSearchlight(wrist: Entity) {
  lamp = engine.addEntity()
  Transform.create(lamp, { parent: wrist, position: LAMP_OFFSET, rotation: LAMP_ROT })

  const housing = engine.addEntity()
  Transform.create(housing, { parent: lamp, position: Vector3.create(0, 0, -0.2), rotation: ALONG_Z, scale: Vector3.create(1, 2.2, 1) })
  MeshRenderer.setCylinder(housing, 1.0, 1.2)
  Material.setPbrMaterial(housing, { albedoColor: Color4.create(0.08, 0.085, 0.1, 1), metallic: 0.85, roughness: 0.4 })

  lens = engine.addEntity()
  Transform.create(lens, { parent: lamp, position: Vector3.create(0, 0, 0.92), rotation: ALONG_Z, scale: Vector3.create(1, 0.06, 1) })
  MeshRenderer.setCylinder(lens, 1.1, 1.1)
  Material.setPbrMaterial(lens, glow(Color3.create(1, 0.97, 0.88), 20, 1))

  // visible beam: a cone from the lens to wherever the light lands (resized every frame)
  beam = engine.addEntity()
  Transform.create(beam, { parent: lamp, rotation: ALONG_Z })
  MeshRenderer.setCylinder(beam, 0.09, 1) // scaled so the far end matches the pool
  Material.setPbrMaterial(beam, glow(Color3.create(0.9, 0.92, 0.85), 1.2, 0.08))

  // the pool of light where the beam lands
  pool = engine.addEntity()
  Transform.create(pool, {})
  MeshRenderer.setPlane(pool) // a soft-edged pool of light, shaped by its texture

  // the real light, a little wider than the drawn beam (spotlights shine along +Z)
  LightSource.create(lamp, {
    color: Color3.create(1, 0.96, 0.88),
    intensity: 1500000,
    range: 220,
    shadow: true,
    type: LightSource.Type.Spot({ innerAngle: CONE_DEG * 1.6, outerAngle: CONE_DEG * 2.6 })
  })
  paint(WHITE)
}

/** Players the light has seen (held in the beam for a moment): their feet positions. */
export function spottedPlayers(): readonly ScenePlayer[] {
  return spotted
}


/** Where a ray from `p` along unit `d` first hits the wall or the walkway floor, and that surface's normal. */
export function traceBeam(p: Vector3, d: Vector3) {
  // wall: the cylinder x^2 + z^2 = WALL_R^2 round the centre (we're always inside it)
  const ox = p.x - CENTER
  const oz = p.z - CENTER
  const a = d.x * d.x + d.z * d.z
  const b = 2 * (ox * d.x + oz * d.z)
  const c = ox * ox + oz * oz - WALL_R * WALL_R
  let t = a > 1e-6 ? (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a) : Infinity
  let normal: Vector3 | undefined
  // floor: the walkway / portal level, if the beam reaches it before the wall
  const tFloor = d.y < -1e-4 ? (FLOOR_TOP - p.y) / d.y : Infinity
  if (tFloor > 0 && tFloor < t) {
    t = tFloor
    normal = Vector3.create(0, 1, 0)
  }
  t = Math.min(t, 400)
  const hit = Vector3.add(p, Vector3.scale(d, t))
  if (!normal) normal = Vector3.normalize(Vector3.create(CENTER - hit.x, 0, CENTER - hit.z)) // wall faces the centre
  return { hit, normal, distance: t }
}

/** Call every frame after the arm's joints are set. */
export function updateSearchlight(dt: number, arm: ArmFrame) {
  // the lamp is fixed to the hand: follow the arm's joint chain to find where it is and points
  const qT = Quaternion.fromEulerDegrees(0, arm.T, 0)
  const qS = Quaternion.multiply(qT, Quaternion.fromEulerDegrees(arm.S, 0, 0))
  const qE = Quaternion.multiply(qS, Quaternion.fromEulerDegrees(arm.E, 0, 0))
  const qW = Quaternion.multiply(qE, Quaternion.fromEulerDegrees(arm.W, 0, 0))
  const shoulder = Vector3.add(arm.turretPos, Vector3.rotate(Vector3.create(0, SHOULDER_UP, 0), qT))
  const elbow = Vector3.add(shoulder, Vector3.rotate(Vector3.create(0, UPPER, 0), qS))
  const wrist = Vector3.add(elbow, Vector3.rotate(Vector3.create(0, FORE + arm.ext, 0), qE))
  const lampPos = Vector3.add(wrist, Vector3.rotate(LAMP_OFFSET, qW))
  const dir = Vector3.rotate(Vector3.create(0, 1, 0), qW) // along the fingers

  // The lamp itself is only built where there is a screen. The server has none, but it still
  // works out who the beam has caught: that is what the arm goes for.
  if (lamp && !lightOn) {
    Transform.getMutable(pool).scale = Vector3.Zero()
    Transform.getMutable(beam).scale = Vector3.Zero()
  } else if (lamp) {
    // where the light lands, and how big the pool is there
    const { hit, normal, distance } = traceBeam(lampPos, dir)
    const radius = Math.max(POOL_MIN, distance * Math.tan((CONE_DEG * Math.PI) / 180))
    // the pool is a flat round quad facing out of the surface it lands on
    const pt = Transform.getMutable(pool)
    pt.position = Vector3.add(hit, Vector3.scale(normal, POOL_OFFSET))
    pt.rotation = Quaternion.lookRotation(normal, slopeUp(normal, dir))
    pt.scale = Vector3.create(radius * 2.6, radius * 2.6, 1) // always a round pool of light

    // the visible beam reaches exactly to the pool and widens to match it
    const b = Transform.getMutable(beam)
    b.position = Vector3.create(0, 0, 1 + distance / 2)
    b.scale = Vector3.create(radius, distance, radius)
  }

  // who's in the beam right now? hold someone there for SPOT_TIME and they're seen
  const cosCone = Math.cos((CONE_DEG * SPOT_CONE * Math.PI) / 180)
  const inBeam = scenePlayers().filter(({ pos: p }) => {
    const v = Vector3.subtract(Vector3.create(p.x, p.y + 1, p.z), lampPos)
    const d = Vector3.length(v)
    return d > 1 && d <= RANGE && Vector3.dot(Vector3.scale(v, 1 / d), dir) >= cosCone
  })
  lockT = inBeam.length ? lockT + dt : 0
  spotted = lockT >= SPOT_TIME ? inBeam : []
  // red the instant anyone is lit, held a little after they slip out and during a pursuit
  alarmT = inBeam.length || pursuing ? ALARM_HOLD : Math.max(0, alarmT - dt)
  const red = alarmT > 0
  if (red !== alarm) {
    alarm = red
    if (lamp) paint(alarm ? RED : WHITE)
  }
}

/** An "up" for the pool's rotation that lines its long axis up with the slant of the beam. */
function slopeUp(normal: Vector3, dir: Vector3) {
  const along = Vector3.subtract(dir, Vector3.scale(normal, Vector3.dot(dir, normal)))
  if (Vector3.length(along) > 1e-3) return Vector3.normalize(along)
  return Math.abs(normal.y) > 0.9 ? Vector3.create(1, 0, 0) : Vector3.create(0, 1, 0) // head-on: any axis across it
}
