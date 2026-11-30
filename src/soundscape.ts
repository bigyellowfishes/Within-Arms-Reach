import { engine } from '@dcl/sdk/ecs'
import { playSound, loopSound, setupSound } from './sound'
import { bossPhase, isSpinning } from './boss'
import { isPursuing } from './searchlight'
import { roundHud } from './round'

// ============================================================================================
// What the world sounds like, apart from the guns (those are played from weapons.ts):
//
//   the lab       a quiet hum of plant and air, always
//   the round     three beeps as the countdown ends, the blast door opening, a beep a second
//                 for the clock's last ten seconds, a fanfare when the arm is destroyed and
//                 again for escaping, or a low buzz for anyone left behind when time runs out
//   the arm       its motors as it reaches, the hand shutting, an alarm for as long as it is
//                 after somebody, its long run-down when beaten, its power-up for a new round
//
// Nothing here decides anything: it watches the round, the arm and the searchlight and plays
// what it sees change. So every player hears the same thing, each from their own scene.
// ============================================================================================

let seenRound: string | undefined
let seenArm: string | undefined
let lastBeep = 0

function soundscapeSystem() {
  loopSound('lab_loop', true)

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
      if (round.time < 4) playSound('intro') // the opening music, as the doors begin to open (not for someone arriving later)
    }
    else if (round.phase === 'escape') playSound('win') // the arm is destroyed (the extraction door plays its own sound)
    else if (round.phase === 'won' && round.escaped) playSound('win')
    else if (round.phase === 'won') playSound('beep', { pitch: 0.45, volume: 1 }) // left behind: the low buzzer
    else if (round.phase === 'lost') {
      playSound('beep', { pitch: 0.45, volume: 1 }) // a low buzzer
      playSound('power_down', { volume: 0.5 })
    }
    else if (seenRound !== undefined) {
      // a new round: the arm powers back up and the door shuts
      playSound('power_up')
      playSound('door', { volume: 0.6 })
    }
    seenRound = round.phase
  }

  // ---- the arm
  const arm = bossPhase()
  if (arm !== seenArm) {
    if (arm === 'reach') playSound('servo')
    else if (arm === 'grab') playSound('clamp')
    else if (arm === 'down' && seenArm !== undefined) playSound('power_down')
    seenArm = arm
  }
  loopSound('alarm_loop', (isPursuing() || isSpinning()) && arm !== 'down')
}

export function setupSoundscape() {
  setupSound()
  engine.addSystem(soundscapeSystem)
}
