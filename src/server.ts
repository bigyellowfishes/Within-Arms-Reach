import { engine } from '@dcl/sdk/ecs'
import { room } from './messages'
import { markServer, reportPlayer, forgetAbsent, playerCount } from './sync'
import { buildModules, wallStep, wallWire, takeWallDirty, allModules } from './modules'
import { spawnBoss, bossStep, bossWire, takeBossDirty, bossHealth, takeHealthDirty, damageBoss, bossPhase, spotHit, spotsWire, takeSpotsDirty, evolveWire, takeEvolveDirty } from './boss'
import { roundStep, roundWire, takeRoundDirty, roundHud, outWire, takeOutDirty } from './round'
import { SERVER, WEAPONS } from './config'
import { loadBoard, noteName, noteDamage, boardWire, takeBoardDirty } from './leaderboard'
import { Storage } from '@dcl/sdk/server'
import { cleanAudio } from './sound'

const AUDIO_KEY = 'audio'

/** Send a player the audio settings they kept last time, if they kept any. */
async function sendSavedAudio(from: string) {
  try {
    const clean = cleanAudio(await Storage.player.get(from.toLowerCase(), AUDIO_KEY))
    if (clean) void room.send('audio', { json: JSON.stringify(clean) }, { to: [from] })
  } catch (e) {
    console.log('[SERVER] could not read audio settings', e)
  }
}

// ============================================================================================
// The game's server. Runs only on the Decentraland Multiplayer Server (see main() in index.ts),
// never in a player's scene. Built the same way as Pixel Golf's: everything it knows lives in
// memory here and goes out to the scenes as messages (src/messages.ts); nothing is a synced
// component.
//
// It owns the round, the arm's health, every decision the arm makes and every move of the wall.
// It has no screen and sees nobody: players' scenes tell it where they are a few times a second
// and what damage their shots have done. It runs the same arm and the same wall as every scene
// does (boss.ts, modules.ts), without the models.
//
// To watch its log once the World is published (live, from the moment it connects):
//   npm run server-logs
// ============================================================================================

const MAX_STEP = 0.25 // seconds: the longest step the rules ever take at once, however late a tick is
const STATUS_MS = 30000
const GUN_KINDS = Object.keys(WEAPONS).length

/** Who carries which gun: address -> the gun's number. */
const guns: Record<string, number> = {}
let gunsDirty = false

/** What each player may still send this second (so no one scene can flood the rest). */
type Allowance = { damage: number; shots: number }
const allowance = new Map<string, Allowance>()
function allowed(address: string): Allowance {
  let a = allowance.get(address)
  if (!a) allowance.set(address, (a = { damage: SERVER.maxDamagePerSecond, shots: SERVER.maxShotsPerSecond }))
  return a
}

const ok = (n: number) => typeof n === 'number' && isFinite(n)

function sendRound(to?: string[]) {
  void room.send('round', roundWire(Date.now()), to ? { to } : undefined)
}
function sendHealth(to?: string[]) {
  const h = bossHealth()
  void room.send('health', { hp: h.hp, max: h.max }, to ? { to } : undefined)
}

