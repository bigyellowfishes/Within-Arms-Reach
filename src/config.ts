// ============================================================================================
// Every number worth tuning lives here. Nothing else in src/ should hold a timing or a size
// that a playtest might change. "Demo" in a comment is the value the first demo shipped with.
// ============================================================================================

export const CLIMB = {
  /**
   * Highest deck level. Levels are 6.13m apart; level 3 is the spawn ring at 22.4m. 17 is the top
   * of the wall: a ring at 108m, under the observation gallery's windows.
   */
  topLevel: 17,
  /**
   * Levels that are a fixed ring catwalk all the way round. The arm never moves them, so they are
   * safe ground and every route crosses them. Level 3 is the spawn ring. Demo: [3] only.
   */
  ringLevels: [3, 5, 7, 9, 11, 13, 15, 17],
  /** Rings a caught player can be returned to: the highest one they have stood on. Demo: [3]. */
  checkpointLevels: [3, 5, 7, 9, 11, 13, 15],
  /** Build the starting layout of climbing routes. Demo shipped with this off. */
  buildStartingLayout: true,
  /** The layout is built from this seed, so it is the same for every player. */
  layoutSeed: 11,
  /** The mix of connectors in the starting layout: 4 ladders for every 2 stairs for every lift. Each step of a climb uses whichever kind is furthest behind its share, if it fits. */
  connectorWeights: { ladder: 4, stairs: 2, lift: 1 },
  /** Complete routes from the spawn ring to the top built at start. */
  routes: 6,
  /**
   * Bays a route steps along each ring catwalk before it climbs on. The space this leaves between
   * one floor's towers and the next is what lets a floor turn (it only moves into empty space).
   */
  ringGap: 3,
  /** Extra decks scattered round the wall after the routes (fewer leaves the floors room to turn). Demo: 110 over 14 levels. */
  extraDecks: 40,
  /** The arm never takes a piece if that would leave fewer separate routes than this. */
  minRoutes: 2
}

export const GRAB = {
  /** Seconds a player must stay in the beam before the arm reacts. */
  spotTime: 0.05, // 10x: it reacts the moment the light touches you (was 0.5)
  /** Counts as in the beam within this multiple of the beam angle. */
  spotCone: 1.15,
  /** Seconds the light stays red after the player leaves the beam. */
  alarmHold: 2,
  /** After a grab, how soon the arm can go for another spotted player. */
  spotReact: 0.15, // 10x (was 1.5)
  /** Seconds the open hand follows the player before it commits. The lock. */
  reachTime: 1.5, // halved (was 3): the platform's shake is the real chance to get away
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
  returnTime: 1, // (was 3)
  /**
   * When it goes for someone standing on (or climbing) a piece of the wall, the arm takes the
   * piece instead of the player: it grips it, shakes it, hauls it out and drops it into the
   * portal with anyone still on it. The piece is gone for the rest of the round. (Never one the
   * climb to the top depends on: then, and on a ring catwalk, it grabs the player as before.)
   */
  takePlatform: true,
  /**
   * Now and then it grabs the player instead, platform or not: this share of its grabs. Caught,
   * they vanish inside its clenched fist (their avatar and gun hidden), and their view becomes a
   * steady camera following the fist out over the portal, instead of being jolted about.
   */
  playerGrabChance: 0.3,
  /**
   * Only take pieces the climb to the top can do without (and none whose going leaves a neighbour
   * hanging)? false: it takes whatever piece the player is on, every time, even if that cuts the
   * way up. Only the fixed ring catwalks are safe from it (there it grabs the player).
   */
  keepClimbable: false,
  /** Seconds from gripping a piece to it sinking into the portal. The first quarter is the shake: the chance to jump clear. */
  platformDropTime: 6,
  /**
   * The opening move: as the lab's blast door opens at the start of a fight, the hand reaches in
   * through the doorway for one player picked at random, drags them out and drops them in the
   * portal (they come back in the lab, as anyone the portal takes). There is no dodging this one.
   * It sets off `openingDelay` seconds after the door starts to open, so the hand closes just as
   * the door is fully open (START.openTime 3.5 minus reachTime 1.5).
   */
  openingGrab: true,
  openingDelay: 2
}

