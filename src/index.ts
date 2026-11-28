import {} from '@dcl/sdk/math'
import { engine } from '@dcl/sdk/ecs'
import { setupUi } from './ui'
import { spawnBoss } from './boss'
import { buildFloor } from './floor'
import { setupNight } from './night'
import { buildPortal } from './portal'
import { buildLabWalls } from './labWalls'
import { buildModules } from './modules'
import { setupRespawn } from './respawn'
import { setupClock } from './clock'
import { buildStartRoom } from './startRoom'
import { setupWeapons } from './weapons'
import { setupRound } from './round'
import { setupSoundscape } from './soundscape'


export function main() {
    // The HUD: the arm's health, a crosshair and the gun in hand
    setupUi()

    // One clock for every player, taken from the leader
    setupClock()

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

    // Fixed ring catwalks + movable walkways, platforms, stairs, ladders and lifts
    buildModules()

    // The giant robotic arm boss in the middle of the map, idling
    spawnBoss()

    // The five guns, floating over the ring catwalks as pickups, and the shooting itself
    setupWeapons()

    // Falling into the portal sends you back to the highest checkpoint ring you have reached
    setupRespawn()

    // Rounds: a countdown in the lab, the door opens, the fight, the win, and round again
    setupRound()

    // Sound: the lab's hum, the round's cues and the arm's noises (the guns play their own)
    setupSoundscape()
}
