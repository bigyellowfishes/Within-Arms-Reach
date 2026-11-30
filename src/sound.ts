import { engine, Entity, Transform, AudioSource } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { CENTER } from './floor'
import { SOUND } from './config'
import { isMobile } from '@dcl/sdk/platform'

// ============================================================================================
// Playing sounds. The files are in assets/sounds/: the guns, hits and pickup synthesised by
// tools/sounds.py, the rest recordings licensed from Envato (assets/sounds/SOURCES.md), and the
// game's own music (intro, and the soundtrack that loops under everything); how loud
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
  beam_loop: 1, alarm_loop: 1, lab_loop: 1, engine_loop: 1, intro: 1, soundtrack: 1,
  arm_loop: 1, wall_loop: 1, shift: 1, lose: 1, extract: 1,
  arm_reach: 2, arm_return: 1, arm_lift: 1, arm_haul: 1, arm2_strike: 1 // the arm's movements, tools/arm_servos.py
}
export type SoundName = keyof typeof VOICES

type Voice = { entity: Entity; late: boolean; base: number } // base: its loudness before the levels below
const pools = new Map<SoundName, { voices: Voice[]; next: number }>()
const loops = new Map<SoundName, { on: boolean; volume: number; asked: number }>()

// The player's own audio settings (the menu's AUDIO page), on top of SOUND.volume: everything, the
// music, and every other sound. 0 to 1.
const MUSIC = new Set<SoundName>(['intro', 'soundtrack'])
const audio = { master: 1, music: 1, effects: 1 }
export type AudioKind = keyof typeof audio

// Phones get a lighter soundtrack (mono, 22 kHz): the full one, five minutes of stereo, takes
// over 100 MB once it is unpacked to play, which a phone may not have to spare.
const file = (name: SoundName) => `assets/sounds/${name === 'soundtrack' && isMobile() ? 'soundtrack_lite' : name}.ogg`
const level = (name: SoundName) => SOUND.master * (SOUND.volume[name] ?? 1) * audio.master * (MUSIC.has(name) ? audio.music : audio.effects)

/** The player's audio settings, as they are now. */
export function audioSettings() {
  return audio
}

// The settings are kept between visits: a change is sent to the server a moment after the last
// press (src/link.ts), which saves it against the player's address; when they come back the
// server sends it to them (applySavedAudio). A change they make before it arrives wins.
let touched = false // the player has changed a setting in this visit
let saveAt = 0 // Date.now() when the settings are due to be sent to be kept (0: nothing to send)

/** The settings checked: three numbers from 0 to 1, or undefined if this is not that. */
export function cleanAudio(v: unknown): typeof audio | undefined {
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  const out = { master: 1, music: 1, effects: 1 }
  for (const k of Object.keys(out) as AudioKind[]) {
    const x = o[k]
    if (typeof x !== 'number' || !(x >= 0 && x <= 1)) return undefined
    out[k] = Math.round(x * 10) / 10
  }
  return out
}

/** The settings, if they have changed and are due to be sent to be kept (once each change). */
export function takeAudioToSave(): typeof audio | undefined {
  if (!saveAt || Date.now() < saveAt) return undefined
  saveAt = 0
  return { ...audio }
}

/** The server has sent what this player saved last time (JSON). */
export function applySavedAudio(json: string) {
  if (touched) return // they have already set it this visit
  let v: unknown
  try {
    v = JSON.parse(json)
  } catch {
    return
  }
  const saved = cleanAudio(v)
  if (!saved) return
  for (const k of Object.keys(saved) as AudioKind[]) applyAudio(k, saved[k])
}

/** Change one of the player's audio settings (0 to 1). Sounds already playing follow at once. */
export function setAudio(kind: AudioKind, value: number) {
  touched = true
  saveAt = Date.now() + 800
  applyAudio(kind, value)
}

function applyAudio(kind: AudioKind, value: number) {
  audio[kind] = Math.round(Math.max(0, Math.min(1, value)) * 10) / 10
  for (const [name, p] of pools) {
    for (const v of p.voices) {
      const a = AudioSource.getMutableOrNull(v.entity)
      if (a && a.playing && !a.loop) a.volume = Math.min(1, v.base * level(name))
    }
  }
  for (const [name, l] of [...loops]) loopSound(name, l.on, l.asked, true)
}

function pool(name: SoundName) {
  let p = pools.get(name)
  if (!p) {
    p = { voices: [], next: 0 }
    for (let k = 0; k < VOICES[name]; k++) {
      const entity = engine.addEntity()
      Transform.create(entity, { position: Vector3.create(CENTER, 40, CENTER) })
      // made silent now, so the file is already loaded the first time it is wanted
      AudioSource.create(entity, { audioClipUrl: file(name), playing: false, loop: false, volume: level(name), global: true })
      p.voices.push({ entity, late: false, base: 0 })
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
  const base = (opts.volume ?? 1) * (opts.at ? carried(opts.at) : 1)
  const volume = level(name) * base
  if (volume < 0.015) return
  const p = pool(name)
  const voice = p.voices[p.next++ % p.voices.length]
  voice.late = !voice.late
  voice.base = base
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

/** Stop every voice of a sound that is playing now (a long one-shot that has outstayed its moment). */
export function stopSound(name: SoundName) {
  const p = pools.get(name)
  if (!p) return
  for (const v of p.voices) {
    const a = AudioSource.getMutableOrNull(v.entity)
    if (a && a.playing) a.playing = false
  }
}

/** Start or stop a looping sound (calling it again with nothing changed does nothing). */
export function loopSound(name: SoundName, on: boolean, volume = 1, force = false) {
  const was = loops.get(name)
  const v = Math.min(1, level(name) * volume)
  if (was && was.on === on && Math.abs(was.volume - v) < (force ? 0.0001 : 0.02)) return
  loops.set(name, { on, volume: v, asked: volume })
  const entity = pool(name).voices[0].entity
  // only louder or quieter, still playing: change the volume where it is (starting it again would
  // send a long piece back to its beginning)
  const a = was && was.on && on ? AudioSource.getMutableOrNull(entity) : null
  if (a) a.volume = v
  // (started, or started again after stopping: from the beginning)
  else AudioSource.createOrReplace(entity, { audioClipUrl: file(name), playing: on, loop: true, volume: v, global: true, currentTime: 0 })
}

/** A pitch a little either side of true, so a run of the same shot does not sound like a machine. */
export function varied(spread = 0.04) {
  return 1 + (Math.random() * 2 - 1) * spread
}

/** Load every sound, so none is late the first time it is needed. */
export function setupSound() {
  for (const name of Object.keys(VOICES) as SoundName[]) pool(name)
}