export const PLATFORM_MOVES = {
  /**
   * Does the arm pick up a platform now and then while it has nobody to go for? (Never while a
   * special attack is still moving the wall: one thing moves at a time.)
   */
  armEnabled: true,
  /** Seconds of searching with nobody found between the arm's own platform moves: random in this range. */
  everyMin: 0.8, // 10x (was 8 to 16)
  everyMax: 1.6,
  /** Seconds a platform spends in the hand on its way to a new spot. */
  moveTime: 6,
  /**
   * The wall also rearranges itself, all the time, whatever the arm is doing: every
   * `selfEveryMin` to `selfEveryMax` seconds a piece pulls out and travels to a new place, taking
   * `selfMoveTime` seconds, with at most `selfMax` pieces on the move at once (the arm's
   * included). Lower the two "every" numbers for a busier wall. selfEnabled: false stops it.
   */
  selfEnabled: false,
  selfEveryMin: 1.5,
  selfEveryMax: 3.5,
  selfMoveTime: 5,
  selfMax: 6
}

/**
 * The arm's special attack (src/boss.ts): every `every` of its health lost, it raises its fist and
 * spins it for `spinTime` seconds, and `shuffleAt` seconds in, `share` of the wall's movable pieces
 * tear out and land somewhere else, each taking `moveMin` to `moveMax` seconds. The climb always
 * stays possible and occupied pieces stay put, so fewer may move than `share`.
 */
export const SPECIAL = {
  every: 0.1,
  spinTime: 6,
  raiseTime: 1.2,
  shuffleAt: 1.5,
  /** Seconds the shuffle takes to get every piece going: a wave, not all on one frame. */
  shuffleSpread: 2,
  share: 0.8,
  moveMin: 2.5,
  moveMax: 4.5,
  /** Degrees a second the fist spins at full speed, and the turret turns while it does. */
  spinSpeed: 900,
  turretTurn: 25,
  /**
   * Special attacks only for players beating the clock: the mark at N% health left only sets one
   * off if more than N% of the fight's time is left as well. false: every mark does.
   */
  onlyAheadOfClock: true,
  /** The arm takes no damage for the first `invulnerableTime` seconds of a special attack (its weak spots do not burn either). */
  invulnerable: true,
  invulnerableTime: 3,
  /**
   * The special attacks it takes turns with, one after the other each time a mark is passed
   * (which comes first changes from round to round). 'shuffle': pieces tear out and land
   * elsewhere. 'carousel': whole floors turn round the wall (CAROUSEL).
   */
  attacks: ['shuffle'] as ('shuffle' | 'carousel')[]
}

/**
 * The wall opens upward as the arm is worn down (modules.ts: the sealed floors). `levels` are the
 * lowest level shut: at the start (floor 9 up is shut, so the pistols, rifles and scatter guns of
 * floors 3 to 7 are in reach), once the arm evolves its second arm (to the rocket launchers of
 * floor 11), and once it armours up (to the beam cutters of floor 15). When the arm is destroyed
 * the last of it opens, to the dropship on 17. The stages follow EVOLVE's thirds.
 */
export const UNLOCK = {
  levels: [9, 12, 17] as number[]
}

/**
 * The arm evolves twice as it is worn down (boss.ts). At `secondArmAt` of its health left it
 * grows a second arm out of the back of its turret (over `growTime` seconds). At `repairAt` left
 * it repairs itself, once a fight, back up to between the two `repairTo` shares of its health.
 * (The armour stage it used to have is still here, switched off: `armour`, `finishBy`,
 * `armourMax` and `armourEvery`.)
 */
