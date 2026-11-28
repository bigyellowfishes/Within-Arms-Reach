import ReactEcs, { ReactEcsRenderer, UiEntity } from '@dcl/sdk/react-ecs'
import { Color4 } from '@dcl/sdk/math'
import { bossHealth, isBossDown } from './boss'
import { roundHud } from './round'
import { isMobile } from '@dcl/sdk/platform'
import { weaponHud, toggleAim } from './weapons'
import { WEAPON_HANDLING } from './config'

// ============================================================================================
// The HUD: the arm's health and the round's clock along the top, the countdown and the win in
// the middle of the screen, a crosshair in shooting mode, and the
// gun's name, heat and keys in the bottom right corner. Phones also get an AIM button.
// ============================================================================================

export function setupUi() {
  ReactEcsRenderer.setUiRenderer(hud, { virtualWidth: 1920, virtualHeight: 1080 })
}

const WHITE = Color4.create(1, 1, 1, 0.9)
const DIM = Color4.create(0, 0, 0, 0.55)
const RED = Color4.create(0.95, 0.2, 0.12, 1)
const AMBER = Color4.create(1, 0.6, 0.1, 1)

function healthBar() {
  const { hp, max } = bossHealth()
  const share = Math.max(0, Math.min(1, hp / max))
  const down = isBossDown()
  const round = roundHud()
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 36, left: 560 }, width: 800, height: 94, flexDirection: 'column', alignItems: 'center' }}>
      <UiEntity
        uiTransform={{ width: 800, height: 30 }}
        uiText={{ value: down ? 'CONTAINMENT ARM DESTROYED' : round.phase === 'fight' && round.players > 1 ? `CONTAINMENT ARM    ${round.players} PLAYERS` : 'CONTAINMENT ARM', fontSize: 20, color: down ? AMBER : WHITE, textAlign: 'middle-center' }}
      />
      <UiEntity uiTransform={{ width: 800, height: 18 }} uiBackground={{ color: DIM }}>
        <UiEntity uiTransform={{ width: Math.round(800 * share), height: 18 }} uiBackground={{ color: share > 0.3 ? RED : AMBER }} />
      </UiEntity>
      {round.phase === 'fight' ? <UiEntity uiTransform={{ width: 800, height: 30 }} uiText={{ value: clock(round.time), fontSize: 20, color: WHITE, textAlign: 'middle-center' }} /> : null}
    </UiEntity>
  )
}

