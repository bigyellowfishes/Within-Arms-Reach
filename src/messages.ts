import { Schemas } from '@dcl/sdk/ecs'
import { registerMessages } from '@dcl/sdk/network'

/**
 * The wire between every player's scene and the Multiplayer Server, built the same way as Pixel
 * Golf's: messages only, no synced components.
 *
 * Its own module with no imports of ours, because both ends need it.
 *
 * Open-ended data (the arm's state, the wall's layout, who carries which gun) travels as JSON
 * strings, so adding to it never changes a schema.
 *
 * ---------------------------------------------------------------------------
 * THE ONE RULE (learned on Pixel Golf): never add a field to a message below once it has shipped.
 * ---------------------------------------------------------------------------
 * A Schemas.Map has no field tags: fields are read back in declaration order. A scene and a
 * server on different builds, which happens for a while after every deploy, fail to decode each
 * other's messages altogether. When something new needs sending, add a new message instead.
 */
export const MESSAGES = {
  // -------------------------------------------------------------------------
  // Scene -> server
  // -------------------------------------------------------------------------

  /** I have arrived (sent again until the server answers). The server replies with everything. */
  hello: Schemas.Map({ version: Schemas.Int, name: Schemas.String }),

  /** Where I am, a few times a second: for the searchlight, the grab and the player count. */
  pos: Schemas.Map({ x: Schemas.Float, y: Schemas.Float, z: Schemas.Float }),

  /** Damage my shots have done to the arm since my last report. */
  dmg: Schemas.Map({ d: Schemas.Float }),
  /** Damage a player's shots did to one weak spot (its number in src/boss.ts), to overload it. */
  spotHit: Schemas.Map({ i: Schemas.Int, d: Schemas.Float }),

  /**
   * The arm's evolution (src/boss.ts): its stage (0; 1, the second arm; 2, armoured) and the
   * share of every hit its armour takes. Sent when it changes.
   */
  evolve: Schemas.Map({ stage: Schemas.Int, armour: Schemas.Float }),

  /** I put a jump pad down here: pass it on so the others see it and can use it (src/jumppad.ts). */
  pad: Schemas.Map({ x: Schemas.Float, y: Schemas.Float, z: Schemas.Float }),

  /** I fired gun k from a to b: pass it on so the others see and hear it. */
  shot: Schemas.Map({
    k: Schemas.Int,
    ax: Schemas.Float,
    ay: Schemas.Float,
    az: Schemas.Float,
    bx: Schemas.Float,
    by: Schemas.Float,
    bz: Schemas.Float
  }),

  /** The gun I am carrying (its number in the list of guns), or -1 for none. */
  gun: Schemas.Map({ k: Schemas.Int }),

  // -------------------------------------------------------------------------
  // Server -> scene
  // -------------------------------------------------------------------------

  /**
   * The round, sent on every change and once a second: it doubles as the shared clock and as the
   * sign that the server is awake. phase: 0 countdown, 1 fight, 2 won, 3 lost, 4 escape. at: server milliseconds
   * when the phase began (0: the countdown has not begun). took: seconds the last fight took.
   */
  round: Schemas.Map({
    phase: Schemas.Int,
    at: Schemas.Int64,
    took: Schemas.Float,
    round: Schemas.Int,
    players: Schemas.Int,
    now: Schemas.Int64
  }),

  /** The arm's health and its full health for this fight. */
  health: Schemas.Map({ hp: Schemas.Float, max: Schemas.Float }),

  /** What the arm is doing, as JSON (BossWire in boss.ts), sent on every change of phase. */
  boss: Schemas.Map({ json: Schemas.String }),

  /** The wall's layout and its latest moves, as JSON (WallWire in modules.ts), sent on every move. */
  wall: Schemas.Map({ json: Schemas.String }),

  /** Who carries which gun, as JSON ({ address: gun number }), sent when it changes. */
  guns: Schemas.Map({ json: Schemas.String }),

  /** Which weak spots are offline: JSON, seconds until each is back (0: online), numbered as in src/boss.ts. */
  spots: Schemas.Map({ json: Schemas.String }),

  /**
   * Who has escaped aboard the dropship this round, as JSON ({ ids: [addresses], of: how
   * many players there are }), sent when it changes. Empty outside the escape and its result.
   */
  out: Schemas.Map({ json: Schemas.String }),

  /** Somebody put a jump pad down (see pad). */
  padBy: Schemas.Map({ who: Schemas.String, x: Schemas.Float, y: Schemas.Float, z: Schemas.Float }),

  /** Somebody fired (see shot). */
  shotBy: Schemas.Map({
    who: Schemas.String,
    k: Schemas.Int,
    ax: Schemas.Float,
    ay: Schemas.Float,
    az: Schemas.Float,
    bx: Schemas.Float,
    by: Schemas.Float,
    bz: Schemas.Float
  }),

  /** The leaderboard: JSON, the top of most extractions and of the highest scores (src/leaderboard.ts). */
  board: Schemas.Map({ json: Schemas.String }),

  /** A player's audio settings (the menu's AUDIO page), as JSON { master, music, effects }, 0 to 1. */
  /** Scene to server: keep these for me (saved against the player's address, src/server.ts). */
  audioSave: Schemas.Map({ json: Schemas.String }),
  /** Server to one scene: the settings that player saved last time. */
  audio: Schemas.Map({ json: Schemas.String })
}

export const room = registerMessages(MESSAGES)