export const EVOLVE = {
  secondArmAt: 2 / 3,
  growTime: 3,
  /** The second arm's size against the first, and how far behind and below the first's shoulder it is mounted (metres). */
  secondArmSize: 0.85,
  secondArmBack: 7,
  secondArmDrop: 2,
  /** Once a fight, at `repairAt` of its health left, it repairs itself to between these shares of its full health. */
  repairAt: 1 / 3,
  repairTo: [0.5, 0.6] as [number, number],
  /** The old armour stage, replaced by the repair (left switched off). */
  armour: false,
  finishBy: 0.6,
  armourMax: 0.6,
  armourEvery: 5
}

/**
 * The second hand (it grows out of the turret at EVOLVE.secondArmAt). Every `every` seconds it
 * goes for someone on the wall behind the first arm: a swipe (knocks them off wherever they
 * stand) or, `grabChance` of the time, a grab (held up, then thrown in towards the portal).
 */
export const SECOND_HAND = {
  attacks: true,
  every: 7,
  grabChance: 0.4,
  /** Seconds: reaching out to the target, the strike (the sweep, or the hand closing), holding a caught player, going back. */
  windUp: 1.4,
  strike: 0.45,
  hold: 1.1,
  back: 1.6,
  /** Degrees it can turn either side of straight out behind the first arm, and the arc a swipe sweeps across its target. */
  maxYaw: 75,
  swipeArc: 40,
  /** A player within this many metres of where they stood when it struck is hit. */
  hitRadius: 5,
  /** Impulses (as the jump pad's): a swipe knocks them in towards the middle and up; a grab throws them. */
  knockIn: 18,
  knockUp: 9,
  throwIn: 26,
  throwUp: 8
}

/**
 * The carousel special attack. Every floor (everything between two ring catwalks; the rings
 * themselves stay put) turns round the wall as one, one floor at a time, one clockwise, the
 * next anticlockwise, in a random order. Players on a floor are carried round with it.
 */
export const CAROUSEL = {
  /** Seconds into the attack the first floor starts turning, and the pause between one floor landing and the next starting. One turns at a time. */
  startAt: 1.5,
  gap: 0.3,
  /** Seconds each floor takes to come out from the wall, go round and go back in, and how far round it goes (bays of 9 degrees; it takes the most that fits). */
  turnTime: 3.5,
  turnMin: 2,
  turnMax: 3,
  /** Degrees a second the arm's turret turns while it drives the floors round. */
  turretTurn: 60
}

export const AGGRO = {
  /** The arm goes for whoever is hurting it. false: only for players the searchlight catches. */
  enabled: true,
  /** Damage a player must have done lately to draw it (a pistol on the hand does about 55 a second). */
  threshold: 15, // 10x: almost any shooting draws it (was 150)
  /** How fast that fades when they stop shooting (damage forgotten per second). */
  cooling: 2.5 // 10x: it holds a grudge ten times as long (was 25)
}

export const SEARCH = {
  /** Seconds between the look-points the search flows through. Lower is a faster sweep. */
  step: 0.9, // twice as fast a sweep (was 1.8)
  /** Degrees the search centre creeps round the arena per look. */
  drift: 23,
  /** Spread of each look either side of that centre (degrees). */
  jump: 130,
  /**
   * Wrist angle range of the search (degrees). It sets how high and low the beam sweeps on the
   * wall. -25 to 60 covers 110m down to the ring, to match topLevel 17. (12 to 60 covers about
   * 62m down to the ring, which suited topLevel 9.)
   */
  wristMin: -25,
  wristMax: 60
}

export const SEARCHLIGHT = {
  /** Half-angle of the beam (degrees). */
  coneDeg: 9,
  /** Players further than this from the lamp cannot be spotted (metres). */
  range: 200
}

export const START = {
  /**
   * Seconds after arriving in the starting lab before its blast door opens by itself.
   * -1 keeps it shut until the round opens it (round.ts); a number here is only for trying the
   * scene with the rounds switched off.
   */
  openAfter: -1,
  /** Seconds the door takes to slide open. */
  openTime: 3.5,
  /** Brightness of each of the lab's two ceiling lights (0 = none, rely on the glowing fittings). */
  lightIntensity: 60000,
  /** How far each ceiling light reaches (metres). */
  lightRange: 24
}

