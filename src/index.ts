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


export function main() {
    // uncomment the line below to initialize UI from ui.tsx
    //setupUi()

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

    // Fixed ring catwalks + movable walkways, platforms, stairs, ladders and lifts
    buildModules()

    // The giant robotic arm boss in the middle of the map, idling
    spawnBoss()

    // Falling into the portal sends you back to the highest checkpoint ring you have reached
    setupRespawn()
}
