import { Storage } from '@dcl/sdk/server'
import { SCORE } from './config'

// ============================================================================================
// The leaderboard: most extractions and the highest score in one round, for everyone who has ever
// played. The server keeps it (in memory, and in the World's server-side storage so it outlasts a
// restart or a redeploy) and sends the top of each list to the scenes in the 'board' message.
//
// A round's score: SCORE.perDamage for each point of damage done to the arm, and if you made it
// aboard the dropship, SCORE.extraction more plus SCORE.perSecondLeft for each second that was
// still on the clock when the round ended.
// ============================================================================================

const KEY = 'leaderboard'
const TOP = 10

/** One player's record: their name as last seen, how many times they got out, their best round. */
type Rec = { n: string; x: number; b: number }

// ---------------------------------------------------------------- server
let board: Record<string, Rec> = {}
const names = new Map<string, string>()
const damage = new Map<string, number>() // this round's damage, by address
let dirty = true

/** Server: read the board back from storage (once, as the server starts). */
export async function loadBoard() {
  try {
    const kept = await Storage.get<Record<string, Rec>>(KEY)
    if (kept && typeof kept === 'object') {
      // anything recorded since the server started (unlikely, in the second it takes) is kept too
      for (const [id, r] of Object.entries(board)) {
        const k = kept[id]
        kept[id] = k ? { n: r.n || k.n, x: k.x + r.x, b: Math.max(k.b, r.b) } : r
      }
      board = kept
    }
    console.log('[SERVER] leaderboard: ' + Object.keys(board).length + ' players on record')
  } catch (e) {
    console.error('[SERVER] leaderboard could not be read: ' + String(e))
  }
  dirty = true
}

/** Server: a player's display name (from their hello). */
export function noteName(address: string, name: string) {
  const n = String(name || '').trim().slice(0, 24)
  if (!address || !n) return
  names.set(address, n)
  const r = board[address]
  if (r && r.n !== n) {
    r.n = n
    dirty = true
  }
}

/** Server: damage that has landed on the arm this round. */
export function noteDamage(address: string, d: number) {
  if (!address || !(d > 0)) return
  damage.set(address, (damage.get(address) ?? 0) + d)
}

/** Server: a new fight is starting; this round's damage starts again from nothing. */
export function boardNewRound() {
  damage.clear()
}

/**
 * Server: the round is over. `present`: everyone who was there; `out`: who got aboard;
 * `secondsLeft`: what was left on the clock.
 */
export function boardRoundOver(present: string[], out: string[], secondsLeft: number) {
  const escaped = new Set(out)
  const who = new Set([...present, ...out, ...damage.keys()])
  for (const id of who) {
    const got = escaped.has(id)
    const score = Math.round((damage.get(id) ?? 0) * SCORE.perDamage + (got ? SCORE.extraction + Math.max(0, secondsLeft) * SCORE.perSecondLeft : 0))
    if (score <= 0 && !got) continue
    const r = board[id] ?? (board[id] = { n: names.get(id) ?? '', x: 0, b: 0 })
    if (got) r.x += 1
    r.b = Math.max(r.b, score)
    if (!r.n) r.n = names.get(id) ?? ''
  }
  damage.clear()
  dirty = true
  Storage.set(KEY, board)
    .then((ok) => {
      if (!ok) console.error('[SERVER] leaderboard was not saved')
    })
    .catch((e) => console.error('[SERVER] leaderboard could not be saved: ' + String(e)))
}

/** Server: has the board changed since this was last asked? */
export function takeBoardDirty(): boolean {
  const was = dirty
  dirty = false
  return was
}

/** Server: the top of both lists, as it goes out to the scenes. */
export function boardWire(): string {
  const all = Object.entries(board)
  const label = (id: string, r: Rec) => r.n || names.get(id) || `${id.slice(0, 6)}…${id.slice(-4)}`
  const most = all.filter(([, r]) => r.x > 0).sort((a, b) => b[1].x - a[1].x || b[1].b - a[1].b).slice(0, TOP)
  const best = all.filter(([, r]) => r.b > 0).sort((a, b) => b[1].b - a[1].b).slice(0, TOP)
  return JSON.stringify({
    x: most.map(([id, r]) => [id, label(id, r), r.x]),
    b: best.map(([id, r]) => [id, label(id, r), r.b])
  })
}

// ---------------------------------------------------------------- scene
export type BoardRow = { id: string; name: string; value: number }
let seen: { x: BoardRow[]; b: BoardRow[] } = { x: [], b: [] }

/** Scene: the server's leaderboard has arrived. */
export function applyBoard(json: string) {
  try {
    const d = JSON.parse(json) as { x: [string, string, number][]; b: [string, string, number][] }
    const rows = (list: [string, string, number][]) => (Array.isArray(list) ? list : []).map(([id, name, value]) => ({ id: String(id), name: String(name), value: Number(value) || 0 }))
    seen = { x: rows(d.x), b: rows(d.b) }
  } catch {
    // a message this scene cannot read: keep what it had
  }
}

/** Scene: the leaderboard as last heard: most extractions, and the highest scores. */
export function leaderboard() {
  return seen
}