export const COLLISION = {
  /** The boss's base, turret, arm sections and telescope stages are solid. */
  arm: true,
  /** The palm and fingers are solid too (their shapes follow the finger animation)... */
  hand: true,
  /**
   * ...except while the hand is reaching for, closing on, carrying or letting go of something.
   * A solid hand closing round a player would fight the grab that is moving them, and one
   * closing on a platform could squeeze its riders through the deck. It turns solid again as
   * soon as the hand heads back to its search.
   */
  handGhostWhileGrabbing: true
}

export const LADDER = {
  /**
   * Metres per second. The climbing emote's hands and feet are timed to this: it must equal
   * STRIDE / LOOP in blender/ladder_emote.py (1.02 m every 0.4 s). Change one, change the other.
   */
  climbSpeed: 2.55,
  /** Can players climb down a ladder too? Off: ladders only go up. */
  climbDown: true
}

export const LIFT = {
  /** Seconds moving (scaled up for lifts that span more levels) and parked at each end. */
  travel: 2.2,
  wait: 2
}

export const ROUND = {
  /** Seconds in the starting lab before the blast door opens and the fight begins. */
  countdown: 8,
  /**
   * Seconds the players have, from the lab door opening, to destroy the arm and get into the
   * dropship in the extraction bay at the top. The HUD counts this down.
   */
  fightTime: 300,
  /**
   * The moment the first player makes it aboard the dropship, the clock drops to this many
   * seconds (if it had more left): everyone else has that long to get there. 0: no drop.
   */
  firstOutLeft: 60,
  /** Seconds the win is shown before the next round begins. */
  celebrate: 20,
  /** Seconds the loss is shown, when the clock runs out, before the next round begins. */
  lostShow: 10,
  /** With nobody here for this many seconds, the round goes back to the start for whoever comes next. */
  emptyReset: 30,
  /**
   * Where players are put back for a new round: the floor of the starting lab (scene metres;
   * the same box as the spawn point in scene.json), and the point they are turned to face.
   */
  labX: [136, 140] as [number, number],
  labZ: [62, 66] as [number, number],
  labY: 22.7,
  lookAt: [120, 26, 64] as [number, number, number]
}

export const SOUND = {
  /** Everything, from 0 (silent) to 1. */
  master: 1,
  /** A sound made further away than this is not heard at all (metres). */
  hearing: 170,
  /** How loud each sound plays, 0 to 1. The files are assets/sounds/<name>.ogg, made by tools/sounds.py. */
  volume: {
    gun_pistol: 0.7, gun_rifle: 0.55, gun_scatter: 0.85, gun_launcher: 0.9, explosion: 1, beam_loop: 0.4, beam_zap: 0.45,
    hit: 0.35, hit_weak: 0.6, overheat: 0.5, pickup: 0.7, raise: 0.45, lower: 0.4, scope: 0.4,
    servo: 0.9, clamp: 1, alarm_loop: 0.22, power_down: 0.9, power_up: 0.8,
    arm_loop: 0.5, wall_loop: 0.75, shift: 0.9, lose: 1, extract: 0.9,
    arm_reach: 0.75, arm_return: 0.6, arm_lift: 0.75, arm_haul: 0.7, arm2_strike: 0.6, // matched to each move (tools/arm_servos.py)
    beep: 0.5, door: 0.8, win: 0.8, portal: 0.7, lab_loop: 0.25, engine_loop: 0.5, intro: 0.8, soundtrack: 0.45
  } as Record<string, number>
}

/** The Multiplayer Server (src/server.ts) and how each scene talks to it (src/link.ts). */
export const SERVER = {
  /** Seconds between the round messages the server sends when nothing has changed: its clock and its sign of life. */
  pulse: 1,
  /** Seconds between repeats of the arm's state, the wall and the guns, in case a scene missed one. */
  repeat: 5,
  /** The arm's health goes out at most this often while it is being shot (seconds). */
  healthEvery: 0.2,
  /** Seconds between a scene telling the server where its player is. */
  posEvery: 0.2,
  /** A scene says hello again this often until the server answers (it may be waking up: about 15 seconds). */
  helloEvery: 5,
  /** The most damage the server will take from one player in a second. More than any gun can do. */
  maxDamagePerSecond: 3500,
  /** The server passes on at most this many of one player's shots a second for the others to see. */
  maxShotsPerSecond: 12
}

