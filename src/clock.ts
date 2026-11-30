import { isLeader } from './sync'

// ============================================================================================
// One clock for everyone: the server's. The search path and the lifts are worked out from the
// time, so two players whose computer clocks differ would see the beam and the lift cars in
// different places. The server's round message carries its clock once a second (link.ts hands it
// to noteServerTime); every scene measures how far its own clock is from that and corrects for
// it. sharedNow() is then the same on every machine, to within the network delay.
//
// The same message is how a scene knows the server is awake at all (serverAlive).
// ============================================================================================

const SAMPLES = 8 // how many recent measurements to keep
const ALIVE_MS = 3500 // the server counts as awake this long after its last round message
let offsetMs = 0 // add this to Date.now() to get shared time
const samples: number[] = []
let heardAt = 0

/** Milliseconds on the shared clock. */
export function sharedNowMs(): number {
  return Date.now() + offsetMs
}

/** Seconds on the shared clock. Use this instead of Date.now() for anything every player must see alike. */
export function sharedNow(): number {
  return sharedNowMs() / 1000
}

/** A scene has heard the server's clock. */
export function noteServerTime(serverMs: number) {
  heardAt = Date.now()
  // A message is always a little late, never early, so each measurement reads low by the
  // network delay. The largest of the recent ones is the closest to the truth.
  samples.push(serverMs - heardAt)
  if (samples.length > SAMPLES) samples.shift()
  offsetMs = Math.max(...samples)
}

/** Is the server awake and talking to this scene? (Always, on the server itself.) */
export function serverAlive(): boolean {
  return isLeader() || (heardAt > 0 && Date.now() - heardAt < ALIVE_MS)
}
