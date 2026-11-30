import { engine, PlayerIdentityData, Transform } from '@dcl/sdk/ecs'
import { getPlayer } from '@dcl/sdk/players'

// ============================================================================================
// Multiplayer: the game runs on a Decentraland Multiplayer Server, set up the same way as Pixel
// Golf. This same code runs in two places:
//
//   the server      one copy, with no screen and no player. It alone decides things: the round,
//                   the arm's health, who the arm goes for, how the wall rearranges
//                   (src/server.ts).
//   every player    draws what the server says, and tells it where they are and what they hit
//                   (src/link.ts).
//
// Everything travels as messages (src/messages.ts). Nothing is a synced component.
// ============================================================================================

let authority = false // does this copy make the decisions?
let headless = false // is this copy without a screen and a player?

/** Called once by the server, before it builds anything. */
export function markServer() {
  authority = true
  headless = true
}

/** For the tests only: one scene that both decides and draws, with no server. */
export function markSolo() {
  authority = true
  headless = false
}

/** Does this copy of the code make the decisions? True on the server, false in every player's scene. */
export function isLeader(): boolean {
  return authority
}

/** Is this copy running with no screen and no player? (The server: it builds no models, plays no sounds.) */
export function isHeadless(): boolean {
  return headless
}

// ------------------------------------------------------------------ players
export type ScenePlayer = { id: string; pos: { x: number; y: number; z: number } }

/** This player's id (wallet address, lower case), once known. Never known on the server. */
export function myId(): string | undefined {
  if (headless) return undefined
  return getPlayer()?.userId?.toLowerCase()
}

// The server cannot see anybody: it knows the players from what their scenes tell it (hello and
// pos messages). Someone counts as here for PRESENT_MS after their last message.
const PRESENT_MS = 10000
const FORGET_MS = 60000
type Reported = { pos?: ScenePlayer['pos']; seen: number }
const reported = new Map<string, Reported>()

/** Server: a message has arrived from this player (with where they are, if it said). */
export function reportPlayer(id: string, pos?: ScenePlayer['pos']) {
  const key = id.toLowerCase()
  const p = reported.get(key)
  if (p) {
    p.seen = Date.now()
    if (pos) p.pos = pos
  } else reported.set(key, { pos, seen: Date.now() })
}

/** Server: drop players not heard from for a long time. Returns the ids dropped. */
export function forgetAbsent(): string[] {
  const gone: string[] = []
  const now = Date.now()
  for (const [id, p] of reported) {
    if (now - p.seen <= FORGET_MS) continue
    reported.delete(id)
    gone.push(id)
  }
  return gone
}

/** How many players are here. On the server: heard from in the last few seconds. */
export function playerCount(): number {
  if (!headless) return scenePlayers().length
  const now = Date.now()
  let n = 0
  for (const p of reported.values()) if (now - p.seen <= PRESENT_MS) n++
  return n
}

/** Every player in the scene with their feet position (this player included, once). */
export function scenePlayers(): ScenePlayer[] {
  if (headless) {
    const now = Date.now()
    const out: ScenePlayer[] = []
    for (const [id, p] of reported) if (p.pos && now - p.seen <= PRESENT_MS) out.push({ id, pos: p.pos })
    return out
  }
  const out = new Map<string, ScenePlayer['pos']>()
  for (const [entity, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    const t = Transform.getOrNull(entity)
    if (id.address && t) out.set(id.address.toLowerCase(), t.position)
  }
  const me = myId()
  const mine = Transform.getOrNull(engine.PlayerEntity)
  if (me && mine) out.set(me, mine.position)
  return [...out].map(([id, pos]) => ({ id, pos }))
}

export function playerPosition(id: string) {
  return scenePlayers().find((p) => p.id === id)?.pos
}