// ============================================================================================
// Fighting back
// ============================================================================================

/** The arm's health, and how much of a shot gets through depending on where it lands. */
export const BOSS = {
  /**
   * How quickly the arm players see catches up with where it should be (a second). The drawn arm
   * eases towards the pose instead of ever jumping to it: higher is snappier, lower is smoother.
   */
  poseSmoothing: 7,
  /**
   * Full health when one player fights it alone, and how much each further player adds: those
   * there when the door opens, and anyone who joins the fight after that (up to
   * `healthPlayersMax` players in all). Aimed at a fight of about four minutes however many
   * are playing; these are estimates until it has been played.
   */
  health: 3500,
  healthPerExtraPlayer: 2500,
  healthPlayersMax: 40,
  /** Share of a shot's damage that gets through the arm's armour (anything but the hand). */
  armDamage: 0.25,
  /** Share that gets through on the hand. */
  handDamage: 1,
  /**
   * Share that gets through on a weak spot: anything glowing red on the arm. That is the four
   * cores in the hand, the turret's eye, the elbow's eye, the palm's sensor eyes, the heat
   * vents down each side of the palm and the searchlight under the hand: ten in all (src/boss.ts).
   */
  weakDamage: 3,
  /** If shooting the turret's big red eye does not count as a weak spot, set this: the eyes' hit boxes are on the wrong side. */
  eyesFlipZ: false,
  /**
   * A weak spot overloads after this much damage (after the weak-spot bonus) and goes offline: a
   * shutter closes over it and it counts as plain armour for spotOffline seconds. The damage it
   * has taken drains at spotDrain of spotHealth a second while it is left alone.
   */
  spotHealth: 450,
  spotOffline: 20,
  spotDrain: 0.08,
  /** Seconds the arm takes to fold down once beaten. */
  collapseTime: 4
}

/**
 * A round's score, for the leaderboard (src/leaderboard.ts): points for each point of damage done
 * to the arm, and for getting aboard the dropship, a bonus plus points for each second left on the
 * clock when the round ended.
 */
export const SCORE = {
  perDamage: 1,
  extraction: 1000,
  perSecondLeft: 5
}

/** The HUD (src/ui.tsx). */
export const HUD = {
  /** Show the phone layout on a computer too, to try it out without a phone. */
  mobileLayout: false
}

/** The extraction bay at the top of the wall (src/extraction.ts), which opens once the arm is destroyed. */
export const EXTRACTION = {
  /** Seconds its door takes to slide open. */
  openTime: 3.5,
  /** You are only out once you are this far into the dropship's cabin past the top of its ramp (metres). */
  inset: 0.4,
  /** Brightness of the green light in the dropship's cabin, of the green beacon in the airlock (it lights up the top ring through the door), and of each of the pad's two floodlights. */
  lightIntensity: 40000,
  beaconIntensity: 400000,
  floodIntensity: 250000,
  /** The dropship lifting off when the round is won: seconds of engines spooling up, seconds climbing, and the height it hovers at (metres; more would take its tail fins over the scene's height limit). */
  spoolTime: 2,
  climbTime: 4,
  /** Seconds the dropship's rear shutter takes to roll down at lift-off (it climbs after spoolTime). */
  shutterTime: 1.6,
  hover: 4,
  /** Players who make it into the cabin are held there: no walking, running or jumping until the round ends. */
  freezeAboard: true,
  /** ... but only once they have stopped: moving slower than `stillSpeed` (metres a second) for `stillTime` seconds. */
  stillSpeed: 0.3,
  stillTime: 0.4
}

