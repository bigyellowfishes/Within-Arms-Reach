import { engine, InputModifier, Transform } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { movePlayerTo } from '~system/RestrictedActions'
import { isHeadless, isLeader, myId, playerCount, scenePlayers } from './sync'
import { sharedNow } from './clock'
import { bossHealth, startBossFight, reinforceBoss, reviveBoss, setBossFighting, bossEvolution } from './boss'
import { openStartDoor, closeStartDoor } from './startRoom'
import { inExtraction, openExtractionDoor, closeExtractionDoor, launchDropship } from './extraction'
import { resetCheckpoint } from './respawn'
import { setSealLevel, rebuildWall, dropEverything } from './modules'
import { dropWeapon } from './weapons'
import { BOSS, EXTRACTION, ROUND, UNLOCK } from './config'
import { boardNewRound, boardRoundOver } from './leaderboard'

// ============================================================================================
// Rounds. A round is one fight, and it can be won:
//
//   countdown   Everyone is in the starting lab with the blast door shut. The arm searches but
//               goes for nobody. After ROUND.countdown seconds the door opens.
//   fight       The door is open, the arm hunts, the clock runs. The arm's health is set for the
//               number of players there when the door opened, and it gains a player's worth
//               more for each one who joins after that (nobody leaving takes any away).
//   escape      The arm's health reached zero and it blew apart (wreck.ts). The extraction door
//               at the top of the wall opens (extraction.ts), and the clock keeps running: every
//               player who gets aboard the dropship before it runs out has escaped. The
//               phase ends when everyone here is out, or when the clock reaches zero.
//   won         At least one player escaped. Each player sees whether they made it (EXTRACTED or
//               LEFT BEHIND) and how many got out. After ROUND.celebrate seconds a new round
//               begins: the arm powers back up, and every player is sent back to the lab,
//               unarmed, behind a shut door.
//   lost        Nobody escaped: the clock ran out with the arm still standing, or with nobody in
//               the dropship. Everyone sees SUBJECT CONTAINED. After ROUND.lostShow
//               seconds a new round begins, as after a win.
//
// The clock (ROUND.fightTime, counted down on the HUD) runs from the door opening to the end of
// the escape. The arm throwing you into the portal costs you height and time; the only way to
// lose is to run out of time. Who has escaped is decided by the server from where each scene says
// its player is, and goes out in the 'out' message. The server moves the round on (roundStep) and sends it to everyone; every
// scene reads the same state and does its own part (its door, its own player, its own HUD).
// If everybody leaves, the server puts the round back to the start for whoever comes next.
// ============================================================================================

export type RoundPhase = 'countdown' | 'fight' | 'won' | 'lost' | 'escape'
// Order matters: the phase travels as its index here. New phases only ever go on the end.
const PHASES: RoundPhase[] = ['countdown', 'fight', 'won', 'lost', 'escape']

const state = {
  phase: 'countdown' as RoundPhase,
  /**
   * Shared-clock seconds (clock.ts) at which this phase began. 0: the countdown has not begun.
   * The escape keeps the fight's: the clock runs on from the door opening.
   */
  at: 0,
  /** escape: seconds the arm took to destroy. won and lost: seconds the whole round took. */
  took: 0,
  /** Goes up with every new round. */
  round: 0,
  /** How many players the arm's health has been sized for in this fight. */
  players: 0
}
let dirty = true
let emptyFor = 0
let seenPhase: RoundPhase | undefined
let seenRound = 0
let heard = false // has this scene heard the round from the server yet?
let cutBy = 0 // server: seconds the clock was cut by when the first player escaped (so the round's time stays true)

// Who has escaped this round (addresses), and how many players there were to escape.
const out = new Set<string>()
let outOf = 0
let outDirty = true

/** Server: who has escaped, as it goes out in the 'out' message (see messages.ts). */
export function outWire(): string {
  return JSON.stringify({ ids: [...out], of: outOf })
}

/** Server: has the list of who escaped changed since this was last asked? */
export function takeOutDirty(): boolean {
  const was = outDirty
  outDirty = false
  return was
}

/** Who has escaped this round (addresses, lower case). */
export function escapedIds(): string[] {
  return [...out]
}

