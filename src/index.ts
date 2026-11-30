import { isServer } from '@dcl/sdk/network'
import { setupUi } from './ui'
import { spawnBoss } from './boss'
import { buildFloor } from './floor'
import { setupNight } from './night'
import { buildPortal } from './portal'
import { buildLabWalls } from './labWalls'
import { buildModules } from './modules'
import { setupRespawn } from './respawn'
import { buildStartRoom } from './startRoom'
import { setupWeapons } from './weapons'
import { setupJumpPads } from './jumppad'
import { setupRound } from './round'
import { setupSoundscape } from './soundscape'
import { setupLink } from './link'
import { setupWreck } from './wreck'
import { buildExtraction } from './extraction'
import { runServer } from './server'

// Set up the same way as Pixel Golf: one plain main(), branched by isServer().
export function main() {
    // This code also runs once on the Multiplayer Server, which has no screen and no player.
    // There it runs the game: the round, the arm, the wall (src/server.ts). Every player's
    // scene, below, draws what the server says and sends it what the player does.
    if (isServer()) {
        runServer()
        return
    }

    // The HUD: the arm's health, a crosshair and the gun in hand
    setupUi()

    // Night time
    setupNight()

    // Industrial base replacing the default Decentraland ground
    buildFloor()

    // Swirling purple portal ring around the platform
    buildPortal()

    // Plain laboratory walls enclosing the whole arena
    buildLabWalls()

    // The starting lab behind the blast door, where players arrive
    buildStartRoom()

    // The extraction bay and its dropship behind a door at the top of the wall, which opens once the arm is destroyed
    buildExtraction()

    // Fixed ring catwalks + movable walkways, platforms, stairs, ladders and lifts
    buildModules()

    // The giant robotic arm boss in the middle of the map, idling
    spawnBoss()

    // The arm blowing apart when it is beaten
    setupWreck()

    // The five guns, floating over the ring catwalks as pickups, and the shooting itself
    setupWeapons()

    // Jump pads: every player can throw a few, and anyone who steps on one is thrown up
    setupJumpPads()

    // Falling into the portal sends you back to the highest checkpoint ring you have reached
    setupRespawn()

    // Rounds: a countdown in the lab, the door opens, the fight, the win, and round again
    setupRound()

    // Sound: the lab's hum, the round's cues and the arm's noises (the guns play their own)
    setupSoundscape()

    // Last, once everything is there to hear it: listen to the server, and say hello
    setupLink()
}
