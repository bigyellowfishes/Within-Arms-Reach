import { engine, Transform } from '@dcl/sdk/ecs'
import { getPlayer } from '@dcl/sdk/players'
import { room } from './messages'
import { noteServerTime, serverAlive } from './clock'
import { applyRound, applyOut } from './round'
import { applyBoard } from './leaderboard'
import { applyBossWire, applyHealth, applySpots, applyEvolve } from './boss'
import { applyWallWire } from './modules'
import { SERVER } from './config'
import { applySavedAudio, takeAudioToSave } from './sound'

// ============================================================================================
// A player's scene, talking to the Multiplayer Server (src/server.ts).
//
// It listens for the round, the arm's health, what the arm is doing and the wall, and hands each
// to the part of the scene that draws it. (The guns listen for themselves: see weapons.ts.)
// It says hello, again and again until the server answers: the server sleeps while the World is
// empty and takes about 15 seconds to wake. And it tells the server where this player is a few
// times a second, which is all the server knows about anybody.
// ============================================================================================

const myName = () => getPlayer()?.name ?? ''

export function setupLink() {
  room.onMessage('round', (d) => {
    noteServerTime(Number(d.now))
    applyRound({ phase: d.phase, at: Number(d.at), took: d.took, round: d.round, players: d.players })
  })
  room.onMessage('health', (d) => applyHealth(d.hp, d.max))
  room.onMessage('boss', (d) => applyBossWire(d.json))
  room.onMessage('spots', (d) => applySpots(d.json))
  room.onMessage('evolve', (d) => applyEvolve(d.stage, d.armour))
  room.onMessage('wall', (d) => applyWallWire(d.json))
  room.onMessage('out', (d) => applyOut(d.json))
  room.onMessage('board', (d) => applyBoard(d.json))
  room.onMessage('audio', (d) => applySavedAudio(d.json)) // this player's audio settings from last time

  // Messages sent before the room connects are queued, so hello can go straight away.
  const greet = () => void room.send('hello', { version: 1, name: myName() })
  greet()
  let helloIn = SERVER.helloEvery
  let posIn = 0
  engine.addSystem((dt) => {
    // audio settings just changed: ask the server to keep them
    const keep = takeAudioToSave()
    if (keep) void room.send('audioSave', { json: JSON.stringify(keep) })
    helloIn -= dt
    if (helloIn <= 0) {
      helloIn = SERVER.helloEvery
      if (!serverAlive()) greet() // still nothing: it may only just have woken up
    }
    posIn -= dt
    if (posIn <= 0) {
      posIn = SERVER.posEvery
      const t = Transform.getOrNull(engine.PlayerEntity)
      // (not before the room is up: where this player was a while ago is no use to anyone)
      if (t && room.isReady()) void room.send('pos', { x: t.position.x, y: t.position.y, z: t.position.z })
    }
  })
}