/** Scene: the server's 'out' message has arrived. */
export function applyOut(json: string) {
  try {
    const d = JSON.parse(json) as { ids: string[]; of: number }
    if (!Array.isArray(d.ids)) return
    out.clear()
    for (const id of d.ids) out.add(String(id).toLowerCase())
    outOf = Number(d.of) || 0
  } catch {
    // a message this scene cannot read: keep what it had
  }
}

// ------------------------------------------------------------------ the wire
/** Server: the round as it goes out in the round message (see messages.ts). */
export function roundWire(nowMs: number) {
  return { phase: PHASES.indexOf(state.phase), at: Math.round(state.at * 1000), took: state.took, round: state.round, players: state.players, now: nowMs }
}

/** Server: has the round changed since this was last asked? */
export function takeRoundDirty(): boolean {
  const was = dirty
  dirty = false
  return was
}

/** Scene: the server's round message has arrived. */
export function applyRound(d: { phase: number; at: number; took: number; round: number; players: number }) {
  state.phase = PHASES[d.phase] ?? 'countdown'
  state.at = Number(d.at) / 1000
  state.took = d.took
  state.round = d.round
  state.players = d.players
  heard = true
}

/** For the HUD and for anything that needs to know whether a fight is on. */
export function roundHud() {
  const s = state
  const since = s.at > 0 ? Math.max(0, sharedNow() - s.at) : 0
  return {
    phase: s.phase,
    /** countdown: seconds until the door opens (undefined until the countdown has begun) */
    opensIn: s.phase === 'countdown' && s.at > 0 ? Math.max(0, ROUND.countdown - since) : undefined,
    /** fight: seconds so far. escape: the seconds the arm took. won, lost: the seconds the round took. */
    time: s.phase === 'fight' ? since : s.took,
    /** fight and escape: seconds left on the clock. */
    left: s.phase === 'fight' || s.phase === 'escape' ? Math.max(0, ROUND.fightTime - since) : 0,
    /** escape, won: has this player escaped? */
    escaped: out.has(myId() ?? ''),
    /** escape, won: how many have escaped, out of how many players */
    escapedCount: out.size,
    escapedOf: Math.max(outOf, out.size),
    /** won or lost: seconds until the next round */
    nextIn: s.phase === 'won' ? Math.max(0, ROUND.celebrate - since) : s.phase === 'lost' ? Math.max(0, ROUND.lostShow - since) : 0,
    /** fight: how many players the arm's health is sized for */
    players: s.players
  }
}

/** Put this player back in the starting lab, as they arrived: lowest checkpoint, no gun. */
function sendHome() {
  unfreeze() // held aboard the dropship: let go first, or the move can be ignored
  resetCheckpoint()
  dropWeapon()
  moveHome()
  homeCheckIn = 1 // and make sure it worked
  homeTries = 0
}

function moveHome() {
  const [x0, x1] = ROUND.labX
  const [z0, z1] = ROUND.labZ
  const at = Vector3.create(x0 + Math.random() * (x1 - x0), ROUND.labY, z0 + Math.random() * (z1 - z0)) // spread out, not all on one spot
  movePlayerTo({ newRelativePosition: at, cameraTarget: Vector3.create(ROUND.lookAt[0], ROUND.lookAt[1], ROUND.lookAt[2]) }).catch((e) => console.log('Return to the lab failed', e))
}

// Everyone starts in the lab. A player who arrives anywhere else (a phone that did not use the
// spawn point, or arrived before the lab's floor) is moved there; so is anyone found below it.
let arrived = false
function arrivalSystem() {
  const me = Transform.getOrNull(engine.PlayerEntity)
  if (!me || (me.position.x === 0 && me.position.y === 0 && me.position.z === 0)) return
  const p = me.position
  const [x0, x1] = ROUND.labX
  const [z0, z1] = ROUND.labZ
  const overLab = p.x > x0 - 10 && p.x < x1 + 5 && p.z > z0 - 9 && p.z < z1 + 9
  if (!arrived) {
    arrived = true
    if (overLab && Math.abs(p.y - ROUND.labY) < 3) return // where they should be
    console.log(`Arrived at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}: moving to the lab`)
  } else if (!(overLab && p.y < ROUND.labY - 4)) return // fell out of the lab
  moveHome()
  homeCheckIn = 1
  homeTries = 0
}

