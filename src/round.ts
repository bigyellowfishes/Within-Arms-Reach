import { engine } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { movePlayerTo } from '~system/RestrictedActions'
import { isHeadless, isLeader, myId, playerCount, scenePlayers } from './sync'
import { sharedNow } from './clock'
import { bossHealth, startBossFight, reinforceBoss, reviveBoss, setBossFighting } from './boss'
import { openStartDoor, closeStartDoor } from './startRoom'
import { inExtraction, openExtractionDoor, closeExtractionDoor, launchDropship } from './extraction'
import { resetCheckpoint } from './respawn'
import { dropWeapon } from './weapons'
import { BOSS, ROUND } from './config'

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
  resetCheckpoint()
  dropWeapon()
  const [x0, x1] = ROUND.labX
  const [z0, z1] = ROUND.labZ
  const at = Vector3.create(x0 + Math.random() * (x1 - x0), ROUND.labY, z0 + Math.random() * (z1 - z0)) // spread out, not all on one spot
  movePlayerTo({ newRelativePosition: at, cameraTarget: Vector3.create(ROUND.lookAt[0], ROUND.lookAt[1], ROUND.lookAt[2]) }).catch((e) => console.log('Return to the lab failed', e))
}

function newRound(now: number, counting: boolean) {
  reviveBoss()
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
      out.clear()
      outOf = Math.max(1, playerCount())
      outDirty = true
      dirty = true
    } else if (now - s.at >= ROUND.fightTime) {
      // out of time with the arm still standing: the players lose this one
      s.took = ROUND.fightTime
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
      }
    }
    const present = playerCount()
    if (present !== outOf && present > 0) {
      outOf = present
      outDirty = true
    }
    const everyone = players.length > 0 && players.every((p) => out.has(p.id))
    if (everyone || now - s.at >= ROUND.fightTime) {
      s.took = Math.max(0, now - s.at)
      s.phase = out.size > 0 ? 'won' : 'lost'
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
  setBossFighting(s.phase === 'fight')
  if (isHeadless()) return // the server has no door and no player
  if (!heard && !isLeader()) return // nothing from the server yet: the door stays as it was built, shut
  if (s.phase === seenPhase && s.round === seenRound) return
  const before = seenPhase
  seenPhase = s.phase
  seenRound = s.round
  if (s.phase === 'countdown') {
    closeStartDoor()
    closeExtractionDoor()
    if (before !== undefined) sendHome() // a new round after one this player was here for (not: just arrived)
  } else openStartDoor() // fight, escape, won or lost: the way out of the lab stays open
  if (s.phase === 'escape' || s.phase === 'won') openExtractionDoor()
  else closeExtractionDoor()
  if (s.phase === 'won') launchDropship() // away with whoever made it aboard
}

/** Scenes run the round every frame. (The server steps it itself: see server.ts.) */
export function setupRound() {
  if (!isHeadless()) engine.addSystem(roundStep)
}
