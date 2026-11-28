import { engine, PlayerIdentityData, Transform } from '@dcl/sdk/ecs'
import { getPlayer } from '@dcl/sdk/players'
import { isStateSyncronized } from '@dcl/sdk/network'

// ============================================================================================
// Multiplayer: Decentraland syncs scene state peer to peer (no server), so one player's scene
// "leads": it alone makes the boss's decisions and publishes them; everyone else replays them.
// The leader is the player in the scene with the lowest wallet address. When they leave, the
// next one takes over from wherever the boss was.
// ============================================================================================

/** Fixed ids for synced entities: every player's scene must use the same ones. */
export const SyncIds = { Boss: 1, Wall: 2, Clock: 3, Health: 4, Round: 5 }

let waited = 0
engine.addSystem((dt) => {
  waited += dt
})

/** Is this player's scene the one making the decisions right now? */
export function isLeader(): boolean {
  const me = getPlayer()?.userId?.toLowerCase()
  if (!me) return false
  // wait until we've caught up with everyone else's state (or ~5s alone, e.g. in preview)
  if (!isStateSyncronized() && waited < 5) return false
  for (const [, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    if (id.address && id.address.toLowerCase() < me) return false
  }
  return true
}

// ------------------------------------------------------------------ players
export type ScenePlayer = { id: string; pos: { x: number; y: number; z: number } }

/** This player's id (wallet address, lower case), once known. */
export function myId(): string | undefined {
  return getPlayer()?.userId?.toLowerCase()
}

/** Every player in the scene with their feet position (this player included, once). */
export function scenePlayers(): ScenePlayer[] {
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