// A move can be dropped (the player was being held, riding something, or the engine was busy):
// a second after sending them home, check they are in the lab, and send them again if not.
let homeCheckIn = 0
let homeTries = 0
function homeCheckSystem(dt: number) {
  if (homeCheckIn <= 0) return
  homeCheckIn -= dt
  if (homeCheckIn > 0) return
  const me = Transform.getOrNull(engine.PlayerEntity)
  if (!me) return
  const [x0, x1] = ROUND.labX
  const [z0, z1] = ROUND.labZ
  const p = me.position
  const home = p.x >= x0 - 1 && p.x <= x1 + 1 && p.z >= z0 - 1 && p.z <= z1 + 1 && Math.abs(p.y - ROUND.labY) < 4
  if (home || homeTries >= 4) return
  homeTries++
  console.log(`Not back in the lab yet (try ${homeTries}): sending home again`)
  unfreeze()
  moveHome()
  homeCheckIn = 1
}

function newRound(now: number, counting: boolean) {
  reviveBoss()
  rebuildWall() // the whole wall back, as it was built
  out.clear()
  outOf = 0
  outDirty = true
  state.phase = 'countdown'
  state.at = counting ? now : 0
  state.round += 1
  state.players = 0
  dirty = true
}

/** Server: move the round on. */
function decide(dt: number) {
  const now = sharedNow()
  const here = Math.min(BOSS.healthPlayersMax, playerCount())

  // nobody here for a while: back to the start, so whoever comes next gets a whole round
  emptyFor = here > 0 ? 0 : emptyFor + dt
  if (emptyFor >= ROUND.emptyReset && (state.phase !== 'countdown' || state.at > 0)) {
    newRound(now, false)
    return
  }

  const s = state
  if (s.phase === 'countdown') {
    if (s.at <= 0) {
      if (here > 0) {
        s.at = now // somebody is here: start counting
        dirty = true
      }
    } else if (now - s.at >= ROUND.countdown) {
      const players = Math.max(1, here)
      startBossFight(players)
      boardNewRound()
      s.phase = 'fight'
      s.at = now
      s.players = players
      dirty = true
    }
  } else if (s.phase === 'fight') {
    if (bossHealth().hp <= 0) {
      // the arm is destroyed: the extraction door opens and the clock runs on (s.at stays)
      s.took = Math.max(0, now - s.at)
      s.phase = 'escape'
      cutBy = 0
      out.clear()
      outOf = Math.max(1, playerCount())
      outDirty = true
      dirty = true
    } else if (now - s.at >= ROUND.fightTime) {
      // out of time with the arm still standing: the players lose this one
      s.took = ROUND.fightTime
      dropEverything() // lost: the whole wall goes into the portal
      boardRoundOver(scenePlayers().map((p) => p.id), [], 0) // out of time: scores for the damage done, no extractions
      s.phase = 'lost'
      s.at = now
      dirty = true
    } else if (here > s.players) {
      // somebody has joined a fight under way: the arm gets a player's worth more health.
      // It is counted against the most there have been, so one player leaving and coming
      // back, or leaving as another arrives, adds nothing.
      reinforceBoss(here - s.players)
      s.players = here
      dirty = true
    }
  } else if (s.phase === 'escape') {
    // who has made it aboard the dropship?
    const players = scenePlayers()
    for (const p of players) {
      if (!out.has(p.id) && inExtraction(p.pos)) {
        out.add(p.id)
        outDirty = true
        console.log('[SERVER] escaped: ' + p.id + ' (' + out.size + ' out)')
        // the first one out: the clock drops to ROUND.firstOutLeft for everyone else. (The
        // clock counts from s.at, so it is moved back; cutBy remembers by how much.)
        const left = ROUND.fightTime - (now - s.at)
        if (out.size === 1 && ROUND.firstOutLeft > 0 && left > ROUND.firstOutLeft) {
          const cut = left - ROUND.firstOutLeft
          s.at -= cut
          cutBy += cut
          dirty = true
          console.log('[SERVER] first out: the clock drops to ' + ROUND.firstOutLeft + ' s')
        }
      }
    }
    const present = playerCount()
    if (present !== outOf && present > 0) {
      outOf = present
      outDirty = true
    }
    const everyone = players.length > 0 && players.every((p) => out.has(p.id))
    if (everyone || now - s.at >= ROUND.fightTime) {
      s.took = Math.max(0, now - s.at - cutBy) // the time it really took, not counting the cut
      s.phase = out.size > 0 ? 'won' : 'lost'
      if (s.phase === 'lost') dropEverything()
      boardRoundOver(players.map((p) => p.id), [...out], ROUND.fightTime - (now - s.at))
      s.at = now
      outOf = Math.max(outOf, out.size)
      outDirty = true
      dirty = true
    }
  } else if (now - s.at >= (s.phase === 'lost' ? ROUND.lostShow : ROUND.celebrate)) newRound(now, true)
}

