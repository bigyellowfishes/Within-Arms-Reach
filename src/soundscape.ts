import { engine } from '@dcl/sdk/ecs'
import { playSound, loopSound, setupSound, stopSound, varied } from './sound'
import { bossPhase, isSpinning, specialAttack, grabbing } from './boss'
import { movingPieces } from './modules'
import { isPursuing } from './searchlight'
import { roundHud } from './round'

// ============================================================================================
// What the world sounds like, apart from the guns (those are played from weapons.ts):
//
//   the lab       a quiet hum of plant and air, always
//   the music     the soundtrack under everything, from the top each round; it fades out on
//                 the results
//   the wall      a horn as it starts to shift, and grinding while its pieces move
//   the round     three beeps as the countdown ends, the blast door opening, a beep a second
//                 for the clock's last ten seconds, a fanfare when the arm is destroyed, a
//                 rising chord for escaping, and an impact and a falling drone for anyone
//                 left behind or contained when time runs out
//   the arm       a sound for each move, as long as the move: lunging out, lifting a player,
//                 hauling a platform, swinging back; the hand shutting, an alarm for as long as it is
//                 after somebody, its long run-down when beaten, its power-up for a new round
//
// Nothing here decides anything: it watches the round, the arm and the searchlight and plays
// what it sees change. So every player hears the same thing, each from their own scene.
// ============================================================================================

let seenRound: string | undefined
let introAt = -1e9 // Date.now() when the intro music last started
let duck = 1 // the soundtrack's own level: down while the intro plays over it
const INTRO_SECONDS = 23.5
let fade = 1 // the soundtrack fading out when a round ends; it starts again from the top for the next
const FADE_OUT = 6 // seconds (the results show for at least 10)
let seenArm: string | undefined
let seenShuffle = false
let lastBeep = 0

function soundscapeSystem(dt: number) {
  loopSound('lab_loop', true)
  // the soundtrack, always, looping under everything; it dips while the intro music plays
  const want = (Date.now() - introAt) / 1000 < INTRO_SECONDS ? 0.15 : 1
  duck += (want - duck) * Math.min(1, dt * (want < duck ? 3 : 0.8))
  // when a round ends (the results) it fades out and stops; it starts again from the beginning
  // when the next round's countdown starts
  const ended = roundHud().phase === 'won' || roundHud().phase === 'lost'
  fade = ended ? Math.max(0, fade - dt / FADE_OUT) : 1
  loopSound('soundtrack', fade > 0, duck * fade)

  // ---- the round
  const round = roundHud()
  if (round.phase === 'countdown' && round.opensIn !== undefined) {
    const left = Math.ceil(round.opensIn)
    if (left >= 1 && left <= 3 && left !== lastBeep) playSound('beep')
    lastBeep = left
  } else if ((round.phase === 'fight' || round.phase === 'escape') && round.left > 0 && round.left <= 10) {
    const left = Math.ceil(round.left)
    if (left !== lastBeep) playSound('beep', { pitch: left <= 3 ? 1.25 : 1 })
    lastBeep = left
  } else lastBeep = 0
  if (round.phase !== seenRound) {
    if (round.phase === 'fight') {
      playSound('door') // also heard by someone who arrives mid-fight: the door opens for them too
      if (round.time < 4) {
        playSound('intro') // the opening music, as the doors begin to open (not for someone arriving later)
        introAt = Date.now()
      }
    }
    else if (round.phase === 'escape') playSound('win') // the arm is destroyed (the extraction door plays its own sound)
    else if (round.phase === 'won' && round.escaped) playSound('extract') // aboard: a rush of air into a rising chord
    else if (round.phase === 'won' || round.phase === 'lost') playSound('lose') // left behind, or contained: an impact and a falling drone
    else if (seenRound !== undefined) {
      // a new round: the arm powers back up and the door is slammed shut (and the escape music,
      // longer than the results, stops)
      stopSound('extract')
      playSound('power_up')
      playSound('clamp', { volume: 0.8, pitch: 0.85 })
    }
    seenRound = round.phase
  }

  // ---- the arm
  const arm = bossPhase()
  if (arm !== seenArm) {
    // each move has its own sound, exactly as long as the move and following its speed, with a
    // clunk as it stops (tools/arm_servos.py); its searching sways are silent
    if (arm === 'reach') playSound('arm_reach', { pitch: varied(0.015) }) // (only a little: more would move its stop clunk off the stop)
    else if (arm === 'grab') playSound('clamp')
    else if (arm === 'carry') playSound(grabbing() === 'player' ? 'arm_lift' : 'arm_haul', { pitch: varied(0.015) })
    else if (arm === 'return') playSound('arm_return', { pitch: varied(0.015) })
    else if (arm === 'down' && seenArm !== undefined) playSound('power_down')
    seenArm = arm
  }
  loopSound('alarm_loop', (isPursuing() || isSpinning()) && arm !== 'down')

  // the wall: a horn as a shift starts, then grinding while pieces are on the move (a shift, or
  // the whole wall dropping into the portal); one piece moved on its own makes no noise here
  const shuffle = specialAttack() === 'shuffle'
  if (shuffle && !seenShuffle) playSound('shift')
  seenShuffle = shuffle
  const moving = movingPieces()
  loopSound('wall_loop', shuffle || moving >= 3, Math.min(1, 0.5 + moving / 10))
}

export function setupSoundscape() {
  setupSound()
  engine.addSystem(soundscapeSystem)
}