/** The arm blowing apart when it is beaten (src/wreck.ts). Only how it looks: nothing here changes the game. */
export const WRECK = {
  /** Seconds from the killing shot to the big blast. Until then, explosions run down the arm from the hand. */
  blastAt: 1.8,
  /** How big the big blast is, in metres across. */
  size: 70,
  /** Top speed the arm's sections are thrown outward (m/s). Fast enough that most go over the edge into the portal. */
  partSpeed: 14,
  /** Chunks of plating thrown out by the blast, and their top speed (m/s). */
  chunks: 40,
  chunkSpeed: 26,
  /** Burning embers thrown out by the blast. */
  embers: 40
}

export type WeaponKind = 'pistol' | 'rifle' | 'scatter' | 'launcher' | 'beam'

export type WeaponSpec = {
  name: string
  model: string
  /** The colour of its shots (the same as the glow on the model). */
  color: [number, number, number]
  /** semi: one shot per click. auto: fires while held. rocket: one slow heavy shot per click. beam: a steady beam while held. */
  mode: 'semi' | 'auto' | 'rocket' | 'beam'
  /** Damage of one shot (one pellet for the scatter gun, one second on target for the beam). */
  damage: number
  /** Seconds between shots (for the beam: seconds between damage ticks). */
  interval: number
  /** Shots per trigger pull. */
  pellets: number
  /** How far shots stray from the crosshair, in degrees. */
  spread: number
  /** Metres. Nothing is hit beyond this. */
  range: number
  /** Full damage up to the first distance, fading to nothing at the second (metres). */
  falloff?: [number, number]
  /** Heat added per shot (the gun locks at 1 and must cool to 0.35 before it fires again). For the beam: per second. */
  heat: number
  /** Heat lost per second while not firing. */
  cooling: number
  /** Rocket only: metres per second. */
  speed?: number
  /**
   * Overheats on a count of shots rather than a heat bar: `shots` fired within `within`
   * seconds locks it for `lockFor` seconds. (The launcher's; it has no heat otherwise.)
   */
  overheat?: { shots: number; within: number; lockFor: number }
  /** Beam only: damage climbs to this many times `damage` over `rampTime` seconds kept on target. */
  rampTo?: number
  rampTime?: number
  /**
   * The next four come from the model (blender/guns.py prints the first and the third):
   * the middle of the gun as [up, forward] from its grip, which a floating pickup turns about;
   * the muzzle as [up, forward] from its grip, where the streak of a shot starts;
   * the length of its `fire` animation in seconds;
   * and where the gun is drawn in shooting mode, as [right, up, forward] from the camera (metres):
   * `view` held at the hip, `aim` brought up so its sights sit just under the crosshair.
   */
  middle: [number, number]
  muzzle: [number, number]
  clip: number
  view: [number, number, number]
  aim: [number, number, number]
  /**
   * A gun with a scope: aiming goes on to a full scoped view. `fov` is the field of view through
   * it in degrees (the ordinary view is 60, so 15 magnifies four times), `spread` the fraction
   * of the gun's usual spread while scoped, `kick` the degrees the picture jolts up per shot.
   */
  scope?: { fov: number; spread: number; kick: number }
}

