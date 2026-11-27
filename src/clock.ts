import { engine, Entity, Schemas } from '@dcl/sdk/ecs'
import { syncEntity } from '@dcl/sdk/network'
import { isLeader, SyncIds } from './sync'
import { CLOCK } from './config'

// ============================================================================================
// One clock for everyone. The search path and the lifts are worked out from the time, so two
// players whose computer clocks differ would see the beam and the lift cars in different places.
// The leader publishes its clock every few seconds; everyone else measures how far their own
// clock is from it and corrects for that. sharedNow() is then the same on every machine, to
// within the network delay.
// ============================================================================================

const ClockState = engine.defineComponent('boss-fight::Clock', {
  seq: Schemas.Int,
  /** The leader's shared time, in milliseconds, at the moment it published. */
  sharedMs: Schemas.Double
})

const SAMPLES = 10 // how many recent measurements to keep
let clockEntity: Entity
let lastSeq = -1
let offsetMs = 0 // add this to Date.now() to get shared time
let samples: number[] = []
let sincePublish = Number.MAX_VALUE

/** Seconds on the shared clock. Use this instead of Date.now() for anything every player must see alike. */
export function sharedNow(): number {
  return (Date.now() + offsetMs) / 1000
}

function clockSystem(dt: number) {
  if (isLeader()) {
    // The leader keeps whatever offset it already had, so the shared clock carries straight on
    // when leadership changes hands, and tells everyone else what time that is.
    sincePublish += dt
    if (sincePublish < CLOCK.publishEvery) return
    sincePublish = 0
    const s = ClockState.getMutable(clockEntity)
    s.seq = s.seq + 1
    s.sharedMs = Date.now() + offsetMs
    lastSeq = s.seq
    samples = []
    return
  }
  sincePublish = Number.MAX_VALUE // publish straight away if this player becomes the leader
  const s = ClockState.getOrNull(clockEntity)
  if (!s || s.seq === lastSeq || s.seq === 0) return
  lastSeq = s.seq
  // A message is always a little late, never early, so each measurement reads low by the
  // network delay. The largest of the recent ones is the closest to the truth.
  samples.push(s.sharedMs - Date.now())
  if (samples.length > SAMPLES) samples.shift()
  offsetMs = Math.max(...samples)
}

export function setupClock() {
  clockEntity = engine.addEntity()
  ClockState.create(clockEntity, { seq: 0, sharedMs: 0 })
  syncEntity(clockEntity, [ClockState.componentId], SyncIds.Clock)
  engine.addSystem(clockSystem)
}
