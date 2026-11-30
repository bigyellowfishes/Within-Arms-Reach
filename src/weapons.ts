import {
  engine, Entity, Transform, GltfContainer, ColliderLayer, AvatarAttach, AvatarAnchorPointType, InputAction,
  PointerEventType, inputSystem, pointerEventsSystem, raycastSystem, RaycastQueryType, MeshRenderer, MeshCollider, Material,
  MaterialTransparencyMode, PlayerIdentityData, CameraModeArea, CameraMode, CameraType, Animator, Tween, TweenSequence,
  TweenLoop, EasingFunction, Billboard, BillboardMode, MainCamera, VirtualCamera, PrimaryPointerInfo
} from '@dcl/sdk/ecs'
import { Vector3, Quaternion, Color3, Color4 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import { movePlayerTo } from '~system/RestrictedActions'
import { CENTER } from './floor'
import { levelY, isRing, R_WALL, floorsTurning } from './modules'
import { bossZone, damageBoss, zoneDamage, isBossDown, isInvulnerable, bossEvolution, HitZone, weakSpotIndex, carriedPlayer } from './boss'
import { isLeader, myId, scenePlayers } from './sync'
import { room } from './messages'
import { WEAPONS, WEAPON_PICKUPS, WEAPON_HANDLING, SPECIAL, WeaponKind, WeaponSpec } from './config'
import { playSound, loopSound, varied, SoundName } from './sound'

// ============================================================================================
// Weapons. Nobody starts with one: the five guns float over the ring catwalks as pickups
// (WEAPON_PICKUPS in config.ts), turning slowly in a glow of their own colour. Run through one
// (or press E on it from a few metres) to take it; you carry one at a time, and taking another swaps it. A pickup is gone (for
// you) while you carry its gun; everyone else still sees it, so any number of players can arm.
//
//   pulse pistol   one accurate bolt per click
//   auto rifle     fires while the button is held; runs hot
//   scatter gun    eight bolts in a tight cone; no range limit, the spread does the rest
//   launcher       one slow, heavy charge per click
//   beam cutter    a steady beam that does more the longer it stays on the arm
//
// Shooting mode. A gun in the hand is raised: the camera is held in first person (the third
// person camera cannot aim: it keeps the avatar in the middle of the view and tilts up only so
// far, and the arm is mostly overhead), the gun is drawn in front of the camera, and the left
// mouse button fires. Only running lowers it (holsterWhileRunning): the camera is the player's
// own again until they slow down. There is no key to lower it, and no aiming down the sights:
// shots go where the crosshair is, with the gun's own spread. (The aiming and scope code below is
// still there, but never switched on.)
//
// The scope. Guns with a scope (the rifle, the launcher) go further: a moment after the gun comes
// up, the view becomes the scope's. The gun is hidden, the HUD draws the eyepiece and reticle,
// and the view is magnified. A scene cannot zoom the player's own camera, so the magnified view
// is a camera of the scene's own (a VirtualCamera with a narrow field of view) that this code
// turns from the mouse's movement, and on leaving the scope the player's camera is turned to
// where the scope was pointing. WEAPON_HANDLING.scopeZoom switches the magnifying off, leaving
// just the eyepiece over the ordinary view; phones always get that version.
//
// Animations. Each gun model carries three clips, made by blender/guns.py: `idle` (at rest),
// `fire` (recoil, muzzle flash and its moving part; it loops for the rifle and the beam cutter)
// and `raise` (swinging up into view). They are played on the gun in front of this player's
// camera and on the guns in other players' hands.
//
// A shot is a ray from the middle of the screen. It hits the arm's visible meshes, and what it
// struck (the arm, the hand, or one of the hand's glowing cores) decides how much damage gets
// through (BOSS in config.ts). Each player's own scene works out their hits and sends the damage
// to the server, which keeps the arm's health (boss.ts). Shots and the gun in hand go to the
// server too, which passes them on so everyone sees everyone else's.
// ============================================================================================

const KINDS: WeaponKind[] = ['pistol', 'rifle', 'scatter', 'launcher', 'beam']

// ------------------------------------------------------------------ gun models and their animations
type Clip = 'idle' | 'fire' | 'raise'
/** One animated gun: the one in front of this player's camera, or one in somebody's hand. */
type Anim = { entity: Entity; clip: Clip; until: number; plays: number }
const anims: Anim[] = []
let clock = 0

const loops = (kind: WeaponKind) => WEAPONS[kind].mode === 'auto' || WEAPONS[kind].mode === 'beam'

/** A new entity showing a gun, ready to animate. (A new one per gun, so a model never changes under a running animation.) */
function gunModel(kind: WeaponKind, at: Parameters<typeof Transform.create>[1]): Anim {
  const entity = engine.addEntity()
  Transform.create(entity, at)
  GltfContainer.create(entity, { src: WEAPONS[kind].model, visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
  Animator.create(entity, {
    states: [
      { clip: 'idle', playing: true, loop: true },
      { clip: 'fire', playing: false, loop: loops(kind) },
      { clip: 'raise', playing: false, loop: false }
    ]
  })
  const anim: Anim = { entity, clip: 'idle', until: 0, plays: 0 }
  anims.push(anim)
  return anim
}

function dropModel(anim: Anim) {
  const i = anims.indexOf(anim)
  if (i >= 0) anims.splice(i, 1)
  engine.removeEntity(anim.entity)
}

/** Start a clip from its beginning, and go back to idle `hold` seconds later unless told otherwise. */
function play(anim: Anim, clip: Clip, hold: number) {
  const animator = Animator.getMutableOrNull(anim.entity)
  if (!animator) return
  anim.plays++
  for (const state of animator.states) {
    state.playing = state.clip === clip
    state.shouldReset = true
    state.speed = 1 + (anim.plays % 2) * 0.001 // never the same message twice, so a repeat shot is never taken for no change
  }
  anim.clip = clip
  anim.until = clock + hold
}

/** A shot was fired: play the gun's fire clip. A looping one just keeps going for `hold` more seconds. */
function animateShot(anim: Anim, kind: WeaponKind, hold: number) {
  if (loops(kind)) {
    if (anim.clip === 'fire') anim.until = clock + hold
    else play(anim, 'fire', hold)
  } else play(anim, 'fire', WEAPONS[kind].clip + 0.05)
}

function animSystem(dt: number) {
  clock += dt
  for (const anim of anims) if (anim.clip !== 'idle' && clock >= anim.until) play(anim, 'idle', 0)
}

// ------------------------------------------------------------------ pickups
type Pickup = { root: Entity; kind: WeaponKind; at: Vector3 }
const pickups: Pickup[] = []
let takenFrom: Pickup | undefined // where this player's gun came from: that pickup is gone while they carry it

const GLOW_TEX = Material.Texture.Common({ src: 'assets/textures/pickup_glow.png' })
const RING_TEX = Material.Texture.Common({ src: 'assets/textures/pickup_ring.png' })
const SHAFT_TEX = Material.Texture.Common({ src: 'assets/textures/pickup_shaft.png' })

/** Glowing, see-through material whose shape comes from a soft white texture (as the searchlight's). */
function softGlow(c: [number, number, number], strength: number, alpha: number, tex: typeof GLOW_TEX) {
  return {
    texture: tex,
    emissiveTexture: tex,
    albedoColor: Color4.create(c[0], c[1], c[2], alpha),
    emissiveColor: Color3.create(c[0], c[1], c[2]),
    emissiveIntensity: strength,
    metallic: 0,
    roughness: 1,
    castShadows: false,
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
  }
}

function buildPickups() {
  const h = WEAPON_HANDLING
  const r = R_WALL - h.pickupFromWall
  for (const row of WEAPON_PICKUPS) {
    if (!isRing(row.level)) continue // the ring it floated over is not in this layout
    const spec = WEAPONS[row.kind]
    for (const deg of row.angles) {
      const a = (deg * Math.PI) / 180
      const root = engine.addEntity()
      const at = Vector3.create(CENTER + r * Math.cos(a), levelY(row.level), CENTER + r * Math.sin(a))
      Transform.create(root, { position: at })
      const pickup: Pickup = { root, kind: row.kind, at }
      pickups.push(pickup)
      // The gun hangs in the air, rising and falling and turning slowly. Both movements are
      // tweens, which the engine runs itself, so they stay smooth however busy the scene is.
      const bob = engine.addEntity()
      Transform.create(bob, { parent: root, position: Vector3.create(0, h.floatHeight, 0) })
      Tween.setMove(bob, Vector3.create(0, h.floatHeight - h.bob, 0), Vector3.create(0, h.floatHeight + h.bob, 0), h.bobTime * 1000, EasingFunction.EF_EASESINE)
      TweenSequence.create(bob, { sequence: [], loop: TweenLoop.TL_YOYO })
      const spin = engine.addEntity()
      Transform.create(spin, { parent: bob, rotation: Quaternion.fromEulerDegrees(0, deg * 3, 0), scale: Vector3.create(h.pickupScale, h.pickupScale, h.pickupScale) })
      Tween.setRotateContinuous(spin, Quaternion.fromEulerDegrees(0, 1, 0), h.spin)
      // the gun itself, muzzle a little up, turning about its own middle
      const tilt = Quaternion.fromEulerDegrees(-h.tilt, 0, 0)
      const gun = engine.addEntity()
      Transform.create(gun, { parent: spin, position: Vector3.rotate(Vector3.create(0, -spec.middle[0], -spec.middle[1]), tilt), rotation: tilt })
      GltfContainer.create(gun, { src: spec.model, visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
      // its glow, in the gun's colour: a soft ball of light round it, a column rising from the deck, a ring on the deck
      const halo = engine.addEntity()
      Transform.create(halo, { parent: bob, scale: Vector3.create(h.glowSize, h.glowSize, 1) })
      MeshRenderer.setPlane(halo)
      Billboard.create(halo, { billboardMode: BillboardMode.BM_ALL })
      Material.setPbrMaterial(halo, softGlow(spec.color, 2.5, 0.6, GLOW_TEX))
      const shaft = engine.addEntity()
      Transform.create(shaft, { parent: root, position: Vector3.create(0, h.shaftHeight / 2, 0), scale: Vector3.create(h.shaftWidth, h.shaftHeight, 1) })
      MeshRenderer.setPlane(shaft)
      Billboard.create(shaft, { billboardMode: BillboardMode.BM_Y })
      Material.setPbrMaterial(shaft, softGlow(spec.color, 2, 0.5, SHAFT_TEX))
      const ring = engine.addEntity()
      Transform.create(ring, { parent: root, position: Vector3.create(0, 0.04, 0), rotation: Quaternion.fromEulerDegrees(90, 0, 0), scale: Vector3.create(h.ringSize, h.ringSize, 1) })
      MeshRenderer.setPlane(ring)
      Material.setPbrMaterial(ring, softGlow(spec.color, 3, 0.9, RING_TEX))
      // what E is pressed on: an unseen box round the floating gun
      const grab = engine.addEntity()
      Transform.create(grab, { parent: root, position: Vector3.create(0, h.floatHeight, 0), scale: Vector3.create(1.1 * h.pickupScale, 1.0 * h.pickupScale, 1.1 * h.pickupScale) })
      MeshCollider.setBox(grab, ColliderLayer.CL_POINTER)
      pointerEventsSystem.onPointerDown(
        { entity: grab, opts: { button: InputAction.IA_PRIMARY, hoverText: `Take the ${spec.name}`, maxDistance: h.takeDistance } },
        () => take(pickup)
      )
    }
  }
}

/** Every frame: a player who runs through a pickup takes its gun (the one they carry is never on show to take). */
function walkOverSystem() {
  if (!WEAPON_HANDLING.walkOverTake) return
  const me = Transform.getOrNull(engine.PlayerEntity)
  if (!me) return
  const r = WEAPON_HANDLING.walkOverRadius
  for (const p of pickups) {
    if (p === takenFrom) continue
    const dy = me.position.y - p.at.y
    if (dy < -0.5 || dy > 2.2) continue // the deck above or below
    if (Math.hypot(me.position.x - p.at.x, me.position.z - p.at.z) > r) continue
    take(p)
    return
  }
}

function showPickup(p: Pickup, on: boolean) {
  Transform.getMutable(p.root).scale = on ? Vector3.One() : Vector3.Zero() // at no size it cannot be seen or pressed
}

function take(p: Pickup) {
  if (takenFrom && takenFrom !== p) showPickup(takenFrom, true) // the gun being swapped away goes back where it came from
  takenFrom = p
  showPickup(p, false)
  playSound('pickup')
  equip(p.kind)
}

// ------------------------------------------------------------------ carrying a gun
/**
 * A gun an avatar carries. This player's own is attached to their right hand (AvatarAttach). Other
 * players' are not: attaching to another avatar silently does nothing unless the engine knows that
 * avatar by exactly the id given, so those guns follow the avatar's position and facing instead,
 * placed by this scene every frame (followSystem). `follow` is that player's address.
 */
type Carried = { kind: WeaponKind; holder: Entity; anim: Anim; follow?: string }

function handModel(kind: WeaponKind, holder: Entity) {
  const [x, y, z] = WEAPON_HANDLING.holdOffset
  const [rx, ry, rz] = WEAPON_HANDLING.holdTurn
  return gunModel(kind, { parent: holder, position: Vector3.create(x, y, z), rotation: Quaternion.fromEulerDegrees(rx, ry, rz) })
}

function attachGun(kind: WeaponKind, avatarId?: string): Carried {
  const holder = engine.addEntity()
  AvatarAttach.create(holder, { anchorPointId: AvatarAnchorPointType.AAPT_RIGHT_HAND, ...(avatarId ? { avatarId } : {}) })
  return { kind, holder, anim: handModel(kind, holder) }
}

function swapGun(c: Carried, kind: WeaponKind) {
  dropModel(c.anim)
  c.kind = kind
  c.anim = c.follow ? gunModel(kind, { parent: c.holder }) : handModel(kind, c.holder)
}

/** Another player's gun: held at their right side, pointing the way they face. */
function followGun(kind: WeaponKind, id: string): Carried {
  const holder = engine.addEntity()
  Transform.create(holder, { scale: Vector3.Zero() }) // hidden until their avatar is found
  return { kind, holder, anim: gunModel(kind, { parent: holder }), follow: id }
}

let mine: Carried | undefined
let view: Anim | undefined // this player's gun again, drawn in front of the camera in shooting mode
let heat = 0
let locked = false // overheated: no firing until it has cooled
let shotTimes: number[] = [] // guns that overheat on a count of shots (the launcher): when the recent ones were fired
let lockUntil = 0 // ...and when one that has overheated is usable again (seconds, Date.now() / 1000)
let wait = 0 // seconds until the next shot is allowed
let onTarget = 0 // beam: seconds it has stayed on the arm
let announceIn = 0
let wasInFist = false

/** The gun this player is carrying, if any. */
export function heldWeapon(): WeaponKind | undefined {
  return mine?.kind
}

function equip(kind: WeaponKind) {
  setScoped(false, false)
  if (mine) swapGun(mine, kind)
  else mine = attachGun(kind)
  if (view) dropModel(view)
  const [x, y, z] = WEAPONS[kind].view
  view = gunModel(kind, { parent: engine.CameraEntity, position: Vector3.create(x, y, z) })
  heat = 0
  locked = false
  shotTimes = []
  onTarget = 0
  announceIn = 0
  setRaised(true)
}

/** Back to unarmed, for a new round: the gun goes, its pickup returns, the camera is the player's own again. */
export function dropWeapon() {
  if (!mine) return
  setRaised(false)
  dropModel(mine.anim)
  engine.removeEntity(mine.holder)
  mine = undefined
  if (view) dropModel(view)
  view = undefined
  if (takenFrom) showPickup(takenFrom, true)
  takenFrom = undefined
  heat = 0
  locked = false
  shotTimes = []
  void room.send('gun', { k: -1 }) // tell the others this hand is empty now
}

// ------------------------------------------------------------------ shooting mode (raised) or lowered
let raised = false
let aimArea: Entity | undefined // while it carries a CameraModeArea, the camera is held in first person
let holding = false
let checkIn = 0

function setRaised(on: boolean) {
  setScoped(false, false)
  const was = raised
  raised = on
  onTarget = 0
  holdCamera(on && WEAPON_HANDLING.aimInFirstPerson)
  aiming = false
  aimLatch = false
  if (!mine || !view) return
  // raised: the gun in front of the camera shows and the one in the hand hides; lowered: the other way round
  const [x, y, z] = WEAPONS[mine.kind].view
  Tween.deleteFrom(view.entity)
  const t = Transform.getMutable(view.entity)
  t.position = Vector3.create(x, y, z) // from the hip, whatever it was doing
  t.scale = on ? Vector3.One() : Vector3.Zero()
  Transform.getMutable(mine.anim.entity).scale = on ? Vector3.Zero() : Vector3.One()
  if (on) {
    play(view, 'raise', 0.32)
    playSound('raise')
    wait = Math.max(wait, 0.3) // no shot until it is up
  } else {
    play(view, 'idle', 0)
    if (was) playSound('lower')
  }
}

// ------------------------------------------------------------------ aiming down the sights
let aiming = false
let aimLatch = false // the on-screen AIM button: tapped on, tapped off

/** The on-screen shooting-mode button was tapped (phones have no F key to press). */
export function toggleShootingMode() {
  if (!mine) return
  holstered = false
  setRaised(!raised)
}

// The on-screen FIRE button (phones): held down like the mouse button.
let touchFire = false
let menuBlockUntil = 0 // Date.now() until which the gun will not fire: the menu is (or was just) open

/** The HUD, every frame: is the menu open? While it is, and for a moment after (the click that
 * closes it), the gun does not fire. */
export function blockShooting(menuOpen: boolean) {
  if (menuOpen) menuBlockUntil = Date.now() + 300
}
let touchFireDown = false
export function setTouchFire(on: boolean) {
  if (on && !touchFire) touchFireDown = true
  touchFire = on
}

/** The on-screen AIM button was tapped (phones have no Shift to hold). */
export function toggleAim() {
  if (!mine || !raised) return
  aimLatch = !aimLatch
  wait = Math.max(wait, 0.15) // the tap itself is not a shot
}

function setAiming(on: boolean) {
  if (on === aiming) return
  aiming = on
  if (!mine || !view) return
  const spec = WEAPONS[mine.kind]
  const [a, b] = on ? [spec.view, spec.aim] : [spec.aim, spec.view]
  // a tween, so the engine slides the gun across smoothly
  Tween.setMove(view.entity, Vector3.create(a[0], a[1], a[2]), Vector3.create(b[0], b[1], b[2]), WEAPON_HANDLING.aimTime * 1000, EasingFunction.EF_EASEOUTQUAD)
}

// ------------------------------------------------------------------ the scope
/** Looking through a scope: which way it points (degrees; pitch is positive downward), the jolt of the last shot, where the eye is from the player's position, and whether the view is magnified. */
type Scope = { yaw: number; pitch: number; kick: number; eye: Vector3; zoom: boolean }
let scoped: Scope | undefined
let aimFor = 0 // seconds the gun has been held up
let climb = 0 // how fast the player is rising or falling (metres a second)
let lastY: number | undefined
// Scoping needs a steady footing: while the player is walking or running the scope stays down
// (the gun can still be aimed), and it only comes up once they have stood still for a moment.
let pace = 0 // how fast the player is moving across the ground (metres a second, smoothed)

// The gun in front of the camera moves as a whole (the models have no clips for these), on top
// of wherever it sits: the launcher's reload, and any gun overheating.
// Reload: after the shot's kick it dips and tips down and to the side, a rocket clunks in, and it
// swings back up as it is ready.
// Overheating: as it gets hot the barrel glows, dull red and then orange, and it trembles near the
// top. When it locks it jolts and rattles, then is held down and turned away on its side, venting
// steam, glowing white-hot and fading as it cools; when it can fire again it swings back up.
let motionBase: { entity: Entity; pos: Vector3; rot: Quaternion } | undefined
let reloadWas = 0
let lockedFor = 0 // seconds since it overheated, while it stays locked
let wasLocked = false
let vent = 0 // how far into the venting pose it is, 0 to 1 (eases in and out)
let fxTime = 0
const smooth = (x: number) => {
  const c = Math.min(1, Math.max(0, x))
  return c * c * (3 - 2 * c)
}

function viewMotion(dt: number) {
  fxTime += dt
  if (!mine || !view) return
  if (motionBase && motionBase.entity !== view.entity) motionBase = undefined // a different gun now
  const spec = WEAPONS[mine.kind]
  if (!raised) {
    // put away: back where it sits, ready for when it comes up again
    if (motionBase) {
      const t = Transform.getMutable(view.entity)
      t.position = motionBase.pos
      t.rotation = motionBase.rot
      motionBase = undefined
    }
    vent = 0
    wasLocked = locked
    return
  }
  // ---- the reload (the launcher)
  const r = spec.mode === 'rocket' && wait > 0.05 ? 1 - Math.min(1, wait / spec.interval) : 1 // 0 just fired .. 1 ready
  // down quickly after the kick, held while it loads, back up for the end
  const f = locked ? 0 : r < 0.12 ? 0 : r < 0.32 ? smooth((r - 0.12) / 0.2) : r < 0.74 ? 1 : smooth((1 - r) / 0.26)
  if (reloadWas < 0.5 && r >= 0.5 && r < 1 && !locked) playSound('clamp', { volume: 0.55, pitch: 1.35 })
  if (reloadWas < 0.86 && r >= 0.86 && r < 1 && !locked) playSound('raise', { volume: 0.5, pitch: 0.85 })
  reloadWas = r
  // ---- overheating
  if (locked && !wasLocked) {
    lockedFor = 0
    playSound('lower', { volume: 0.6, pitch: 0.75 }) // it clanks down
  }
  if (!locked && wasLocked) playSound('raise', { volume: 0.55, pitch: 1.15 }) // cool again, back up
  wasLocked = locked
  lockedFor = locked ? lockedFor + dt : 0
  vent = locked ? Math.min(1, vent + dt * 3.2) : Math.max(0, vent - dt * 2.6)
  const v = smooth(vent)
  const jolt = locked ? Math.max(0, 1 - lockedFor / 0.22) : 0 // the kick as it locks
  const rattle = locked ? Math.max(0, 1 - lockedFor / 0.9) : 0 // then a rattle that dies away
  const tremble = !locked && heat > 0.8 ? Math.min(1, (heat - 0.8) / 0.2) : 0 // nearly there
  const shake = rattle + tremble * 0.3
  const sx = shake * (Math.sin(fxTime * 53) * 0.006 + Math.sin(fxTime * 91) * 0.004)
  const sy = shake * (Math.sin(fxTime * 67) * 0.006 + Math.sin(fxTime * 113) * 0.003)
  const sr = shake * Math.sin(fxTime * 79) * 2.5
  heatGlow(spec, view.entity)
  steamFrom(spec, view.entity, dt)
  // ---- the two together, on top of where it sits
  const moving = f > 0 || v > 0.001 || shake > 0.001 || jolt > 0
  if (moving && !motionBase) {
    const t = Transform.get(view.entity)
    motionBase = { entity: view.entity, pos: Vector3.clone(t.position), rot: Quaternion.create(t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w) }
  }
  if (!motionBase) return
  const t = Transform.getMutable(view.entity)
  t.position = Vector3.add(motionBase.pos, Vector3.create(0.03 * f + 0.05 * v + sx, -0.1 * f - 0.13 * v + sy + 0.02 * jolt, -0.06 * f - 0.05 * v - 0.03 * jolt))
  const reloadTurn = Quaternion.fromEulerDegrees(30 * f, 8 * f, -14 * f)
  // held down and away on its side, muzzle tipped up to let the heat out
  const ventTurn = Quaternion.fromEulerDegrees(-16 * v - 14 * jolt, -14 * v, 38 * v + sr)
  t.rotation = Quaternion.multiply(motionBase.rot, Quaternion.multiply(reloadTurn, ventTurn))
  if (!moving) motionBase = undefined // back where it was: let it go
}

// The glow of a hot barrel: a soft light along it and a brighter spot at the muzzle, children of
// the gun in front of the camera so they move with it.
type Glow = { owner: Entity; barrel: Entity; tip: Entity; shown: string }
let hotGlow: Glow | undefined
const HOT_COLD: [number, number, number] = [0.75, 0.1, 0.02] // dull red
const HOT_MID: [number, number, number] = [1, 0.42, 0.06] // orange
const HOT_WHITE: [number, number, number] = [1, 0.85, 0.6] // white-hot
function heatGlow(spec: WeaponSpec, owner: Entity) {
  if (hotGlow && hotGlow.owner !== owner) dropGlow()
  if (!hotGlow) {
    const barrel = engine.addEntity()
    const tip = engine.addEntity()
    for (const e of [barrel, tip]) {
      Transform.create(e, { parent: owner, scale: Vector3.Zero() })
      MeshRenderer.setPlane(e)
      Billboard.create(e, { billboardMode: BillboardMode.BM_ALL })
    }
    hotGlow = { owner, barrel, tip, shown: '' }
  }
  // how hot it looks: from just over half heat up; once locked, white-hot fading as it cools
  const g = locked ? Math.max(0.3, Math.min(1, heat)) * (0.88 + 0.12 * Math.sin(fxTime * 9)) : smooth((heat - 0.5) / 0.5)
  const mid = (a: number, b: number, k: number) => a + (b - a) * k
  const col: [number, number, number] = locked
    ? [0, 1, 2].map((i) => mid(HOT_MID[i], HOT_WHITE[i], Math.min(1, heat))) as [number, number, number]
    : [0, 1, 2].map((i) => mid(HOT_COLD[i], HOT_MID[i], g)) as [number, number, number]
  const [my, mz] = spec.middle
  const [ty, tz] = spec.muzzle
  const length = Math.max(0.12, Math.hypot(ty - my, tz - mz))
  const size = g < 0.02 ? 0 : 1
  Transform.getMutable(hotGlow.barrel).position = Vector3.create(0, (my + ty) / 2, (mz + tz) / 2)
  Transform.getMutable(hotGlow.barrel).scale = Vector3.scale(Vector3.One(), size * length * (0.9 + 0.5 * g))
  Transform.getMutable(hotGlow.tip).position = Vector3.create(0, ty, tz)
  Transform.getMutable(hotGlow.tip).scale = Vector3.scale(Vector3.One(), size * (0.07 + 0.09 * g))
  // the material only when the look has really changed (a few steps of brightness and colour)
  const key = `${Math.round(g * 12)}:${locked ? 1 : 0}:${Math.round(heat * 6)}`
  if (key === hotGlow.shown || size === 0) return
  hotGlow.shown = key
  Material.setPbrMaterial(hotGlow.barrel, softGlow(col, 1.5 + 4 * g, 0.25 + 0.45 * g, GLOW_TEX))
  Material.setPbrMaterial(hotGlow.tip, softGlow(col, 3 + 6 * g, 0.5 + 0.4 * g, GLOW_TEX))
}

function dropGlow() {
  if (!hotGlow) return
  engine.removeEntity(hotGlow.barrel)
  engine.removeEntity(hotGlow.tip)
  hotGlow = undefined
}

// Steam off an overheated gun: soft puffs from the muzzle that rise, swell and thin away. They
// are left in the world where they came out (so they trail behind as the player moves).
type Puff = { entity: Entity; at: Vector3; vel: Vector3; age: number; life: number; size: number }
const puffs: Puff[] = []
const sparePuffs: Entity[] = []
const MAX_PUFFS = 22
let steamIn = 0
function steamFrom(spec: WeaponSpec, owner: Entity, dt: number) {
  steamIn -= dt
  // thick as it locks, thinning as it cools; a wisp now and then when it is nearly overheating
  const every = locked ? (lockedFor < 1.2 ? 0.06 : 0.14 + 0.2 * (1 - Math.min(1, heat))) : heat > 0.85 ? 0.3 : 0
  if (every <= 0 || steamIn > 0 || puffs.length >= MAX_PUFFS) return
  steamIn = every
  const cam = Transform.getOrNull(engine.CameraEntity)
  const gun = Transform.getOrNull(owner)
  if (!cam || !gun || gun.scale.x === 0) return
  // the muzzle in the world: through the gun's place and turn in front of the camera
  const local = Vector3.add(gun.position, Vector3.rotate(Vector3.create(0, spec.muzzle[0], spec.muzzle[1]), gun.rotation))
  const at = Vector3.add(cam.position, Vector3.rotate(local, cam.rotation))
  const forward = Vector3.rotate(Vector3.Forward(), cam.rotation)
  const jitter = () => (Math.random() - 0.5) * 0.04
  const entity = sparePuffs.pop() ?? engine.addEntity()
  Transform.createOrReplace(entity, { position: at, scale: Vector3.Zero() })
  MeshRenderer.setPlane(entity)
  Billboard.createOrReplace(entity, { billboardMode: BillboardMode.BM_ALL })
  if (!Material.has(entity)) {
    Material.setPbrMaterial(entity, {
      texture: GLOW_TEX,
      albedoColor: Color4.create(0.86, 0.86, 0.9, 0.32),
      emissiveColor: Color3.create(0.5, 0.5, 0.55),
      emissiveIntensity: 0.25,
      emissiveTexture: GLOW_TEX,
      metallic: 0,
      roughness: 1,
      castShadows: false,
      transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND
    })
  }
  const loud = locked ? 1 : 0.5
  puffs.push({
    entity,
    at: Vector3.create(at.x + jitter(), at.y + jitter(), at.z + jitter()),
    vel: Vector3.create(forward.x * 0.25 + jitter() * 6, 0.55 + Math.random() * 0.45, forward.z * 0.25 + jitter() * 6),
    age: 0,
    life: 0.9 + Math.random() * 0.7,
    size: (0.22 + Math.random() * 0.18) * loud
  })
}

/** Every frame, gun or no gun: the puffs already out carry on rising and thinning. */
function steamStep(dt: number) {
  for (let i = puffs.length - 1; i >= 0; i--) {
    const p = puffs[i]
    p.age += dt
    const k = p.age / p.life
    if (k >= 1) {
      Transform.getMutable(p.entity).scale = Vector3.Zero()
      sparePuffs.push(p.entity)
      puffs.splice(i, 1)
      continue
    }
    p.at = Vector3.add(p.at, Vector3.scale(p.vel, dt))
    p.vel = Vector3.create(p.vel.x * (1 - dt * 1.5), p.vel.y * (1 - dt * 0.4), p.vel.z * (1 - dt * 1.5)) // slows as it spreads
    // swells as it rises, then thins to nothing
    const s = p.size * (0.25 + 0.75 * smooth(k * 2)) * (1 - smooth((k - 0.6) / 0.4))
    const t = Transform.getMutable(p.entity)
    t.position = p.at
    t.scale = Vector3.create(s, s, s)
  }
  if (!mine || !view) dropGlow() // the gun is gone: its glow goes with it
}

// Running holsters the gun: faster than WEAPON_HANDLING.holsterSpeed and it goes down (out of
// shooting mode); once they have slowed under unholsterSpeed for a moment it comes back up by
// itself. Only a gun that was up and put away by running comes back. Not while a floor is
// turning (being carried round is not running).
let holstered = false
let slowFor = 0
function holsterWhileRunning(dt: number) {
  const h = WEAPON_HANDLING
  if (!h.holsterWhenRunning || floorsTurning()) return
  if (raised && pace > h.holsterSpeed) {
    console.log(`[GUNS] holstered: running at ${pace.toFixed(1)} m/s`)
    setRaised(false)
    holstered = true
    slowFor = 0
    return
  }
  if (!holstered || raised) {
    holstered = false // up again some other way (a new gun comes up by itself)
    return
  }
  slowFor = pace < h.unholsterSpeed ? slowFor + dt : 0
  if (slowFor < 0.25) return
  holstered = false
  setRaised(true)
}
let lastXZ: [number, number] | undefined
let stillFor = 0 // seconds since the player last moved
let steady = true // still enough to look through a scope
const scopeCams = new Map<WeaponKind, Entity>()

/** The scene's own camera for a scoped gun: its field of view is the scope's. */
function scopeCam(kind: WeaponKind): Entity {
  let cam = scopeCams.get(kind)
  if (cam === undefined) {
    cam = engine.addEntity()
    Transform.create(cam, { position: Vector3.create(CENTER, 60, CENTER) })
    VirtualCamera.create(cam, { defaultTransition: { transitionMode: VirtualCamera.Transition.Time(0) }, fov: WEAPONS[kind].scope?.fov ?? 30 })
    scopeCams.set(kind, cam)
  }
  return cam
}

function scopeTurn(s: Scope) {
  return Quaternion.fromEulerDegrees(s.pitch - s.kick, s.yaw, 0)
}

/** Where the scope's camera is: a little in front of the player's eye, so their own head is never in the picture. */
function scopePlace(s: Scope) {
  const me = Transform.getOrNull(engine.PlayerEntity)
  const rotation = scopeTurn(s)
  const forward = Vector3.rotate(Vector3.Forward(), rotation)
  const eye = Vector3.add(me ? me.position : Vector3.Zero(), s.eye)
  return { eye, rotation, forward, position: Vector3.add(eye, Vector3.scale(forward, 0.3)) }
}

function setScoped(on: boolean, lookWhereItPointed = true) {
  if (on === (scoped !== undefined)) return
  if (!mine || !view) {
    scoped = undefined
    return
  }
  const spec = WEAPONS[mine.kind]
  const me = Transform.getOrNull(engine.PlayerEntity)
  if (on) {
    const cam = Transform.getOrNull(engine.CameraEntity)
    if (!spec.scope || !cam || !me) return
    // it starts out pointing wherever the player was looking
    const f = Vector3.normalize(Vector3.rotate(Vector3.Forward(), cam.rotation))
    const zoom = WEAPON_HANDLING.scopeZoom && !isMobile()
    scoped = {
      yaw: (Math.atan2(f.x, f.z) * 180) / Math.PI,
      pitch: (-Math.asin(Math.max(-1, Math.min(1, f.y))) * 180) / Math.PI,
      kick: 0,
      eye: Vector3.subtract(cam.position, me.position),
      zoom
    }
    Transform.getMutable(view.entity).scale = Vector3.Zero() // the eye is at the scope: no gun in the picture
    playSound('scope')
    if (zoom) {
      const at = scopePlace(scoped)
      Transform.createOrReplace(scopeCam(mine.kind), { position: at.position, rotation: at.rotation })
      MainCamera.createOrReplace(engine.CameraEntity, { virtualCameraEntity: scopeCam(mine.kind) })
    }
    return
  }
  const was = scoped!
  scoped = undefined
  const [x, y, z] = aiming ? spec.aim : spec.view
  const t = Transform.getMutable(view.entity)
  t.position = Vector3.create(x, y, z)
  t.scale = raised ? Vector3.One() : Vector3.Zero()
  if (!was.zoom) return
  MainCamera.createOrReplace(engine.CameraEntity, { virtualCameraEntity: undefined })
  // The player's own camera has not moved while the scope was up: turn it to where the scope
  // ended. The only way a scene can do that is to "move" the player to where they already are,
  // so it is skipped while they are rising or falling (a lift, a jump), where that would jolt.
  if (lookWhereItPointed && me && WEAPON_HANDLING.scopeTurnsCamera && Math.abs(climb) < 0.3) {
    const at = scopePlace({ ...was, kick: 0 })
    movePlayerTo({ newRelativePosition: Vector3.create(me.position.x, me.position.y, me.position.z), cameraTarget: Vector3.add(at.eye, Vector3.scale(at.forward, 100)) }).catch(() => {})
  }
}

/** Every frame in a magnified scope: turn it by however far the mouse has moved, and keep it at the player's eye. */
function driveScope(s: Scope, spec: WeaponSpec, dt: number) {
  const moved = PrimaryPointerInfo.getOrNull(engine.RootEntity)?.screenDelta
  const perCount = (WEAPON_HANDLING.scopeSens * (spec.scope?.fov ?? 60)) / 60 // slower the more it magnifies
  if (moved) {
    s.yaw += moved.x * perCount
    s.pitch = Math.max(-85, Math.min(85, s.pitch + moved.y * perCount))
  }
  s.kick *= Math.max(0, 1 - 9 * dt) // the jolt of a shot settles
  const at = scopePlace(s)
  Transform.createOrReplace(scopeCam(mine!.kind), { position: at.position, rotation: at.rotation })
}

function holdCamera(on: boolean) {
  if (on === holding) return
  holding = on
  if (aimArea === undefined) {
    // one box round the whole scene, so nothing the arm does to a player can carry them out of it
    aimArea = engine.addEntity()
    Transform.create(aimArea, { position: Vector3.create(CENTER, 100, CENTER) })
  }
  if (on) CameraModeArea.createOrReplace(aimArea, { area: Vector3.create(600, 600, 600), mode: CameraType.CT_FIRST_PERSON })
  else CameraModeArea.deleteFrom(aimArea)
  checkIn = 1.5
}

// The engine only switches the camera when it notices the player inside the box. If a raised gun
// has not got first person after a moment, take the box away and put it back.
function cameraSystem(dt: number) {
  if (!raised || !WEAPON_HANDLING.aimInFirstPerson) return
  if (scoped?.zoom) {
    checkIn = 1.5 // the scope's camera has the view: that is not the engine missing the box
    return
  }
  checkIn -= dt
  if (checkIn > 0) return
  const mode = CameraMode.getOrNull(engine.CameraEntity)?.mode
  if (holding && (mode === undefined || mode === CameraType.CT_FIRST_PERSON)) {
    checkIn = 1.5
    return
  }
  holdCamera(!holding)
  if (!holding) checkIn = 0.15
}

// other players' guns, so everyone sees who is carrying what
const theirs = new Map<string, Carried>()

function showTheirGun(id: string, kind: WeaponKind) {
  if (!id || id === myId() || KINDS.indexOf(kind) < 0) return
  const have = theirs.get(id)
  if (have) {
    if (have.kind !== kind) swapGun(have, kind)
    return
  }
  theirs.set(id, followGun(kind, id))
  console.log('[GUNS] ' + id + ' carries the ' + WEAPONS[kind].name)
}

/** Every frame: each other player's gun to their right side, facing their way (hidden if they cannot be seen). */
function followSystem() {
  if (!theirs.size) return
  const where = new Map<string, { position: Vector3; rotation: Quaternion }>()
  for (const [entity, who] of engine.getEntitiesWith(PlayerIdentityData)) {
    const t = Transform.getOrNull(entity)
    if (who.address && t) where.set(who.address.toLowerCase(), { position: t.position, rotation: t.rotation })
  }
  const [x, y, z] = WEAPON_HANDLING.carryOffset
  for (const [id, c] of theirs) {
    const at = where.get(id)
    const t = Transform.getMutable(c.holder)
    if (!at || id === carriedPlayer()) { // out of sight, or in the arm's fist
      t.scale = Vector3.Zero()
      continue
    }
    t.position = Vector3.add(at.position, Vector3.rotate(Vector3.create(x, y, z), at.rotation))
    t.rotation = at.rotation
    t.scale = Vector3.One()
  }
}

function hideTheirGun(id: string) {
  const c = theirs.get(id)
  if (!c) return
  dropModel(c.anim)
  engine.removeEntity(c.holder)
  theirs.delete(id)
}

function forgetLeavers() {
  const here = new Set(scenePlayers().map((p) => p.id))
  for (const [id, c] of theirs) {
    if (here.has(id)) continue
    dropModel(c.anim)
    engine.removeEntity(c.holder)
    theirs.delete(id)
  }
}

// Who carries which gun, as the server last said: address -> the gun's number in KINDS.
let carried: Record<string, number> = {}

/** Put the right gun in every other player's hand, and take away any they no longer carry. */
function showGuns() {
  for (const id of [...theirs.keys()]) if (!(KINDS[carried[id]] !== undefined)) hideTheirGun(id)
  for (const id in carried) {
    const kind = KINDS[carried[id]]
    if (kind) showTheirGun(id, kind) // someone whose avatar this scene cannot see yet is tried again shortly
  }
}

// ------------------------------------------------------------------ what shots look like
type Streak = { entity: Entity; life: number }
const streaks: Streak[] = []
const spare: Entity[] = []

function glow(c: [number, number, number], strength: number) {
  return {
    albedoColor: Color4.create(c[0], c[1], c[2], 1),
    emissiveColor: Color3.create(c[0], c[1], c[2]),
    emissiveIntensity: strength,
    metallic: 0,
    roughness: 1,
    castShadows: false
  }
}

/** A bright streak from a to b that fades out after `life` seconds. */
function streak(a: Vector3, b: Vector3, color: [number, number, number], width: number, life: number) {
  const d = Vector3.subtract(b, a)
  const len = Vector3.length(d)
  if (len < 0.05) return
  const entity = spare.pop() ?? engine.addEntity()
  Transform.createOrReplace(entity, {
    position: Vector3.lerp(a, b, 0.5),
    rotation: Quaternion.lookRotation(Vector3.normalize(d)),
    scale: Vector3.create(width, width, len)
  })
  MeshRenderer.setBox(entity)
  Material.setPbrMaterial(entity, glow(color, 6))
  streaks.push({ entity, life })
}

type Burst = { entity: Entity; at: Vector3; age: number; life: number; size: number }
const bursts: Burst[] = []

/** A flash where a shot lands. */
function burst(at: Vector3, color: [number, number, number], size: number, life: number) {
  const entity = spare.pop() ?? engine.addEntity()
  Transform.createOrReplace(entity, { position: at, scale: Vector3.create(size * 0.3, size * 0.3, size * 0.3) })
  MeshRenderer.setSphere(entity)
  Material.setPbrMaterial(entity, glow(color, 8))
  bursts.push({ entity, at, age: 0, life, size })
}

function retire(entity: Entity) {
  MeshRenderer.deleteFrom(entity)
  Material.deleteFrom(entity)
  Transform.createOrReplace(entity, { position: Vector3.create(CENTER, -50, CENTER), scale: Vector3.Zero() })
  spare.push(entity)
}

type Rocket = { entity: Entity; from: Vector3; to: Vector3; t: number; time: number; color: [number, number, number]; land?: () => void }
const rockets: Rocket[] = []

function rocket(from: Vector3, to: Vector3, speed: number, color: [number, number, number], land?: () => void) {
  const entity = spare.pop() ?? engine.addEntity()
  Transform.createOrReplace(entity, { position: from, scale: Vector3.create(0.35, 0.35, 0.35) })
  MeshRenderer.setSphere(entity)
  Material.setPbrMaterial(entity, glow(color, 10))
  rockets.push({ entity, from, to, t: 0, time: Math.max(0.05, Vector3.distance(from, to) / speed), color, land })
}

function effectsSystem(dt: number) {
  for (let i = streaks.length - 1; i >= 0; i--) {
    streaks[i].life -= dt
    if (streaks[i].life <= 0) retire(streaks.splice(i, 1)[0].entity)
  }
  for (let i = bursts.length - 1; i >= 0; i--) {
    const b = bursts[i]
    b.age += dt
    if (b.age >= b.life) {
      retire(bursts.splice(i, 1)[0].entity)
      continue
    }
    const s = b.size * (0.3 + 0.7 * (b.age / b.life))
    Transform.getMutable(b.entity).scale = Vector3.create(s, s, s)
  }
  for (let i = rockets.length - 1; i >= 0; i--) {
    const r = rockets[i]
    r.t += dt
    const f = Math.min(1, r.t / r.time)
    const p = Vector3.lerp(r.from, r.to, f)
    Transform.getMutable(r.entity).position = p
    if (f < 1) {
      if (f > 0.03) streak(Vector3.lerp(r.from, r.to, Math.max(0, f - 0.03)), p, r.color, 0.12, 0.12) // a short tail
      continue
    }
    retire(rockets.splice(i, 1)[0].entity)
    burst(r.to, r.color, 5, 0.35)
    playSound('explosion', { at: r.to })
    r.land?.()
  }
}

// ------------------------------------------------------------------ damage, sent to the server
let pending = 0
let sendIn = 0
const spotPending = new Map<number, number>() // damage to each weak spot, to tell the server (it overloads them)

function reportDamage(amount: number) {
  if (amount > 0 && !isBossDown()) pending += amount
}

function damageSystem(dt: number) {
  sendIn -= dt
  if (sendIn > 0 || pending <= 0) return
  sendIn = 0.2
  if (isLeader()) damageBoss(pending, myId())
  else void room.send('dmg', { d: Math.round(pending * 10) / 10 }) // the server knows who it came from
  pending = 0
  if (!isLeader()) for (const [i, d] of spotPending) void room.send('spotHit', { i, d: Math.round(d * 10) / 10 })
  spotPending.clear()
}

// ------------------------------------------------------------------ aiming and hitting
// What the HUD shows about the last hit
let hitAge = 99
let hitZone: HitZone = 'arm'
let hitImmune = false // the last hit landed while the arm was overloading, and did nothing
let hitDamage = 0 // the damage of the hits landing now, added up while they keep coming (for the HUD's number)

/** For the HUD: the gun in hand, whether it is raised and aimed, how hot it is, and how long ago a shot last landed on the arm. */
export function weaponHud() {
  const spec = mine ? WEAPONS[mine.kind] : undefined
  // the launcher between rockets: how much of its reload is still to go (0 when ready)
  const reload = spec?.mode === 'rocket' && wait > 0.05 ? Math.min(1, wait / spec.interval) : 0
  // a gun that overheats on a count: seconds until it can fire again, and how many recent shots count against it
  const lockLeft = spec?.overheat && locked ? Math.max(0, lockUntil - Date.now() / 1000) : 0
  const hot = spec?.overheat && !locked ? shotTimes.length : 0
  return { spec, heat, locked, lockLeft, hot, reload, hitAge, hitZone, hitDamage, hitImmune, raised, aiming, scoped: scoped !== undefined, scopeBlocked: aiming && !!spec?.scope && !steady, ramp: spec?.mode === 'beam' ? beamBoost(spec) : 1 }
}

function beamBoost(spec: WeaponSpec) {
  return 1 + ((spec.rampTo ?? 1) - 1) * Math.min(1, onTarget / (spec.rampTime ?? 1))
}

/** The sound of each gun firing (the beam cutter's is a loop for as long as it is on). */
const SHOT: Record<WeaponKind, SoundName> = { pistol: 'gun_pistol', rifle: 'gun_rifle', scatter: 'gun_scatter', launcher: 'gun_launcher', beam: 'beam_zap' }
let beamHeard = -9 // when this player's beam last fired

type Aim = { origin: Vector3; forward: Vector3; right: Vector3; up: Vector3; muzzle: Vector3 }

/** Where the shot starts and which way it goes: straight out of the middle of the screen. */
function aim(spec: WeaponSpec): Aim | undefined {
  const cam = Transform.getOrNull(engine.CameraEntity)
  const me = Transform.getOrNull(engine.PlayerEntity)
  if (!cam || !me) return undefined
  if (scoped?.zoom) {
    // through the scope: from the scope's own camera, down the middle of the reticle
    const at = scopePlace(scoped)
    const right = Vector3.normalize(Vector3.rotate(Vector3.Right(), at.rotation))
    const up = Vector3.cross(at.forward, right)
    const muzzle = Vector3.add(Vector3.add(at.position, Vector3.scale(up, -0.1)), Vector3.scale(at.forward, 0.5)) // the streak starts just under the view
    return { origin: at.position, forward: at.forward, right, up, muzzle }
  }
  const forward = Vector3.normalize(Vector3.rotate(Vector3.Forward(), cam.rotation))
  const right = Vector3.normalize(Vector3.rotate(Vector3.Right(), cam.rotation))
  const up = Vector3.cross(forward, right)
  // In third person the camera hangs behind the player. Start the ray level with the player, so
  // a rail or a wall between the camera and the player's back cannot swallow the shot.
  const head = Vector3.add(me.position, Vector3.create(0, 1.4, 0))
  const ahead = Math.max(0, Vector3.dot(Vector3.subtract(head, cam.position), forward))
  const origin = Vector3.add(cam.position, Vector3.scale(forward, ahead))
  // the streak is drawn from the muzzle of the gun in front of the camera
  const [vx, vy, vz] = aiming ? spec.aim : spec.view
  const muzzle = Vector3.add(Vector3.add(Vector3.add(cam.position, Vector3.scale(right, vx)), Vector3.scale(up, vy + spec.muzzle[0])), Vector3.scale(forward, vz + spec.muzzle[1]))
  return { origin, forward, right, up, muzzle }
}

function stray(a: Aim, degrees: number) {
  if (degrees <= 0) return a.forward
  const reach = Math.tan((degrees * Math.PI) / 180) * Math.sqrt(Math.random())
  const turn = Math.random() * Math.PI * 2
  const off = Vector3.add(Vector3.scale(a.right, reach * Math.cos(turn)), Vector3.scale(a.up, reach * Math.sin(turn)))
  return Vector3.normalize(Vector3.add(a.forward, off))
}

// Rays are cast from a small pool of helper entities, one ray each at a time
const rayPool: Entity[] = []
let nextRay = 0
function rayEntity(origin: Vector3) {
  if (rayPool.length < 12) rayPool.push(engine.addEntity())
  const e = rayPool[nextRay++ % rayPool.length]
  Transform.createOrReplace(e, { position: origin })
  return e
}

type Landed = { end: Vector3; zone?: HitZone; distance: number; spot?: number }

function cast(origin: Vector3, direction: Vector3, range: number, done: (hit: Landed) => void) {
  raycastSystem.registerGlobalDirectionRaycast(
    {
      entity: rayEntity(origin),
      opts: { direction, maxDistance: range, queryType: RaycastQueryType.RQT_HIT_FIRST, collisionMask: ColliderLayer.CL_POINTER, continuous: false }
    },
    (result) => {
      const hit = result.hits[0]
      if (!hit || !hit.position) {
        done({ end: Vector3.add(origin, Vector3.scale(direction, range)), distance: range })
        return
      }
      const zone = hit.entityId === undefined ? undefined : bossZone(hit.entityId as Entity)
      const spot = zone === 'weak' ? weakSpotIndex(hit.entityId as Entity) : undefined
      done({ end: Vector3.create(hit.position.x, hit.position.y, hit.position.z), zone, distance: hit.length, spot })
    }
  )
}

function fade(spec: WeaponSpec, distance: number) {
  if (!spec.falloff) return 1
  const [full, none] = spec.falloff
  return distance <= full ? 1 : distance >= none ? 0 : 1 - (distance - full) / (none - full)
}

let hitHeard = 0 // when a hit was last sounded: a scatter gun's eight bolts are one sound, not eight

function landed(zone: HitZone | undefined, damage: number, spot?: number) {
  if (!zone || damage <= 0) return
  if (clock - hitHeard >= 0.07) {
    hitHeard = clock
    const glance = isInvulnerable() // a dull knock off an overloading arm
    playSound(zone === 'weak' && !glance ? 'hit_weak' : 'hit', { pitch: glance ? 0.6 : varied(0.06) })
  }
  const fresh = hitAge < 0.6
  hitAge = 0
  hitZone = zone
  hitImmune = isInvulnerable()
  if (hitImmune) {
    hitDamage = 0 // overloading: the shot glances off (the server would not take it anyway)
    return
  }
  const dealt = zoneDamage(zone, damage)
  const through = dealt * (1 - bossEvolution().armour) // what gets past its armour (the server takes the armour off itself)
  hitDamage = fresh ? hitDamage + through : through
  reportDamage(dealt)
  if (zone === 'weak' && spot !== undefined && !isBossDown()) spotPending.set(spot, (spotPending.get(spot) ?? 0) + dealt)
}

// tell the others about a shot now and then, so they see it too (not every bolt of a burst)
let tellIn = 0
function tell(kind: WeaponKind, a: Vector3, b: Vector3, every: number) {
  if (tellIn > 0) return
  tellIn = every
  const n = (v: number) => Math.round(v * 10) / 10
  void room.send('shot', { k: KINDS.indexOf(kind), ax: n(a.x), ay: n(a.y), az: n(a.z), bx: n(b.x), by: n(b.y), bz: n(b.z) })
}

function fire(kind: WeaponKind, spec: WeaponSpec) {
  const a = aim(spec)
  if (!a) return
  if (view) animateShot(view, kind, spec.interval * 2.5)
  if (scoped && spec.scope) scoped.kick += spec.scope.kick // the picture jolts
  if (spec.mode === 'beam') beamHeard = clock
  else playSound(SHOT[kind], { pitch: varied() })
  const w = WEAPON_HANDLING
  const steady = scoped && spec.scope ? spec.scope.spread : aiming ? w.aimSpread : 1
  if (spec.mode === 'rocket') {
    cast(a.origin, a.forward, spec.range, (hit) => {
      tell(kind, a.muzzle, hit.end, 0)
      rocket(a.muzzle, hit.end, spec.speed ?? 50, spec.color, () => landed(hit.zone, spec.damage, hit.spot))
    })
    return
  }
  if (spec.mode === 'beam') {
    cast(a.origin, a.forward, spec.range, (hit) => {
      streak(a.muzzle, hit.end, spec.color, w.beamWidth * (0.7 + 0.3 * beamBoost(spec)), spec.interval * 1.6)
      tell(kind, a.muzzle, hit.end, 0.25)
      if (hit.zone) {
        landed(hit.zone, spec.damage * spec.interval * beamBoost(spec), hit.spot)
        onTarget += spec.interval
        burst(hit.end, spec.color, 0.5 + 0.3 * beamBoost(spec), 0.12)
      } else onTarget = 0 // it has to stay on the arm to build up
    })
    return
  }
  for (let i = 0; i < spec.pellets; i++) {
    cast(a.origin, stray(a, spec.spread * steady), spec.range, (hit) => {
      streak(a.muzzle, hit.end, spec.color, w.tracerWidth, w.tracerTime)
      if (i === 0) tell(kind, a.muzzle, hit.end, 0.15)
      if (hit.zone) burst(hit.end, spec.color, 0.6, 0.12)
      landed(hit.zone, spec.damage * fade(spec, hit.distance), hit.spot)
    })
  }
}

function weaponSystem(dt: number) {
  hitAge += dt
  tellIn -= dt
  wait -= dt
  // the server is told what this player carries, again every few seconds in case it missed it
  // (or has only just woken up); and the other players' guns are put in their hands
  announceIn -= dt
  if (announceIn <= 0) {
    announceIn = 4
    forgetLeavers()
    showGuns()
    if (mine) void room.send('gun', { k: KINDS.indexOf(mine.kind) })
  }
  loopSound('beam_loop', clock - beamHeard < 0.22) // the beam's buzz, for as long as it keeps firing
  steamStep(dt)
  if (!mine) return
  // in the arm's fist: no gun to be seen (neither in front of the camera nor on the avatar), and no shooting
  const inFist = carriedPlayer() === myId()
  if (inFist !== wasInFist) {
    wasInFist = inFist
    if (view) Transform.getMutable(view.entity).scale = inFist || !raised ? Vector3.Zero() : Vector3.One()
    Transform.getMutable(mine.anim.entity).scale = inFist || raised ? Vector3.Zero() : Vector3.One()
  }
  if (inFist) return
  // A gun in the hand is always up and ready (only running puts it away for a moment), and there
  // is no aiming down the sights: shots go where the crosshair is, with the gun's own spread.
  setAiming(false)
  const spec = WEAPONS[mine.kind]
  // a scoped gun: once it is up, the view goes to the scope
  const me = Transform.getOrNull(engine.PlayerEntity)
  if (me && dt > 0) {
    climb = lastY === undefined ? 0 : (me.position.y - lastY) / dt
    lastY = me.position.y
    const step = lastXZ === undefined ? 0 : Math.hypot(me.position.x - lastXZ[0], me.position.z - lastXZ[1])
    lastXZ = [me.position.x, me.position.z]
    const now = step > 3 ? 0 : step / dt // a jump of metres in a frame is a teleport, not a step
    pace += (now - pace) * Math.min(1, dt * 12)
    stillFor = pace > WEAPON_HANDLING.scopeStillSpeed ? 0 : stillFor + dt
  }
  holsterWhileRunning(dt)
  viewMotion(dt)
  aimFor = aiming ? aimFor + dt : 0
  steady = !WEAPON_HANDLING.scopeNeedsStill || stillFor >= WEAPON_HANDLING.scopeSettle
  setScoped(aiming && !!spec.scope && aimFor >= WEAPON_HANDLING.aimTime && steady)
  if (scoped?.zoom) driveScope(scoped, spec, dt)
  const held = inputSystem.isPressed(InputAction.IA_POINTER) || touchFire
  const clicked = inputSystem.isTriggered(InputAction.IA_POINTER, PointerEventType.PET_DOWN) || touchFireDown
  touchFireDown = false
  const wants = raised && Date.now() >= menuBlockUntil && (spec.mode === 'auto' || spec.mode === 'beam' ? held : clicked)
  const count = spec.overheat
  const nowS = Date.now() / 1000
  if (count) {
    // counted, not heated: the shots still inside the window, or while locked, the time left
    shotTimes = shotTimes.filter((t) => nowS - t < count.within)
    heat = locked ? Math.max(0, (lockUntil - nowS) / count.lockFor) : shotTimes.length / count.shots
    if (locked && nowS >= lockUntil) {
      locked = false
      heat = 0
    }
  } else if (locked && heat <= 0.35) locked = false
  if (wants && !locked && wait <= 0) {
    fire(mine.kind, spec)
    wait = Math.max(wait, -dt) + spec.interval // keeps its rate whatever the frame rate
    if (count) {
      shotTimes.push(nowS)
      if (shotTimes.length >= count.shots) {
        shotTimes = []
        locked = true
        lockUntil = nowS + count.lockFor
        heat = 1
        playSound('overheat')
      }
      return
    }
    heat += spec.mode === 'beam' ? spec.heat * spec.interval : spec.heat
    if (heat >= 1) {
      heat = 1
      locked = true
      playSound('overheat')
    }
  } else if (!wants || locked) {
    if (!count) heat = Math.max(0, heat - spec.cooling * dt)
    if (spec.mode === 'beam') onTarget = 0
    if (view && view.clip === 'fire' && loops(mine.kind)) play(view, 'idle', 0) // trigger let go: the rifle and the beam stop at once
  }
}

// ------------------------------------------------------------------ setup
export function setupWeapons() {
  buildPickups()
  engine.addSystem(walkOverSystem)
  for (const kind of KINDS) if (WEAPONS[kind].scope) scopeCam(kind) // made now, so the engine has them ready
  // other players' shots, passed on by the server and drawn so everyone sees the fight
  room.onMessage('shotBy', (m) => {
    const who = String(m.who).toLowerCase()
    const kind = KINDS[m.k]
    if (!kind || who === myId()) return
    const spec = WEAPONS[kind]
    const shooter = theirs.get(who)
    if (shooter && shooter.kind === kind) animateShot(shooter.anim, kind, 0.45) // their gun kicks and flashes in their hand
    const a = Vector3.create(m.ax, m.ay, m.az)
    const b = Vector3.create(m.bx, m.by, m.bz)
    playSound(SHOT[kind], { at: a, pitch: varied() }) // and is heard, fainter the further off
    if (spec.mode === 'rocket') rocket(a, b, spec.speed ?? 50, spec.color)
    else streak(a, b, spec.color, spec.mode === 'beam' ? WEAPON_HANDLING.beamWidth : WEAPON_HANDLING.tracerWidth, spec.mode === 'beam' ? 0.3 : WEAPON_HANDLING.tracerTime)
  })
  // who carries which gun, from the server
  room.onMessage('guns', (m) => {
    try {
      const list = JSON.parse(m.json)
      if (list && typeof list === 'object') {
        if (JSON.stringify(list) !== JSON.stringify(carried)) console.log('[GUNS] from the server: ' + m.json)
        carried = list
      }
    } catch {
      return
    }
    showGuns()
  })
  engine.addSystem(animSystem)
  engine.addSystem(followSystem)
  engine.addSystem(weaponSystem)
  engine.addSystem(cameraSystem)
  engine.addSystem(effectsSystem)
  engine.addSystem(damageSystem)
}