export function runServer(): void {
  console.log('[SERVER] Within Arm\'s Reach server starting')
  markServer()

  // the same wall and the same arm as every scene builds, without the models
  buildModules()
  spawnBoss()
  console.log('[SERVER] wall built: ' + allModules().length + ' pieces')
  void loadBoard()

  room.onMessage('hello', (data, context) => {
    if (!context?.from) return
    reportPlayer(context.from)
    noteName(context.from.toLowerCase(), data.name)
    // everything a newcomer needs to draw the fight as it is right now
    const to = [context.from] // exactly as the room names them
    sendRound(to)
    sendHealth(to)
    void room.send('boss', { json: bossWire() }, { to })
    void room.send('spots', { json: spotsWire() }, { to })
    void room.send('evolve', evolveWire(), { to })
    void room.send('wall', { json: wallWire() }, { to })
    void room.send('guns', { json: JSON.stringify(guns) }, { to })
    void room.send('out', { json: outWire() }, { to })
    void room.send('board', { json: boardWire() }, { to })
    void sendSavedAudio(context.from)
  })

  // A player's audio settings, kept between visits against their address (Storage.player)
  room.onMessage('audioSave', (data, context) => {
    const address = context?.from?.toLowerCase()
    if (!address) return
    let v: unknown
    try {
      v = JSON.parse(data.json)
    } catch {
      return
    }
    const clean = cleanAudio(v)
    if (clean) Storage.player.set(address, AUDIO_KEY, clean, { skipIfUnchanged: true }).catch((e) => console.log('[SERVER] could not keep audio settings', e))
  })

  room.onMessage('pos', (data, context) => {
    const address = context?.from?.toLowerCase()
    if (!address || !ok(data.x) || !ok(data.y) || !ok(data.z)) return
    reportPlayer(address, { x: data.x, y: data.y, z: data.z })
  })

  room.onMessage('dmg', (data, context) => {
    const address = context?.from?.toLowerCase()
    if (!address || !ok(data.d) || !(data.d > 0)) return
    reportPlayer(address)
    const a = allowed(address)
    const d = Math.min(data.d, a.damage)
    a.damage -= d
    if (d > 0) damageBoss(d, address) // who did it matters: hurting the arm draws it to them
    if (d > 0 && roundHud().phase === 'fight') noteDamage(address, d) // and it scores
  })

  // damage to one weak spot: it only counts towards overloading it (the damage itself came in 'dmg')
  room.onMessage('spotHit', (data, context) => {
    const address = context?.from?.toLowerCase()
    if (!address || !ok(data.d) || !(data.d > 0) || !Number.isInteger(data.i)) return
    spotHit(data.i, Math.min(data.d, SERVER.maxDamagePerSecond))
  })

  room.onMessage('pad', (data, context) => {
    const address = context?.from?.toLowerCase()
    if (!address || ![data.x, data.y, data.z].every(ok)) return
    const a = allowed(address)
    if (a.shots < 1) return // the same allowance as shots: nobody floods the room
    a.shots -= 1
    void room.send('padBy', { who: address, x: data.x, y: data.y, z: data.z })
  })

  room.onMessage('shot', (data, context) => {
    const address = context?.from?.toLowerCase()
    if (!address || !(data.k >= 0 && data.k < GUN_KINDS)) return
    if (![data.ax, data.ay, data.az, data.bx, data.by, data.bz].every(ok)) return
    const a = allowed(address)
    if (a.shots < 1) return
    a.shots -= 1
    void room.send('shotBy', { who: address, k: data.k, ax: data.ax, ay: data.ay, az: data.az, bx: data.bx, by: data.by, bz: data.bz })
  })

  room.onMessage('gun', (data, context) => {
    const address = context?.from?.toLowerCase()
    if (!address) return
    reportPlayer(address)
    const k = data.k >= 0 && data.k < GUN_KINDS ? Math.floor(data.k) : -1
    if ((guns[address] ?? -1) === k) return
    if (k < 0) delete guns[address]
    else guns[address] = k
    gunsDirty = true
  })

  let last = Date.now()
  let roundAt = 0
  let healthAt = 0
  let repeatAt = 0
  let statusAt = 0
  let refillAt = last
  let healthWaiting = false // the health has changed and not yet gone out
  let errors = 0
  engine.addSystem(() => {
    const t = Date.now()
    const dt = Math.min(MAX_STEP, Math.max(0, (t - last) / 1000))
    last = t
    try {
      // ---- the rules, one step on
      roundStep(dt)
      wallStep(dt)
      bossStep(dt)

      // ---- players: top up what each may send, and forget those long gone
      if (t - refillAt >= 1000) {
        refillAt = t
        for (const a of allowance.values()) {
          a.damage = SERVER.maxDamagePerSecond
          a.shots = SERVER.maxShotsPerSecond
        }
        for (const address of forgetAbsent()) {
          allowance.delete(address)
          if (address in guns) {
            delete guns[address]
            gunsDirty = true
          }
        }
      }

      if (t - statusAt >= STATUS_MS) {
        statusAt = t
        const r = roundHud()
        const h = bossHealth()
        console.log('[SERVER] status: room=' + (room.isReady() ? 'up' : 'down') + ' players=' + playerCount() + ' round=' + r.phase + ' arm=' + bossPhase() + ' health=' + Math.round(h.hp) + '/' + Math.round(h.max))
      }

      // ---- tell everyone what has changed. Not while the room is down: the SDK would keep every
      // message to send later, and nothing here is worth hearing late. What has changed stays
      // marked as changed, and goes out when the room is back.
      if (!room.isReady()) return
      if (takeRoundDirty() || t - roundAt >= SERVER.pulse * 1000) {
        roundAt = t
        sendRound()
      }
      if (takeHealthDirty()) healthWaiting = true
      if ((healthWaiting && t - healthAt >= SERVER.healthEvery * 1000) || t - healthAt >= SERVER.pulse * 1000) {
        healthAt = t
        healthWaiting = false
        sendHealth()
      }
      const repeat = t - repeatAt >= SERVER.repeat * 1000
      if (repeat) repeatAt = t
      if (takeBossDirty() || repeat) void room.send('boss', { json: bossWire() })
      if (takeSpotsDirty() || repeat) void room.send('spots', { json: spotsWire() })
      if (takeEvolveDirty() || repeat) void room.send('evolve', evolveWire())
      if (takeWallDirty() || repeat) void room.send('wall', { json: wallWire() })
      if (takeOutDirty() || repeat) void room.send('out', { json: outWire() })
      if (takeBoardDirty()) void room.send('board', { json: boardWire() })
      if (gunsDirty || repeat) {
        gunsDirty = false
        void room.send('guns', { json: JSON.stringify(guns) })
      }
    } catch (e) {
      errors++
      if (errors <= 5) console.error('[SERVER] tick failed: ' + String(e) + (e instanceof Error && e.stack ? '\n' + e.stack : ''))
    }
  })

  console.log('[SERVER] ready, waiting for players')
}

