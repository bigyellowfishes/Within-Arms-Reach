import { engine, Entity, Transform, AudioSource } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { CENTER } from './floor'
import { SOUND } from './config'

// ============================================================================================
// Playing sounds. The files are in assets/sounds/: the guns and hits synthesised by
// tools/sounds.py, the rest recordings licensed from Envato (assets/sounds/SOURCES.md), and the
// intro music; how loud
// each one plays is SOUND.volume in config.ts.
//
// Every sound is played "global" (the same in both ears wherever its entity is) and this code
// fades it by distance itself when it is given a place. That keeps a shot from across the arena
// audible but quiet, whatever fall-off the engine would have applied to a positioned sound.
//
// A sound that can overlap itself (a rifle fires eleven times a second) has several voices, used
// in turn. A voice is told to start from a slightly different point each time (0 or a few
// thousandths of a second in), because the engine restarts a sound that is still playing only if
// its start point has changed.
// ============================================================================================

/** Every sound, and how many of it can be heard at once. */
const VOICES = {
  gun_pistol: 3, gun_rifle: 5, gun_scatter: 2, gun_launcher: 2, explosion: 6, beam_zap: 3,
  hit: 4, hit_weak: 3, overheat: 1, pickup: 1, raise: 1, lower: 1, scope: 1,
  servo: 1, clamp: 1, power_down: 1, power_up: 1, beep: 2, door: 1, win: 1, portal: 1,
  beam_loop: 1, alarm_loop: 1, lab_loop: 1, engine_loop: 1, intro: 1
}
export type SoundName = keyof typeof VOICES

type Voice = { entity: Entity; late: boolean }
const pools = new Map<SoundName, { voices: Voice[]; next: number }>()
const loops = new Map<SoundName, { on: boolean; volume: number }>()

const file = (name: SoundName) => `assets/sounds/${name}.ogg`
const level = (name: SoundName) => SOUND.master * (SOUND.volume[name] ?? 1)

function pool(name: SoundName) {
  let p = pools.get(name)
  if (!p) {
    p = { voices: [], next: 0 }
    for (let k = 0; k < VOICES[name]; k++) {
      const entity = engine.addEntity()
      Transform.create(entity, { position: Vector3.create(CENTER, 40, CENTER) })
      // made silent now, so the file is already loaded the first time it is wanted
      AudioSource.create(entity, { audioClipUrl: file(name), playing: false, loop: false, volume: level(name), global: true })
      p.voices.push({ entity, late: false })
    }
    pools.set(name, p)
  }
  return p
}

/** How much of a sound made at `at` reaches this player: all of it close by, none beyond SOUND.hearing metres. */
function carried(at: Vector3) {
  const ear = Transform.getOrNull(engine.CameraEntity) ?? Transform.getOrNull(engine.PlayerEntity)
  if (!ear) return 1
  const far = Vector3.distance(ear.position, at) / SOUND.hearing
  return far >= 1 ? 0 : (1 - far) * (1 - far)
}

/**
 * Play a sound once. `at`: where it is made (it is then fainter with distance; leave it out for
 * this player's own sounds). `volume` scales its usual level; `pitch` 1 is as recorded.
 */
export function playSound(name: SoundName, opts: { at?: Vector3; volume?: number; pitch?: number } = {}) {
  const volume = level(name) * (opts.volume ?? 1) * (opts.at ? carried(opts.at) : 1)
  if (volume < 0.015) return
  const p = pool(name)
  const voice = p.voices[p.next++ % p.voices.length]
  voice.late = !voice.late
  AudioSource.createOrReplace(voice.entity, {
    audioClipUrl: file(name),
    playing: true,
    loop: false,
    volume: Math.min(1, volume),
    pitch: opts.pitch ?? 1,
    global: true,
    currentTime: voice.late ? 0.004 : 0
  })
}

/** Start or stop a looping sound (calling it again with nothing changed does nothing). */
export function loopSound(name: SoundName, on: boolean, volume = 1) {
  const was = loops.get(name)
  const v = Math.min(1, level(name) * volume)
  if (was && was.on === on && Math.abs(was.volume - v) < 0.02) return
  loops.set(name, { on, volume: v })
  AudioSource.createOrReplace(pool(name).voices[0].entity, { audioClipUrl: file(name), playing: on, loop: true, volume: v, global: true })
}

/** A pitch a little either side of true, so a run of the same shot does not sound like a machine. */
export function varied(spread = 0.04) {
  return 1 + (Math.random() * 2 - 1) * spread
}

/** Load every sound, so none is late the first time it is needed. */
export function setupSound() {
  for (const name of Object.keys(VOICES) as SoundName[]) pool(name)
}