export const WEAPONS: Record<WeaponKind, WeaponSpec> = {
  pistol: {
    name: 'Pulse Pistol', model: 'assets/models/weapons/gun_pistol.gltf', color: [0.15, 0.8, 1.0],
    mode: 'semi', damage: 12, interval: 0.22, pellets: 1, spread: 0.15, range: 160,
    heat: 0.15, cooling: 0.3, middle: [-0.007, 0.001], muzzle: [0.0495, 0.1], clip: 0.2, view: [0.14, -0.15, 0.36], aim: [0, -0.088, 0.3]
  },
  rifle: {
    name: 'Auto Rifle', model: 'assets/models/weapons/gun_rifle.gltf', color: [0.2, 1.0, 0.8],
    mode: 'auto', damage: 6, interval: 0.09, pellets: 1, spread: 0.7, range: 160,
    heat: 0.028, cooling: 0.4, middle: [-0.021, 0.165], muzzle: [0.06, 0.71], clip: 0.18, view: [0.14, -0.19, 0.3], aim: [0, -0.18, 0.22],
    scope: { fov: 15, spread: 0.15, kick: 0.12 }
  },
  scatter: {
    name: 'Scatter Gun', model: 'assets/models/weapons/gun_scatter.gltf', color: [1.0, 0.55, 0.08],
    mode: 'semi', damage: 9, interval: 0.85, pellets: 8, spread: 1.5, range: 200,
    heat: 0.32, cooling: 0.2, middle: [0.002, 0.142], muzzle: [0.066, 0.68], clip: 0.78, view: [0.14, -0.19, 0.3], aim: [0, -0.127, 0.22]
  },
  launcher: {
    name: 'Launcher', model: 'assets/models/weapons/gun_launcher.gltf', color: [1.0, 0.2, 0.9],
    mode: 'rocket', damage: 220, interval: 2, pellets: 1, spread: 0, range: 200, speed: 55,
    heat: 0, cooling: 1, middle: [0.066, 0.028], muzzle: [0.105, 0.58], clip: 2.2, view: [0.2, -0.24, 0.3], aim: [0.09, -0.21, 0.24],
    overheat: { shots: 3, within: 10, lockFor: 5 }, // 3 rockets in 10 seconds: out of action for 5
    scope: { fov: 28, spread: 1, kick: 1.5 }
  },
  beam: {
    name: 'Beam Cutter', model: 'assets/models/weapons/gun_beam.gltf', color: [0.7, 0.25, 1.0],
    mode: 'beam', damage: 27, interval: 0.1, pellets: 1, spread: 0, range: 120, rampTo: 3, rampTime: 2.5,
    heat: 0, cooling: 0.18, middle: [0.034, 0.169], muzzle: [0.06, 0.71], clip: 0.4, view: [0.17, -0.25, 0.3], aim: [0, -0.2, 0.24] // heat 0: no overheating, it fires for as long as you hold it
  }
}

/**
 * Nobody starts with a gun: they float over the ring catwalks as glowing pickups, the heavier
 * ones higher up. Each entry puts one kind on one ring level, at these angles round the arena
 * (degrees; 0 is the starting lab's door, 90 is a quarter of the way round). A pickup is only
 * gone for the player carrying its gun, so any number of players can take one. Ring levels are
 * 3, 5, 7 ... (CLIMB.ringLevels).
 */
/** `n` angles evenly round the ring, the first at `first` degrees. */
const spaced = (first: number, n: number) => Array.from({ length: n }, (_, i) => (first + (i * 360) / n) % 360)
export const WEAPON_PICKUPS: { kind: WeaponKind; level: number; angles: number[] }[] = [
  { kind: 'pistol', level: 3, angles: spaced(24, 20) }, // every 18 degrees, none in front of a blast gate
  { kind: 'rifle', level: 5, angles: spaced(15, 12) },
  { kind: 'scatter', level: 7, angles: spaced(0, 12) },
  { kind: 'launcher', level: 11, angles: spaced(22.5, 8) },
  { kind: 'beam', level: 15, angles: spaced(0, 8) }
]

/**
 * Jump pads (src/jumppad.ts). Each player carries `charges` and gets one back every `recharge`
 * seconds. 1 (or PAD on a phone) throws one up to `range` metres to where they are looking (if
 * that is a wall or thin air, it drops from there to a floor up to `dropSearch` metres below).
 * It lasts `lifetime` seconds. Stepping within `radius` of its middle throws the player up with
 * `launch` (and forward, the way they face, with `push`): impulses, as Physics.applyImpulseToPlayer
 * takes them. One pad down per player.
 */
export const JUMP_PAD = {
  charges: 2,
  recharge: 15,
  range: 16,
  dropSearch: 30,
  throwSpeed: 18,
  lifetime: 30,
  radius: 0.9,
  launch: 22,
  push: 5
}