/** Seconds as m:ss. */
function clock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${s % 60 < 10 ? '0' : ''}${s % 60}`
}

// The round, in the middle of the screen: the countdown in the lab, then the win.
function roundBanner() {
  const round = roundHud()
  if (round.phase === 'fight') return null
  const lines =
    round.phase === 'won'
      ? [{ text: 'CONTAINMENT ARM DESTROYED', size: 54, color: AMBER }, { text: `Time ${clock(round.time)}`, size: 40, color: WHITE }, { text: `Next round in ${Math.ceil(round.nextIn)}`, size: 24, color: WHITE }]
      : round.opensIn === undefined
        ? [{ text: 'STAND BY', size: 40, color: WHITE }]
        : [{ text: `DOOR OPENS IN ${Math.ceil(round.opensIn)}`, size: 46, color: WHITE }, { text: 'Find a weapon. Destroy the arm.', size: 24, color: WHITE }]
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 230, left: 0 }, width: '100%', height: 220, flexDirection: 'column', alignItems: 'center' }}>
      {lines.map((line, i) => (
        <UiEntity key={i} uiTransform={{ width: 1200, height: Math.round(line.size * 1.5) }} uiText={{ value: line.text, fontSize: line.size, color: line.color, textAlign: 'middle-center' }} />
      ))}
    </UiEntity>
  )
}

function crosshair() {
  const w = weaponHud()
  if (!w.spec || !w.raised || w.scoped) return null // through a scope the reticle is the crosshair
  // it flashes when a shot lands: white on the arm, amber on the hand, red on a weak spot
  const fresh = w.hitAge < 0.18
  const color = !fresh ? WHITE : w.hitZone === 'weak' ? RED : w.hitZone === 'hand' ? AMBER : Color4.White()
  const size = fresh ? 12 : w.aiming ? 3 : 6 // it tightens while aiming
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%', justifyContent: 'center', alignItems: 'center' }}>
      <UiEntity uiTransform={{ width: size, height: size }} uiBackground={{ color }} />
    </UiEntity>
  )
}

function gunPanel() {
  const w = weaponHud()
  if (!w.spec) {
    return (
      <UiEntity
        uiTransform={{ positionType: 'absolute', position: { bottom: 60, right: 60 }, width: 420, height: 34 }}
        uiText={{ value: 'Unarmed: find a weapon on the catwalks', fontSize: 18, color: WHITE, textAlign: 'middle-right' }}
      />
    )
  }
  const [r, g, b] = w.spec.color
  const status = !w.raised ? 'LOWERED' : w.locked ? 'OVERHEATED' : w.spec.mode === 'beam' && w.ramp > 1.05 ? `x${w.ramp.toFixed(1)}` : ''
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { bottom: 60, right: 60 }, width: 360, height: 100, flexDirection: 'column', alignItems: 'flex-end' }}>
      <UiEntity
        uiTransform={{ width: 360, height: 34 }}
        uiText={{ value: status ? `${w.spec.name}  ${status}` : w.spec.name, fontSize: 22, color: w.locked || !w.raised ? AMBER : WHITE, textAlign: 'middle-right' }}
      />
      <UiEntity uiTransform={{ width: 360, height: 12, justifyContent: 'flex-start' }} uiBackground={{ color: DIM }}>
        <UiEntity uiTransform={{ width: Math.round(360 * Math.min(1, w.heat)), height: 12 }} uiBackground={{ color: w.locked ? AMBER : Color4.create(r, g, b, 1) }} />
      </UiEntity>
      <UiEntity
        uiTransform={{ width: 360, height: 30 }}
        uiText={{ value: !w.raised ? 'F: shooting mode' : isMobile() ? 'F: leave shooting mode' : `Shift: ${w.spec.scope ? 'scope' : 'aim'}    F: leave shooting mode`, fontSize: 16, color: WHITE, textAlign: 'middle-right' }}
      />
    </UiEntity>
  )
}

// Through a scope: black all round an eyepiece, with the reticle in the gun's colour. It flashes
// like the crosshair when a shot lands. Drawn under the rest of the HUD.
const BLACK = Color4.Black()
function scopeView() {
  const w = weaponHud()
  if (!w.spec || !w.scoped) return null
  const [r, g, b] = w.spec.color
  const fresh = w.hitAge < 0.18
  const color = !fresh ? Color4.create(r, g, b, 1) : w.hitZone === 'weak' ? RED : w.hitZone === 'hand' ? AMBER : Color4.White()
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%', flexDirection: 'row' }}>
      <UiEntity uiTransform={{ flexGrow: 1, height: '100%' }} uiBackground={{ color: BLACK }} />
      <UiEntity uiTransform={{ width: 1080, height: '100%', flexShrink: 0 }} uiBackground={{ textureMode: 'stretch', texture: { src: 'assets/textures/scope.png' }, color }} />
      <UiEntity uiTransform={{ flexGrow: 1, height: '100%' }} uiBackground={{ color: BLACK }} />
    </UiEntity>
  )
}

// Phones have no Shift to hold, so in shooting mode they get a button: tap to aim, tap again to stop.
function aimButton() {
  const w = weaponHud()
  if (!w.spec || !w.raised || !(isMobile() || WEAPON_HANDLING.aimButtonAlways)) return null
  const [r, g, b] = w.spec.color
  return (
    <UiEntity
      uiTransform={{ positionType: 'absolute', position: { right: 70, bottom: 300 }, width: 160, height: 160 }}
      uiBackground={{ color: w.aiming ? Color4.create(r, g, b, 0.85) : DIM }}
      uiText={{ value: 'AIM', fontSize: 32, color: w.aiming ? Color4.Black() : WHITE, textAlign: 'middle-center' }}
      onMouseDown={() => toggleAim()}
    />
  )
}

export const hud = () => (
  <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%' }}>
    {scopeView()}
    {healthBar()}
    {roundBanner()}
    {crosshair()}
    {gunPanel()}
    {aimButton()}
  </UiEntity>
)