/** Every copy: the round, one step on. The server decides; a scene does its own part. */
export function roundStep(dt: number) {
  if (isLeader()) decide(dt)
  const s = state
  setBossFighting(s.phase === 'fight', roundHud().left / ROUND.fightTime)
  if (isHeadless()) return // the server has no door and no player
  if (!heard && !isLeader()) return // nothing from the server yet: the door stays as it was built, shut
  // every frame, not just when the phase changes: the wall opens upward as the arm is worn down
  // (its stages come in the middle of a fight), and the top with the extraction door
  const stage = bossEvolution().stage
  setSealLevel(s.phase === 'escape' || s.phase === 'won' ? undefined : UNLOCK.levels[Math.min(stage, UNLOCK.levels.length - 1)])
  if (s.phase === seenPhase && s.round === seenRound) return
  const before = seenPhase
  seenPhase = s.phase
  seenRound = s.round
  if (s.phase === 'countdown') {
    // a new round starts with both doors already shut (not sliding shut around the players as
    // they are sent back into the lab)
    closeStartDoor(true)
    closeExtractionDoor(true)
    if (before !== undefined) sendHome() // a new round after one this player was here for (not: just arrived)
  } else openStartDoor() // fight, escape, won or lost: the way out of the lab stays open
  if (s.phase === 'escape' || s.phase === 'won') openExtractionDoor()
  else closeExtractionDoor()
  if (s.phase === 'won') launchDropship() // away with whoever made it aboard
}

// Aboard the dropship, a player stays aboard: once they are in the cabin and have stopped
// moving, they cannot walk, run or jump until the round is over (they can still look around).
// Stopping first lets them walk in and pick their spot. It takes hold without waiting for the
// server; and it lets go when the round moves on and they are sent home.
let frozen = false
let lastXZ: [number, number] | undefined
let stillFor = 0
function unfreeze() {
  stillFor = 0
  if (!frozen) return
  frozen = false
  InputModifier.deleteFrom(engine.PlayerEntity)
}
function boardedSystem(dt: number) {
  const me = Transform.getOrNull(engine.PlayerEntity)
  const phase = state.phase
  const live = EXTRACTION.freezeAboard && (phase === 'escape' || phase === 'won')
  if (me && dt > 0) {
    const step = lastXZ === undefined ? 0 : Math.hypot(me.position.x - lastXZ[0], me.position.z - lastXZ[1])
    lastXZ = [me.position.x, me.position.z]
    const inCabin = phase === 'escape' && inExtraction(me.position)
    stillFor = inCabin && step / dt < EXTRACTION.stillSpeed ? stillFor + dt : 0
  }
  // once held it stays held (the ship lifting off takes the cabin away from where it was)
  const aboard = live && (frozen || stillFor >= EXTRACTION.stillTime)
  if (aboard === frozen) return
  frozen = aboard
  if (aboard) InputModifier.createOrReplace(engine.PlayerEntity, { mode: InputModifier.Mode.Standard({ disableAll: true }) })
  else InputModifier.deleteFrom(engine.PlayerEntity)
}

/** Scenes run the round every frame. (The server steps it itself: see server.ts.) */
export function setupRound() {
  if (isHeadless()) return
  engine.addSystem(roundStep)
  engine.addSystem(boardedSystem)
  engine.addSystem(homeCheckSystem)
  engine.addSystem(arrivalSystem)
}