export const WEAPON_HANDLING = {
  /** Distance from the wall face to a pickup (metres). */
  pickupFromWall: 1.6,
  /** How big a pickup's gun is, against the size it is in the hand. */
  pickupScale: 2,
  /** A pickup's gun floats this high over the deck, rising and falling by `bob` either way every `bobTime` seconds. */
  floatHeight: 1.5,
  bob: 0.07,
  bobTime: 1.8,
  /** Degrees a second a pickup's gun turns, and how far its muzzle is tipped up (degrees). */
  spin: 45,
  tilt: 12,
  /** The pickup's glow: the ball of light round the gun, the column over it and the ring on the deck (metres). */
  glowSize: 2.8,
  shaftHeight: 4.5,
  shaftWidth: 1.1,
  ringSize: 2.4,
  /** How close you must be to take a gun with E (metres). */
  takeDistance: 4,
  /**
   * Walking or running through a pickup takes its gun without pressing anything: within
   * `walkOverRadius` metres of the middle of its glowing ring on the deck. If you already carry a
   * gun it is swapped, and the old one goes back to its own pickup. `walkOverTake: false` leaves
   * only E.
   */
  walkOverTake: true,
  walkOverRadius: 1.2,
  /**
   * How the gun sits in the avatar's right hand: an offset (metres) and a turn (degrees) from the
   * hand bone. This is a first guess that has not been seen in the engine: if the gun points the
   * wrong way when held, these are the numbers to change.
   */
  holdOffset: [0, 0.02, 0.03] as [number, number, number],
  /** Where another player's gun is shown, from their avatar's feet, turned with them: right, up, forward (metres). */
  carryOffset: [0.3, 1.05, 0.35] as [number, number, number],
  holdTurn: [-90, 180, 0] as [number, number, number],
  /**
   * Shooting mode (a raised gun) holds the camera in first person, because the third person
   * camera cannot aim (the avatar sits in the middle of the view and the camera tilts up only
   * about 45 degrees). F lowers the gun, which gives the camera back; a lowered gun does not fire.
   * false leaves the camera alone: F still raises and lowers the gun.
   */
  aimInFirstPerson: true,
  /**
   * Aiming (hold Shift in shooting mode; an AIM button on phones): shots stray this fraction of
   * the gun's usual spread, and the gun takes `aimTime` seconds to come up to the eye.
   */
  aimSpread: 0.4,
  aimTime: 0.12,
  /** Show the on-screen AIM button on desktop too (it is always there on phones). For trying it out. */
  aimButtonAlways: false,
  /**
   * The scope (rifle and launcher). `scopeZoom` magnifies the view with a camera of the scene's
   * own that follows the mouse; false keeps the ordinary view under the eyepiece (phones always
   * get that). `scopeSens` is how far that camera turns per count of mouse movement, in degrees,
   * before the magnification slows it. `scopeTurnsCamera` turns the player's own camera to where
   * the scope was pointing when they leave it.
   */
  scopeZoom: true,
  scopeSens: 0.06,
  scopeTurnsCamera: true,
  /**
   * The scope only works standing still: moving faster than `scopeStillSpeed` (metres a second)
   * drops it back to an ordinary aim, and it comes back up after `scopeSettle` seconds of standing
   * still. `scopeNeedsStill: false` lets players scope on the move again.
   */
  scopeNeedsStill: true,
  /**
   * Running holsters the gun: moving faster than `holsterSpeed` (metres a second) lowers it, and
   * once the player is back under `unholsterSpeed` it comes back up by itself. Set between the
   * engine's jog and run speeds, so only running (Shift held) does it; the console logs the speed
   * each time it holsters, to tune by.
   */
  holsterWhenRunning: false,
  holsterSpeed: 9,
  unholsterSpeed: 6,
  scopeStillSpeed: 0.4,
  scopeSettle: 0.25,
  /** Seconds a shot's streak stays visible. */
  tracerTime: 0.07,
  /** Thickness of a shot's streak, and of the beam (metres). */
  tracerWidth: 0.05,
  beamWidth: 0.09
}
