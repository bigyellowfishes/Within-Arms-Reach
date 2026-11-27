import { engine, SkyboxTime } from '@dcl/sdk/ecs'

// Lock the sky to the middle of the night (seconds after midnight: 7200 = 2am).
export const NIGHT_TIME = 7200

export function setupNight() {
  SkyboxTime.createOrReplace(engine.RootEntity, { fixedTime: NIGHT_TIME })
}
