// ============================================================================================
// Every number worth tuning lives here. Nothing else in src/ should hold a timing or a size
// that a playtest might change. "Demo" in a comment is the value the first demo shipped with.
// ============================================================================================

export const CLIMB = {
  /** Highest deck level. Levels are 6.13m apart; level 3 is the spawn ring at 22.4m. Demo: 17 (108m). */
  topLevel: 9,
  /**
   * Levels that are a fixed ring catwalk all the way round. The arm never moves them, so they are
   * safe ground and every route crosses them. Level 3 is the spawn ring. Demo: [3] only.
   */
  ringLevels: [3, 5, 7, 9],
  /** Rings a caught player can be returned to: the highest one they have stood on. Demo: [3]. */
  checkpointLevels: [3, 5, 7],
  /** Build the starting layout of climbing routes. Demo shipped with this off. */
  buildStartingLayout: true,
  /** The layout is built from this seed, so it is the same for every player. */
  layoutSeed: 11,
  /** Complete routes from the spawn ring to the top built at start. */
  routes: 6,
  /** Extra decks scattered round the wall after the routes. Demo: 110 over 14 levels. */
  extraDecks: 40,
  /** The arm never takes a piece if that would leave fewer separate routes than this. */
  minRoutes: 2
}

export const GRAB = {
  /** Seconds a player must stay in the beam before the arm reacts. */
  spotTime: 0.5,
  /** Counts as in the beam within this multiple of the beam angle. */
  spotCone: 1.15,
  /** Seconds the light stays red after the player leaves the beam. */
  alarmHold: 2,
  /** After a grab, how soon the arm can go for another spotted player. */
  spotReact: 1.5,
  /** Seconds the open hand follows the player before it commits. The lock. */
  reachTime: 3,
  /** Seconds from commit to the hand being closed. Also the release time. */
  grabTime: 0.7,
  /** A player further than this from the commit point when the hand closes gets away (metres). */
  catchRadius: 4,
  /** Seconds lifting a caught player out over the portal. Demo: 5. */
  playerCarryTime: 3,
  /** The player is let go over this radius, the middle of the portal, from this height. */
  dropRadius: 47,
  dropHeight: 16,
  /** Seconds for the arm to swing back to searching. */
  returnTime: 3
}

export const PLATFORM_MOVES = {
  /** Seconds of searching between platform moves: random in this range. */
  everyMin: 20,
  everyMax: 40,
  /** Seconds a platform spends in the hand on its way to a new spot. */
  moveTime: 6
}

export const SEARCH = {
  /** Seconds between the look-points the search flows through. Lower is a faster sweep. */
  step: 1.8,
  /** Degrees the search centre creeps round the arena per look. */
  drift: 23,
  /** Spread of each look either side of that centre (degrees). */
  jump: 130,
  /**
   * Wrist angle range of the search (degrees). It sets how high and low the beam sweeps on the
   * wall. Demo: -25 to 60, which covers 110m down to the ring. 12 to 60 covers about 62m down to
   * the ring, to match topLevel 9. Widen wristMin towards -25 if topLevel goes back up.
   */
  wristMin: 12,
  wristMax: 60
}

export const SEARCHLIGHT = {
  /** Half-angle of the beam (degrees). */
  coneDeg: 9,
  /** Players further than this from the lamp cannot be spotted (metres). */
  range: 200
}

export const LADDER = {
  /** Metres per second. */
  climbSpeed: 2.6
}

export const LIFT = {
  /** Seconds moving (scaled up for lifts that span more levels) and parked at each end. */
  travel: 4,
  wait: 3
}

export const CLOCK = {
  /** Seconds between the leader publishing the shared clock. */
  publishEvery: 3
}
