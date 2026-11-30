import ReactEcs, { ReactEcsRenderer, UiEntity, ScreenInsetArea, InteractableArea } from '@dcl/sdk/react-ecs'
import { Color4 } from '@dcl/sdk/math'
import { getPlayer } from '@dcl/sdk/players'
import { isMobile } from '@dcl/sdk/platform'
import { bossHealth, isBossDown, isHuntingMe, isOnTakenPiece, grabCountdown, GRAB_REACH_TIME, bossVictim, isSpinning, isInvulnerable, specialAttack, weakSpotsOnline, bossEvolution } from './boss'
import { sincePortal } from './respawn'
import { roundHud, escapedIds } from './round'
import { serverAlive } from './clock'
import { myId, scenePlayers } from './sync'
import { weaponHud, setTouchFire } from './weapons'
import { rampDistance } from './extraction'
import { isTopSealed, sinceTopSealBlocked, floorsTurning, sealedFrom } from './modules'
import { jumpPadHud, throwJumpPad } from './jumppad'
import { HUD, ROUND } from './config'

// ============================================================================================
// The HUD, as designed on the "Boss Fight HUD" canvas: smoked gunmetal panels with hairline edges
// and hazard-yellow corner ticks; red for the arm and danger, green for the way out, each gun in
// its own colour. Titles are set in Big Shoulders Display and numbers in JetBrains Mono, both in
// assets/fonts (if the engine cannot load them it falls back to its own sans and mono). The
// images are in assets/textures/hud, drawn by tools/hud_textures.py.
//
// Desktop, on a 1920 x 1080 virtual screen:
//   top centre    the arm's health and the clock (in the escape: ARM DESTROYED and the clock),
//                 centred whatever the shape of the screen
//   right         the subjects (everyone in the fight and what is happening to them), and under
//                 them the objective with its checklist. The left is left to Decentraland's own UI
//   bottom centre a hint
//   centre        the crosshair, the hit marker and the damage number
//   bottom right  the gun: name, mode, heat, keys
//   full screen   the lab countdown, the waking server, the hunted warning, the result
// Phones (or HUD.mobileLayout) get a compact version with FIRE, AIM and shooting-mode buttons,
// keeping clear of Decentraland's own joystick and buttons in the bottom corners.
//
// The side panels sit inside the area Decentraland leaves free (InteractableArea), so they never
// cover its minimap or chat; the crosshair, the scope and the red edges use the whole screen.
// ============================================================================================

// The HUD is laid out for a 1920 x 1080 screen (phones: a phone-shaped 2400 x 1080). It is
// drawn on a virtual screen HUD_SCALE times bigger, which shows all of it at 1 / HUD_SCALE of the
// size: everything pinned to an edge stays at its edge, and the full-screen pages (the lab, the
// results, the warnings) are laid out on a 1920 x 1080 stage kept in the middle (stage()).
// Phones: the SDK swaps any 16:9 size for its own 1600 x 720, which would draw the phone layout
// half as big again as it was laid out for, so phones get their own shape, which it leaves alone.
// The renderer reads these every frame, and whether this is a phone is only known a moment after
// the scene starts, so they are worked out as read.
const HUD_SCALE = 4 / 3 // drawn at 75%
const SCREEN = {
  get virtualWidth() {
    return Math.round((isMobile() ? 2400 : 1920) * HUD_SCALE)
  },
  get virtualHeight() {
    return Math.round(1080 * HUD_SCALE)
  }
}

export function setupUi() {
  ReactEcsRenderer.setUiRenderer(hud, SCREEN)
}

// ------------------------------------------------------------------ palette and type
const rgba = (hex: string, a = 1) => Color4.create(parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255, a)
const INK = rgba('#EEF2F4')
const SOFT = rgba('#C9D0D6')
const MUTED = rgba('#8E99A3')
const PANEL = rgba('#0C1015', 0.8)
const EDGE = rgba('#FFFFFF', 0.14)
const TRACK = rgba('#FFFFFF', 0.12)
const HAZARD = rgba('#F0B21F')
const RED = rgba('#FF4A33')
const RED_SOFT = rgba('#FF9A8A')
const PALE_RED = rgba('#FFC2B8')
const GREEN = rgba('#3DFF7A')
const AMBER = rgba('#FF8C1A')
const PAD_COLOR = rgba('#33FFD9')
const BLACKISH = rgba('#120403')
const CLEAR = Color4.create(0, 0, 0, 0)

const DISPLAY = 'assets/fonts/BigShouldersDisplay-Black.ttf'
const MONO = 'assets/fonts/JetBrainsMono-Bold.ttf'
const TEX = 'assets/textures/hud/'

type Align = 'middle-left' | 'middle-center' | 'middle-right' | 'top-left' | 'top-center'
type TextOpts = { font?: 'display' | 'mono' | 'body'; align?: Align; w?: number; h?: number }

/** One line of text. Display and mono fall back to the engine's own sans and mono if their font files cannot be loaded. */
function T(value: string, size: number, color: Color4, o: TextOpts = {}) {
  const font = o.font ?? 'body'
  return (
    <UiEntity
      uiTransform={{ width: o.w ?? 'auto', height: o.h ?? Math.round(size * 1.25), flexShrink: 0 }}
      uiText={{
        value,
        fontSize: size,
        color,
        textAlign: o.align ?? 'middle-left',
        font: font === 'mono' ? 'monospace' : 'sans-serif',
        ...(font === 'display' ? { fontSrc: DISPLAY } : font === 'mono' ? { fontSrc: MONO } : {})
      }}
    />
  )
}

/** A hazard-style corner tick on a panel. */
function Tick(corner: 'tl' | 'tr' | 'bl' | 'br', color: Color4, size = 14) {
  const top = corner[0] === 't'
  const left = corner[1] === 'l'
  return (
    <UiEntity
      uiTransform={{
        positionType: 'absolute',
        position: { ...(top ? { top: -1 } : { bottom: -1 }), ...(left ? { left: -1 } : { right: -1 }) },
        width: size,
        height: size,
        borderWidth: { top: top ? 3 : 0, bottom: top ? 0 : 3, left: left ? 3 : 0, right: left ? 0 : 3 },
        borderColor: color
      }}
    />
  )
}

/** A key cap and what it does. */
function Key(key: string, what: string, size = 15) {
  return (
    <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center', margin: { right: 18 } }}>
      <UiEntity uiTransform={{ padding: { left: 8, right: 8 }, height: size + 12, borderWidth: 1, borderColor: rgba('#FFFFFF', 0.35), alignItems: 'center', margin: { right: 8 } }}>
        {T(key, size - 2, INK, { font: 'mono' })}
      </UiEntity>
      {T(what, size, SOFT)}
    </UiEntity>
  )
}

/** A status chip: filled, or outlined. */
function Chip(text: string, color: Color4, filled: boolean, size = 12) {
  return (
    <UiEntity
      uiTransform={{ padding: { left: 8, right: 8, top: 2, bottom: 2 }, borderWidth: filled ? 0 : 1, borderColor: filled ? CLEAR : color, flexShrink: 0 }}
      uiBackground={{ color: filled ? color : CLEAR }}
    >
      {T(text, size, filled ? BLACKISH : color, { font: 'mono' })}
    </UiEntity>
  )
}

/** Segments across a bar: `on` of `n` lit. */
function Segments(n: number, on: number, color: Color4, w: number, h: number, gap = 3, off = TRACK) {
  const cell = (w - gap * (n - 1)) / n
  const cells = []
  for (let i = 0; i < n; i++) cells.push(<UiEntity key={i} uiTransform={{ width: cell, height: h, margin: { right: i < n - 1 ? gap : 0 } }} uiBackground={{ color: i < on ? color : off }} />)
  return <UiEntity uiTransform={{ flexDirection: 'row', width: w, height: h }}>{cells}</UiEntity>
}

const LAYER = { positionType: 'absolute' as const, position: { top: 0, left: 0 }, width: '100%' as const, height: '100%' as const }

function full(children: any) {
  return <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%' }}>{children}</UiEntity>
}

/**
 * A full-screen page laid out on a 1920 x 1080 stage (2400 wide on phones), in the middle of the
 * screen. The first `back` children are its backdrop (shade, vignette, frame, hazard bars): those
 * cover the whole screen.
 */
function stage(children: any, back = 0) {
  const all = Array.isArray(children) ? children : [children]
  return full([
    ...all.slice(0, back),
    <UiEntity key="stage" uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%', justifyContent: 'center', alignItems: 'center' }}>
      <UiEntity uiTransform={{ width: isMobile() ? 2400 : 1920, height: 1080 }}>{all.slice(back)}</UiEntity>
    </UiEntity>
  ])
}

/** Seconds as m:ss. */
function clock(seconds: number) {
  const s = Math.max(0, Math.ceil(seconds))
  return `${Math.floor(s / 60)}:${s % 60 < 10 ? '0' : ''}${s % 60}`
}

// ------------------------------------------------------------------ the people in the fight
/** A four-digit subject number for a player, the same every time (from their address). */
function subjectNumber(id: string) {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 9973
  return String(h).padStart(4, '0')
}

const names = new Map<string, string>()
function nameOf(id: string) {
  if (id === myId()) return 'You'
  let n = names.get(id)
  if (!n) {
    n = getPlayer({ userId: id })?.name || `${id.slice(0, 6)}…${id.slice(-4)}`
    if (n && !n.startsWith('0x')) names.set(id, n)
  }
  return n.length > 18 ? n.slice(0, 17) + '…' : n
}

type Status = { text: string; color: Color4; filled: boolean }
function subjects(phase: string) {
  const out = new Set(escapedIds())
  const victim = bossVictim()
  const me = myId()
  const list = scenePlayers().map((p) => {
    let s: Status = { text: 'FIGHTING', color: SOFT, filled: false }
    if (out.has(p.id)) s = { text: phase === 'won' || phase === 'lost' ? 'EXTRACTED' : 'ABOARD', color: GREEN, filled: true }
    else if (phase === 'escape') s = { text: 'ON THE WALL', color: RED_SOFT, filled: false }
    else if (phase === 'won' || phase === 'lost') s = { text: 'LEFT BEHIND', color: RED_SOFT, filled: false }
    else if (victim && victim === p.id) s = { text: 'HUNTED', color: RED, filled: true }
    return { id: p.id, me: p.id === me, status: s }
  })
  list.sort((a, b) => (a.me ? -1 : b.me ? 1 : a.id < b.id ? -1 : 1))
  return list
}

// ------------------------------------------------------------------ state the HUD keeps itself
let lagShare = 1 // the health bar's pale trail, catching up with the real health
let lastFrame = Date.now()
let armTime = 0 // seconds the arm took to destroy, remembered for the result
function tick() {
  const now = Date.now()
  const dt = Math.min(0.1, (now - lastFrame) / 1000)
  lastFrame = now
  const { hp, max } = bossHealth()
  const share = Math.max(0, Math.min(1, hp / max))
  lagShare = share > lagShare ? share : Math.max(share, lagShare - dt * 0.35)
  const r = roundHud()
  if (r.phase === 'escape') armTime = r.time
  if (r.phase === 'countdown') armTime = 0
  return share
}

// ================================================================== desktop
function armPanel(share: number) {
  const round = roundHud()
  const escaping = round.phase === 'escape' || round.phase === 'won'
  const hunted = isHuntingMe()
  const late = round.left <= 30
  const counting = round.phase === 'fight' || round.phase === 'escape'
  const players = Math.max(1, scenePlayers().length)
  return (
    <UiEntity uiTransform={{ width: 900, margin: { top: 34 }, flexDirection: 'column', alignItems: 'center' }}>
      {escaping ? (
        <UiEntity uiTransform={{ width: 900, height: 58, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: rgba('#3DFF7A', 0.45) }} uiBackground={{ color: PANEL }}>
          {T('CONTAINMENT ARM DESTROYED', 32, GREEN, { font: 'display', align: 'middle-center', w: 900 })}
        </UiEntity>
      ) : (
        <UiEntity uiTransform={{ width: 900, flexDirection: 'column' }}>
          <UiEntity uiTransform={{ width: 900, height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
              {T('CONTAINMENT ARM', 34, INK, { font: 'display', w: 290 })}
              {round.phase === 'fight' ? (isSpinning() ? Chip('OVERLOAD', HAZARD, true, 14) : hunted ? Chip('LOCKED ON YOU', RED, true, 14) : T('HUNTING', 14, RED_SOFT, { font: 'mono', w: 120 })) : null}
              {round.phase === 'fight' && bossEvolution().stage >= 2 && bossEvolution().armour > 0.01 ? <UiEntity uiTransform={{ margin: { left: 8 } }}>{Chip(`ARMOUR ${Math.round(bossEvolution().armour * 100)}%`, AMBER, false, 14)}</UiEntity> : null}
            </UiEntity>
            {T(`${weakSpotsOnline().on}/${weakSpotsOnline().of} WEAK SPOTS · ${players} SUBJECT${players === 1 ? '' : 'S'}`, 15, SOFT, { font: 'mono', align: 'middle-right', w: 420 })}
          </UiEntity>
          <UiEntity uiTransform={{ width: 900, height: 26, margin: { top: 8 }, padding: 4, borderWidth: 1, borderColor: rgba('#FFFFFF', 0.22) }} uiBackground={{ color: PANEL }}>
            <UiEntity uiTransform={{ positionType: 'absolute', position: { left: 4, top: 4 }, width: Math.round(890 * lagShare), height: 16 }} uiBackground={{ color: PALE_RED }} />
            <UiEntity uiTransform={{ positionType: 'absolute', position: { left: 4, top: 4 }, width: Math.round(890 * share), height: 16 }} uiBackground={{ color: share > 0.3 ? RED : AMBER }} />
            <UiEntity uiTransform={{ positionType: 'absolute', position: { left: 298, top: 0 }, width: 2, height: 24 }} uiBackground={{ color: rgba('#0B0E12', 0.9) }} />
            <UiEntity uiTransform={{ positionType: 'absolute', position: { left: 598, top: 0 }, width: 2, height: 24 }} uiBackground={{ color: rgba('#0B0E12', 0.9) }} />
          </UiEntity>
        </UiEntity>
      )}
      {counting ? (
        <UiEntity
          uiTransform={{ margin: { top: 12 }, padding: { left: 32, right: 32, top: 6, bottom: 8 }, flexDirection: 'column', alignItems: 'center', borderWidth: 1, borderColor: late ? rgba('#FF4A33', 0.7) : EDGE }}
          uiBackground={{ color: late ? rgba('#280603', 0.82) : PANEL }}
        >
          {Tick('tl', late ? RED : HAZARD, 12)}
          {Tick('tr', late ? RED : HAZARD, 12)}
          {T(clock(round.left), late ? 64 : 52, late ? RED : INK, { font: 'mono', align: 'middle-center', w: 220 })}
          {T(round.phase === 'escape' ? 'UNTIL THE DROPSHIP LEAVES' : 'UNTIL CONTAINMENT', 12, late ? RED_SOFT : MUTED, { font: 'mono', align: 'middle-center', w: 260 })}
        </UiEntity>
      ) : null}
    </UiEntity>
  )
}

function objectivePanel() {
  const round = roundHud()
  const w = weaponHud()
  if (round.phase === 'escape') {
    const d = rampDistance()
    return (
      <UiEntity uiTransform={{ width: 420, margin: { top: 16 }, padding: { left: 24, right: 24, top: 22, bottom: 20 }, flexDirection: 'column', borderWidth: 1, borderColor: EDGE }} uiBackground={{ color: PANEL }}>
        {Tick('tr', GREEN)}
        <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
          <UiEntity uiTransform={{ width: 10, height: 10, margin: { right: 10 } }} uiBackground={{ color: GREEN }} />
          {T('OBJECTIVE', 14, SOFT, { font: 'mono' })}
        </UiEntity>
        {round.escaped
          ? T('EXTRACTED', 46, GREEN, { font: 'display', h: 54 })
          : <UiEntity uiTransform={{ width: 372, height: 92 }} uiText={{ value: 'GET ABOARD THE DROPSHIP', fontSize: 44, color: INK, textAlign: 'top-left', fontSrc: DISPLAY, textWrap: 'wrap' }} />}
        <UiEntity
          uiTransform={{ width: 372, height: 52, margin: { top: 6 } }}
          uiText={{ value: round.escaped ? 'Waiting for the others to get aboard.' : `Top of the wall, above the lab. Up the ramp and into the cabin.${d !== undefined ? `  ${Math.round(d)} M` : ''}`, fontSize: 18, color: SOFT, textAlign: 'top-left', textWrap: 'wrap' }}
        />
        <UiEntity uiTransform={{ width: 372, height: 1, margin: { top: 10, bottom: 10 } }} uiBackground={{ color: TRACK }} />
        <UiEntity uiTransform={{ width: 372, flexDirection: 'row', justifyContent: 'space-between' }}>
          {T('ABOARD', 14, SOFT, { font: 'mono' })}
          {T(`${round.escapedCount} OF ${round.escapedOf}`, 14, GREEN, { font: 'mono', align: 'middle-right' })}
        </UiEntity>
        <UiEntity uiTransform={{ margin: { top: 6 } }}>{Segments(Math.max(1, round.escapedOf), round.escapedCount, GREEN, 372, 14, 6)}</UiEntity>
      </UiEntity>
    )
  }
  const armed = !!w.spec
  const steps = [
    { text: 'Find a weapon', done: armed, active: !armed },
    { text: 'Destroy the arm', done: false, active: armed },
    { text: 'Escape on the dropship at the top', done: false, active: false }
  ]
  return (
    <UiEntity uiTransform={{ width: 420, margin: { top: 16 }, padding: { left: 24, right: 24, top: 22, bottom: 20 }, flexDirection: 'column', borderWidth: 1, borderColor: EDGE }} uiBackground={{ color: PANEL }}>
      {Tick('tr', HAZARD)}
      <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
        <UiEntity uiTransform={{ width: 10, height: 10, margin: { right: 10 } }} uiBackground={{ color: HAZARD }} />
        {T('OBJECTIVE', 14, SOFT, { font: 'mono' })}
      </UiEntity>
      {T(armed ? 'DESTROY THE ARM' : 'FIND A WEAPON', 46, INK, { font: 'display', h: 56 })}
      <UiEntity
        uiTransform={{ width: 372, height: 52 }}
        uiText={{ value: armed ? 'Weak spots glow red. Hit them while the hand reaches for someone.' : 'Guns float on the catwalks. Run through one to take it.', fontSize: 18, color: SOFT, textAlign: 'top-left', textWrap: 'wrap' }}
      />
      <UiEntity uiTransform={{ width: 372, height: 1, margin: { top: 8, bottom: 8 } }} uiBackground={{ color: TRACK }} />
      {steps.map((s, i) => (
        <UiEntity key={i} uiTransform={{ flexDirection: 'row', alignItems: 'center', height: 30 }}>
          <UiEntity uiTransform={{ width: 18, height: 18, margin: { right: 12 }, borderWidth: 2, borderColor: s.active ? HAZARD : s.done ? MUTED : rgba('#5B6570'), alignItems: 'center', justifyContent: 'center' }}>
            {s.active || s.done ? <UiEntity uiTransform={{ width: 8, height: 8 }} uiBackground={{ color: s.active ? HAZARD : MUTED }} /> : null}
          </UiEntity>
          {T(s.text, 17, s.active ? HAZARD : MUTED, { w: 300 })}
        </UiEntity>
      ))}
    </UiEntity>
  )
}

function subjectsPanel() {
  const round = roundHud()
  const list = subjects(round.phase).slice(0, 6)
  if (!list.length) return null
  return (
    <UiEntity uiTransform={{ width: 420, padding: { left: 24, right: 24, top: 16, bottom: 14 }, flexDirection: 'column', borderWidth: 1, borderColor: EDGE }} uiBackground={{ color: PANEL }}>
      {Tick('tr', HAZARD)}
      <UiEntity uiTransform={{ width: 372, flexDirection: 'row', justifyContent: 'space-between', margin: { bottom: 6 } }}>
        {T('SUBJECTS', 14, SOFT, { font: 'mono' })}
        {T(String(scenePlayers().length), 14, SOFT, { font: 'mono', align: 'middle-right' })}
      </UiEntity>
      {list.map((p) => (
        <UiEntity key={p.id} uiTransform={{ width: 372, height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <UiEntity uiTransform={{ flexDirection: 'column' }}>
            {T(nameOf(p.id), 18, INK, { w: 240, h: 24 })}
            {T(`SUBJECT ${subjectNumber(p.id)}`, 12, MUTED, { font: 'mono', w: 240, h: 16 })}
          </UiEntity>
          {Chip(p.status.text, p.status.color, p.status.filled)}
        </UiEntity>
      ))}
    </UiEntity>
  )
}

function gunPanel(compact = false) {
  const w = weaponHud()
  if (!w.spec) {
    return (
      <UiEntity uiTransform={{ positionType: 'absolute', position: { right: 48, bottom: 44 }, width: 440, padding: { left: 22, right: 22, top: 16, bottom: 16 }, flexDirection: 'column', borderWidth: 1, borderColor: EDGE }} uiBackground={{ color: PANEL }}>
        {T('UNARMED', 12, MUTED, { font: 'mono' })}
        {T('Find a weapon on the catwalks. Run through one to take it.', 17, SOFT, { w: 396 })}
      </UiEntity>
    )
  }
  const [r, g, b] = w.spec.color
  const gun = Color4.create(r, g, b, 1)
  const kind = w.spec.model.split('gun_')[1]?.split('.')[0] ?? 'rifle'
  const label = !w.raised ? 'LOWERED' : w.locked ? 'OVERHEATED · COOLING' : w.reload > 0 ? 'RELOADING' : w.spec.mode === 'beam' && w.ramp > 1.05 ? `BEAM ×${w.ramp.toFixed(1)}` : `${w.spec.mode.toUpperCase()} · ${w.spec.damage * (w.spec.pellets || 1)} DMG`
  const labelColor = !w.raised ? MUTED : w.locked ? AMBER : gun
  // the launcher has no heat: its bar fills as it reloads instead, and once it overheats, empties as it cools
  const counted = !!w.spec.overheat
  const heatCells = w.locked && counted ? Math.round(Math.min(1, w.heat) * 20) : w.spec.mode === 'rocket' ? Math.round((1 - w.reload) * 20) : Math.round(Math.min(1, w.heat) * 20)
  // one more rocket would overheat it
  const nearlyHot = counted && !w.locked && w.hot >= (w.spec.overheat?.shots ?? 99) - 1
  if (compact || !w.raised) {
    return (
      <UiEntity uiTransform={{ positionType: 'absolute', position: { right: 48, bottom: 44 }, width: 440, height: 80, padding: { left: 22, right: 22 }, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderWidth: 1, borderColor: EDGE }} uiBackground={{ color: PANEL }}>
        <UiEntity uiTransform={{ flexDirection: 'column' }}>
          {T(label, 12, labelColor, { font: 'mono' })}
          {T(w.spec.name.toUpperCase(), 34, SOFT, { font: 'display', h: 38 })}
        </UiEntity>
        {!w.raised ? T('RUNNING · SLOW DOWN TO SHOOT', 12, MUTED, { font: 'mono', w: 190, align: 'middle-right' }) : null}
      </UiEntity>
    )
  }
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { right: 48, bottom: 44 }, width: 440, padding: { left: 22, right: 22, top: 18, bottom: 18 }, flexDirection: 'column', borderWidth: 1, borderColor: EDGE }} uiBackground={{ color: PANEL }}>
      {Tick('br', w.locked ? AMBER : gun)}
      <UiEntity uiTransform={{ width: 396, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <UiEntity uiTransform={{ flexDirection: 'column' }}>
          {T(label, 12, labelColor, { font: 'mono', w: 230 })}
          {T(w.spec.name.toUpperCase(), 40, INK, { font: 'display', h: 44, w: 230 })}
        </UiEntity>
        <UiEntity uiTransform={{ width: 150, height: 52 }} uiBackground={{ texture: { src: `${TEX}gun_${kind}.png` }, textureMode: 'stretch', color: gun }} />
      </UiEntity>
      <UiEntity uiTransform={{ width: 396, flexDirection: 'row', justifyContent: 'space-between', margin: { top: 10 } }}>
        {T(w.spec.mode === 'rocket' ? (w.locked ? 'COOLING' : nearlyHot ? 'RELOAD · NEXT SHOT OVERHEATS' : 'RELOAD') : 'HEAT', 12, w.locked || nearlyHot ? AMBER : MUTED, { font: 'mono', w: 300 })}
        {T(w.locked && counted ? `${w.lockLeft.toFixed(1)} S` : w.spec.mode === 'rocket' ? (w.reload > 0 ? `${(w.reload * w.spec.interval).toFixed(1)} S` : 'READY') : `${Math.round(Math.min(1, w.heat) * 100)}%`, 12, w.locked ? AMBER : MUTED, { font: 'mono', align: 'middle-right' })}
      </UiEntity>
      <UiEntity uiTransform={{ margin: { top: 4 } }}>{Segments(20, w.locked && !counted ? 20 : heatCells, w.locked ? AMBER : gun, 396, 12, 3, TRACK)}</UiEntity>
      <UiEntity uiTransform={{ flexDirection: 'row', margin: { top: 12 } }}>
        {Key('CLICK', 'Fire')}
      </UiEntity>
    </UiEntity>
  )
}

/** Jump pads in hand, over the gun panel: a pip for each, the next one filling up, and the key. */
function padPanel() {
  const p = jumpPadHud()
  const pips = []
  for (let i = 0; i < p.max; i++) {
    const fill = i < p.charges ? 1 : i === p.charges ? p.refill : 0
    pips.push(
      <UiEntity key={`p${i}`} uiTransform={{ width: 44, height: 14, margin: { right: 8 } }} uiBackground={{ color: TRACK }}>
        <UiEntity uiTransform={{ width: Math.round(44 * fill), height: 14 }} uiBackground={{ color: fill >= 1 ? PAD_COLOR : rgba('#33FFD9', 0.4) }} />
      </UiEntity>
    )
  }
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { right: 48, bottom: 290 }, width: 440, height: 62, padding: { left: 22, right: 22 }, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderWidth: 1, borderColor: EDGE }} uiBackground={{ color: PANEL }}>
      <UiEntity uiTransform={{ flexDirection: 'row', alignItems: 'center' }}>
        {T('JUMP PAD', 22, p.charges > 0 ? PAD_COLOR : MUTED, { font: 'display', w: 130 })}
        {pips}
      </UiEntity>
      {p.nowhere ? T('NO FLOOR THERE', 13, AMBER, { font: 'mono', align: 'middle-right', w: 150 }) : Key('F', 'Throw')}
    </UiEntity>
  )
}

function crosshair(scale = 1, mobile = false) {
  const w = weaponHud()
  if (!w.spec || !w.raised || w.scoped) return null // through a scope the reticle is the crosshair
  const fresh = w.hitAge < 0.18
  const showNumber = w.hitAge < 0.8
  const zone = w.hitImmune ? MUTED : w.hitZone === 'weak' ? RED : w.hitZone === 'hand' ? AMBER : INK
  const gap = (w.aiming ? 6 : 12) * scale
  const len = 20 * scale
  const th = Math.max(2, Math.round(4 * scale))
  const box = 2 * (gap + len)
  return full(
    <UiEntity uiTransform={{ width: '100%', height: '100%', justifyContent: 'center', alignItems: 'center' }}>
      <UiEntity uiTransform={{ width: box, height: box }}>
        <UiEntity uiTransform={{ positionType: 'absolute', position: { left: box / 2 - th / 2, top: 0 }, width: th, height: len }} uiBackground={{ color: INK }} />
        <UiEntity uiTransform={{ positionType: 'absolute', position: { left: box / 2 - th / 2, bottom: 0 }, width: th, height: len }} uiBackground={{ color: INK }} />
        <UiEntity uiTransform={{ positionType: 'absolute', position: { top: box / 2 - th / 2, left: 0 }, width: len, height: th }} uiBackground={{ color: INK }} />
        <UiEntity uiTransform={{ positionType: 'absolute', position: { top: box / 2 - th / 2, right: 0 }, width: len, height: th }} uiBackground={{ color: INK }} />
        <UiEntity uiTransform={{ positionType: 'absolute', position: { top: box / 2 - 3 * scale, left: box / 2 - 3 * scale }, width: 6 * scale, height: 6 * scale }} uiBackground={{ color: fresh ? zone : RED }} />
        {fresh ? (
          <UiEntity uiTransform={{ positionType: 'absolute', position: { top: box / 2 - 32 * scale, left: box / 2 - 32 * scale }, width: 64 * scale, height: 64 * scale }} uiBackground={{ texture: { src: `${TEX}hit.png` }, textureMode: 'stretch', color: zone }} />
        ) : null}
        {showNumber ? (
          <UiEntity uiTransform={{ positionType: 'absolute', position: { left: box + 10 * scale, top: -30 * scale }, flexDirection: 'column' }}>
            {T(w.hitImmune ? 'IMMUNE' : `-${Math.round(w.hitDamage)}`, 44 * scale, zone, { font: 'display', w: 200 * scale })}
            {w.hitImmune ? T('OVERLOADING', 13 * scale, MUTED, { font: 'mono', w: 200 * scale }) : w.hitZone === 'weak' ? T('WEAK SPOT', 13 * scale, RED_SOFT, { font: 'mono', w: 200 * scale }) : null}
          </UiEntity>
        ) : null}
        {w.scopeBlocked ? (
          <UiEntity uiTransform={{ positionType: 'absolute', position: { left: box / 2 - 300, top: box + 14 }, width: 600 }}>
            {T('STAND STILL TO SCOPE', mobile ? 30 : 16, AMBER, { font: 'mono', w: 600, align: 'middle-center' })}
          </UiEntity>
        ) : null}
      </UiEntity>
    </UiEntity>
  )
}

function huntedOverlay(mobile: boolean) {
  const left = grabCountdown()
  if (left === undefined) return null
  const k = Math.max(0, Math.min(16, Math.round((left / GRAB_REACH_TIME) * 16)))
  const ring = mobile ? 150 : 200
  const piece = isOnTakenPiece() // it is after the platform under them, not them
  return stage([
    <UiEntity key="v" uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%' }} uiBackground={{ texture: { src: `${TEX}vignette.png` }, textureMode: 'stretch' }} />,
    <UiEntity key="f" uiTransform={{ positionType: 'absolute', position: { top: 22, left: 22, right: 22, bottom: 22 }, borderWidth: 3, borderColor: rgba('#FF4A33', 0.85) }} />,
    <UiEntity key="m" uiTransform={{ positionType: 'absolute', position: { top: mobile ? 200 : 250, left: 0 }, width: '100%', flexDirection: 'column', alignItems: 'center' }}>
      {T(piece ? 'THE HAND IS TAKING YOUR PLATFORM' : 'THE HAND IS REACHING FOR YOU', mobile ? 30 : 18, RED_SOFT, { font: 'mono', align: 'middle-center', w: 1200 })}
      {T('MOVE', mobile ? 150 : 120, RED, { font: 'display', align: 'middle-center', w: 1200, h: mobile ? 170 : 130 })}
    </UiEntity>,
    <UiEntity key="r" uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%', justifyContent: 'center', alignItems: 'center' }}>
      <UiEntity uiTransform={{ width: ring, height: ring }} uiBackground={{ texture: { src: `${TEX}ring_${String(k).padStart(2, '0')}.png` }, textureMode: 'stretch', color: RED }} />
    </UiEntity>,
    <UiEntity key="t" uiTransform={{ positionType: 'absolute', position: { top: mobile ? 700 : 660, left: 0 }, width: '100%', justifyContent: 'center' }}>
      {T(piece ? (left > 0 ? `GRAB IN ${left.toFixed(1)} S · GET OFF IT` : 'IT GOES IN THE PORTAL · JUMP CLEAR') : left > 0 ? `GRAB IN ${left.toFixed(1)} S · GET OUT OF THE LIGHT` : 'GRABBED', mobile ? 30 : 16, PALE_RED, { font: 'mono', align: 'middle-center', w: 1200 })}
    </UiEntity>
  ], 2)
}

function hazardBar(top: boolean) {
  const tiles = 1920 / 14
  return (
    <UiEntity
      uiTransform={{ positionType: 'absolute', position: top ? { top: 0, left: 0 } : { bottom: 0, left: 0 }, width: '100%', height: 14 }}
      uiBackground={{ color: HAZARD, texture: { src: `${TEX}hazard.png`, wrapMode: 'repeat' }, textureMode: 'stretch', uvs: [0, 0, 0, 1, tiles, 1, tiles, 0] }}
    />
  )
}

function briefCard(n: string, title: string, body: string, color: Color4, mobile: boolean) {
  const w = mobile ? 520 : 444
  return (
    <UiEntity uiTransform={{ width: w, padding: mobile ? 22 : { left: 28, right: 28, top: 26, bottom: 26 }, margin: { left: 12, right: 12 }, flexDirection: 'column', borderWidth: 1, borderColor: EDGE }} uiBackground={{ color: rgba('#0C1015', 0.86) }}>
      {Tick('tl', color)}
      {T(n, mobile ? 24 : 16, MUTED, { font: 'mono' })}
      {T(title, mobile ? 52 : 44, INK, { font: 'display', h: mobile ? 60 : 52, w: w - 56 })}
      {mobile ? null : <UiEntity uiTransform={{ width: w - 56, height: 56 }} uiText={{ value: body, fontSize: 18, color: SOFT, textAlign: 'top-left', textWrap: 'wrap' }} />}
    </UiEntity>
  )
}

/** Big warnings across the middle: the arm's special attack, and coming back through the portal. */
function alerts(mobile: boolean) {
  const round = roundHud()
  if (round.phase !== 'fight' && round.phase !== 'escape') return null
  if (isHuntingMe()) return null // MOVE says enough
  const lines =
    isSpinning() || floorsTurning()
      ? {
          over: isInvulnerable() ? 'THE ARM IS OVERLOADING · IT CANNOT BE HURT' : isSpinning() ? 'THE ARM IS OVERLOADING' : 'HOLD ON',
          big: specialAttack() === 'shuffle' ? 'THE WALL IS SHIFTING' : 'THE FLOORS ARE TURNING',
          color: HAZARD
        }
      : sincePortal() < 4
        ? { over: 'THE PORTAL TOOK YOUR GUN', big: 'BACK TO THE LAB', color: rgba('#9D80FF') }
        : round.phase === 'fight' && bossEvolution().since < 4 && bossEvolution().stage >= 1
          ? bossEvolution().stage >= 2
            ? { over: 'IT HAS HEALED ITSELF · FLOORS UP TO 15 ARE OPEN', big: 'THE ARM REPAIRS ITSELF', color: AMBER }
            : { over: 'A SECOND ARM TEARS OUT OF THE TURRET · FLOORS UP TO 11 ARE OPEN', big: 'THE ARM IS EVOLVING', color: RED }
          : isTopSealed() && sinceTopSealBlocked() < 2.5
            ? { over: (sealedFrom() ?? 0) >= 17 ? 'THE TOP DECK OPENS WHEN THE ARM IS DESTROYED' : 'HIGHER FLOORS OPEN AS THE ARM WEAKENS', big: 'SEALED', color: RED }
            : undefined
  if (!lines) return null
  return stage(
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: mobile ? 200 : 250, left: 0 }, width: '100%', flexDirection: 'column', alignItems: 'center' }}>
      {T(lines.over, mobile ? 30 : 18, lines.color, { font: 'mono', align: 'middle-center', w: 1400 })}
      {T(lines.big, mobile ? 110 : 90, lines.color, { font: 'display', align: 'middle-center', w: 1800, h: mobile ? 124 : 100 })}
    </UiEntity>
  )
}

/** In the lab: the door countdown, the briefing and the keys. Also STAND BY and WAKING THE SERVER. */
function labScreen(mobile: boolean) {
  const awake = serverAlive()
  const round = roundHud()
  if (awake && round.phase !== 'countdown') return null
  const opensIn = round.opensIn
  const lit = opensIn === undefined ? 0 : Math.max(0, Math.min(8, Math.ceil((opensIn / ROUND.countdown) * 8)))
  const big = !awake ? 'WAKING THE SERVER' : opensIn === undefined ? 'STAND BY' : String(Math.ceil(opensIn))
  const over = !awake ? 'THE LAB IS POWERING UP' : 'BLAST DOOR OPENS IN'
  return stage([
    <UiEntity key="s" uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%' }} uiBackground={{ color: rgba('#06090D', 0.62) }} />,
    <UiEntity key="h1" uiTransform={LAYER}>{hazardBar(true)}</UiEntity>,
    <UiEntity key="h2" uiTransform={LAYER}>{hazardBar(false)}</UiEntity>,
    <UiEntity key="c" uiTransform={{ positionType: 'absolute', position: { top: mobile ? 70 : 110, left: 0 }, width: '100%', flexDirection: 'column', alignItems: 'center' }}>
      {T(over, mobile ? 30 : 18, HAZARD, { font: 'mono', align: 'middle-center', w: 1400 })}
      {T(big, opensIn === undefined || !awake ? (mobile ? 110 : 110) : mobile ? 240 : 260, INK, { font: 'display', align: 'middle-center', w: 1600, h: opensIn === undefined || !awake ? 140 : mobile ? 250 : 270 })}
      {awake && opensIn !== undefined ? Segments(8, lit, HAZARD, 420, 10, 8) : T('This can take about 15 seconds.', mobile ? 30 : 22, SOFT, { align: 'middle-center', w: 900 })}
    </UiEntity>,
    <UiEntity key="b" uiTransform={{ positionType: 'absolute', position: { top: mobile ? 520 : 560, left: 0 }, width: '100%', flexDirection: 'row', justifyContent: 'center' }}>
      {briefCard('01', 'FIND A WEAPON', 'Five guns float on the catwalks. Run through one to take it.', HAZARD, mobile)}
      {briefCard('02', 'DESTROY THE ARM', 'Shoot its glowing weak spots. Keep moving: if it catches you, it throws you into the portal.', RED, mobile)}
      {briefCard('03', 'ESCAPE', `Climb to the top of the wall and get aboard the dropship. You have ${Math.round(ROUND.fightTime / 60)} minutes.`, GREEN, mobile)}
    </UiEntity>,
    mobile ? null : (
      <UiEntity key="k" uiTransform={{ positionType: 'absolute', position: { top: 880, left: 0 }, width: '100%', flexDirection: 'row', justifyContent: 'center' }}>
        {Key('CLICK', 'Fire', 18)}
        {Key('F', 'Jump pad', 18)}
      </UiEntity>
    )
  ], 3)
}

/** The end of a round: EXTRACTED, LEFT BEHIND or SUBJECT CONTAINED, the times, who got out. */
function resultScreen(mobile: boolean) {
  const round = roundHud()
  if (round.phase !== 'won' && round.phase !== 'lost') return null
  const won = round.phase === 'won' && round.escaped
  const title = won ? 'EXTRACTED' : round.phase === 'won' ? 'LEFT BEHIND' : 'SUBJECT CONTAINED'
  const line = won ? 'You made it aboard. Containment lost.' : round.phase === 'won' ? `Time ran out. ${round.escapedCount} of ${round.escapedOf} escaped without you.` : 'Time ran out. The arm keeps the lab.'
  const color = won ? GREEN : RED
  const me = myId()
  const stat = (label: string, value: string, c: Color4 = INK) => (
    <UiEntity uiTransform={{ width: mobile ? 480 : 386, padding: { left: 26, right: 26, top: 20, bottom: 20 }, margin: { left: 10, right: 10 }, flexDirection: 'column', borderWidth: 1, borderColor: c === GREEN ? rgba('#3DFF7A', 0.5) : EDGE }} uiBackground={{ color: rgba('#0C1015', 0.85) }}>
      {T(label, mobile ? 22 : 13, MUTED, { font: 'mono' })}
      {T(value, mobile ? 64 : 48, c, { font: 'mono', h: mobile ? 76 : 58 })}
    </UiEntity>
  )
  const people = subjects(round.phase).slice(0, 8)
  return stage([
    <UiEntity key="s" uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%' }} uiBackground={{ color: won ? rgba('#040A07', 0.78) : rgba('#140504', 0.78) }} />,
    <UiEntity key="t" uiTransform={{ positionType: 'absolute', position: { top: mobile ? 60 : 96, left: 0 }, width: '100%', flexDirection: 'column', alignItems: 'center' }}>
      {T(`SUBJECT ${me ? subjectNumber(me) : '----'} · ROUND RESULT`, mobile ? 26 : 18, color, { font: 'mono', align: 'middle-center', w: 1400 })}
      {T(title, mobile ? (title.length > 12 ? 160 : 190) : title.length > 12 ? 150 : 180, color, { font: 'display', align: 'middle-center', w: 1800, h: mobile ? 200 : 190 })}
      {T(line, mobile ? 34 : 24, SOFT, { align: 'middle-center', w: 1400 })}
    </UiEntity>,
    <UiEntity key="st" uiTransform={{ positionType: 'absolute', position: { top: mobile ? 470 : 430, left: 0 }, width: '100%', flexDirection: 'row', justifyContent: 'center' }}>
      {armTime > 0 ? stat('ARM DESTROYED IN', clock(armTime)) : stat('ARM', 'STANDING', RED)}
      {stat('ROUND TIME', clock(round.time))}
      {stat('ESCAPED', `${round.escapedCount} OF ${round.escapedOf}`, round.escapedCount > 0 ? GREEN : RED)}
    </UiEntity>,
    mobile ? null : (
      <UiEntity key="p" uiTransform={{ positionType: 'absolute', position: { top: 590, left: 0 }, width: '100%', flexDirection: 'row', justifyContent: 'center' }}>
        <UiEntity uiTransform={{ width: 1198, padding: { left: 26, right: 26, top: 14, bottom: 14 }, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', borderWidth: 1, borderColor: EDGE }} uiBackground={{ color: rgba('#0C1015', 0.85) }}>
          {people.map((p) => (
            <UiEntity key={p.id} uiTransform={{ width: 545, height: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              {T(nameOf(p.id), 19, INK, { w: 360 })}
              {T(p.status.text, 13, p.status.color, { font: 'mono', align: 'middle-right', w: 180 })}
            </UiEntity>
          ))}
        </UiEntity>
      </UiEntity>
    ),
    <UiEntity key="n" uiTransform={{ positionType: 'absolute', position: { top: mobile ? 760 : 760, left: 0 }, width: '100%', flexDirection: 'row', justifyContent: 'center', alignItems: 'center' }}>
      {T('NEXT ROUND IN', mobile ? 26 : 16, MUTED, { font: 'mono', w: mobile ? 260 : 170 })}
      {T(String(Math.ceil(round.nextIn)), mobile ? 34 : 22, INK, { font: 'mono', w: 60, align: 'middle-center' })}
      <UiEntity uiTransform={{ width: 260, height: 6, margin: { left: 10 } }} uiBackground={{ color: TRACK }}>
        <UiEntity uiTransform={{ width: Math.round(260 * Math.max(0, Math.min(1, round.nextIn / (round.phase === 'lost' ? ROUND.lostShow : ROUND.celebrate)))), height: 6 }} uiBackground={{ color: INK }} />
      </UiEntity>
    </UiEntity>
  ], 1)
}

function tipPanel() {
  const round = roundHud()
  if (round.phase !== 'fight' || isHuntingMe() || !weaponHud().spec) return null
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { left: 0, bottom: 44 }, width: '100%', justifyContent: 'center' }}>
      <UiEntity uiTransform={{ padding: { left: 18, right: 18, top: 12, bottom: 12 }, flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: rgba('#FFFFFF', 0.12) }} uiBackground={{ color: rgba('#0C1015', 0.7) }}>
        <UiEntity uiTransform={{ width: 10, height: 10, margin: { right: 12 } }} uiBackground={{ color: HAZARD }} />
        {T('Shooting the arm draws its attention.', 17, SOFT, { w: 330 })}
      </UiEntity>
    </UiEntity>
  )
}

// Through a scope: black all round an eyepiece, with the reticle in the gun's colour. It flashes
// when a shot lands. Drawn under the rest of the HUD.
function scopeView() {
  const w = weaponHud()
  if (!w.spec || !w.scoped) return null
  const [r, g, b] = w.spec.color
  const fresh = w.hitAge < 0.18
  const color = !fresh ? Color4.create(r, g, b, 1) : w.hitZone === 'weak' ? RED : w.hitZone === 'hand' ? AMBER : Color4.White()
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%', flexDirection: 'row' }}>
      <UiEntity uiTransform={{ flexGrow: 1, height: '100%' }} uiBackground={{ color: Color4.Black() }} />
      <UiEntity uiTransform={{ width: 1080, height: '100%', flexShrink: 0 }} uiBackground={{ textureMode: 'stretch', texture: { src: 'assets/textures/scope.png' }, color }} />
      <UiEntity uiTransform={{ flexGrow: 1, height: '100%' }} uiBackground={{ color: Color4.Black() }} />
    </UiEntity>
  )
}

function desktop() {
  const share = tick()
  const round = roundHud()
  const inLab = !serverAlive() || round.phase === 'countdown'
  const over = round.phase === 'won' || round.phase === 'lost'
  return full([
    <UiEntity key="scope" uiTransform={LAYER}>{scopeView()}</UiEntity>,
    <UiEntity key="hunt" uiTransform={LAYER}>{huntedOverlay(false)}</UiEntity>,
    <UiEntity key="alert" uiTransform={LAYER}>{alerts(false)}</UiEntity>,
    <UiEntity key="cross" uiTransform={LAYER}>{crosshair()}</UiEntity>,
    inLab || over ? null : <UiEntity key="arm" uiTransform={{ ...LAYER, flexDirection: 'column', alignItems: 'center' }}>{armPanel(share)}</UiEntity>,
    inLab || over ? null : (
      <InteractableArea key="side">
        <UiEntity uiTransform={{ positionType: 'absolute', position: { right: 48, top: 40 }, width: 420, flexDirection: 'column' }}>
          {subjectsPanel()}
          {objectivePanel()}
        </UiEntity>
        {tipPanel()}
        {padPanel()}
        {gunPanel()}
      </InteractableArea>
    ),
    <UiEntity key="lab" uiTransform={LAYER}>{labScreen(false)}</UiEntity>,
    <UiEntity key="result" uiTransform={LAYER}>{resultScreen(false)}</UiEntity>
  ])
}

// ================================================================== phones
// Laid out on the same 1920 x 1080 virtual screen, at about 2.3 times the size of the phone
// design, so everything is big enough to read and to tap. The bottom corners are left to
// Decentraland's joystick (left) and buttons (right).
function touchButton(label: string, size: number, color: Color4, lit: boolean, down: () => void, up?: () => void, aria?: string) {
  return (
    <UiEntity
      uiTransform={{ width: size, height: size, borderRadius: size / 2, borderWidth: 4, borderColor: color, alignItems: 'center', justifyContent: 'center', margin: { left: 24 } }}
      uiBackground={{ color: lit ? Color4.create(color.r, color.g, color.b, 0.4) : rgba('#0C1015', 0.75) }}
      onMouseDown={down}
      onMouseUp={up}
    >
      {T(label || aria || '', size > 180 ? 54 : 30, INK, { font: size > 180 ? 'display' : 'mono', align: 'middle-center', w: size })}
    </UiEntity>
  )
}

function mobileHud() {
  const share = tick()
  const round = roundHud()
  const w = weaponHud()
  const inLab = !serverAlive() || round.phase === 'countdown'
  const over = round.phase === 'won' || round.phase === 'lost'
  const escaping = round.phase === 'escape'
  const late = round.left <= 30
  const hunted = subjects(round.phase).filter((p) => p.status.text === 'HUNTED').length
  const gun = w.spec ? Color4.create(w.spec.color[0], w.spec.color[1], w.spec.color[2], 1) : INK
  const top = !inLab && !over
  return full([
    <UiEntity key="scope" uiTransform={LAYER}>{scopeView()}</UiEntity>,
    <UiEntity key="hunt" uiTransform={LAYER}>{huntedOverlay(true)}</UiEntity>,
    <UiEntity key="alert" uiTransform={LAYER}>{alerts(true)}</UiEntity>,
    <UiEntity key="cross" uiTransform={LAYER}>{crosshair(0.8, true)}</UiEntity>,
    top ? (
      <ScreenInsetArea key="safe">
        {/* objective, top right under the subjects (the top left is Decentraland's profile and chat buttons) */}
        <UiEntity uiTransform={{ positionType: 'absolute', position: { right: 30, top: 110 }, padding: { left: 26, right: 26, top: 14, bottom: 14 }, flexDirection: 'column', alignItems: 'flex-end', borderWidth: 2, borderColor: escaping ? rgba('#3DFF7A', 0.5) : EDGE }} uiBackground={{ color: PANEL }}>
          {T(escaping ? (round.escaped ? 'ABOARD · EXTRACTED' : 'GET ABOARD THE DROPSHIP') : w.spec ? 'DESTROY THE ARM' : 'FIND A WEAPON', 40, escaping ? GREEN : INK, { font: 'display', h: 48, align: 'middle-right' })}
          {escaping ? <UiEntity uiTransform={{ margin: { top: 10 } }}>{Segments(Math.max(1, round.escapedOf), round.escapedCount, GREEN, 420, 18, 8)}</UiEntity> : null}
          {escaping ? T(`${round.escapedCount} OF ${round.escapedOf} ABOARD`, 24, SOFT, { font: 'mono', align: 'middle-right' }) : null}
        </UiEntity>
        {/* the arm and the clock, top centre */}
        <UiEntity uiTransform={{ positionType: 'absolute', position: { left: 0, top: 22 }, width: '100%', flexDirection: 'column', alignItems: 'center' }}>
          {escaping ? (
            <UiEntity uiTransform={{ padding: { left: 40, right: 40, top: 6, bottom: 10 }, flexDirection: 'column', alignItems: 'center', borderWidth: 2, borderColor: rgba('#FF4A33', 0.7) }} uiBackground={{ color: rgba('#280603', 0.85) }}>
              {T(clock(round.left), 80, late ? RED : INK, { font: 'mono', align: 'middle-center', w: 300, h: 92 })}
              {T('UNTIL THE DROPSHIP LEAVES', 22, RED_SOFT, { font: 'mono', align: 'middle-center', w: 520 })}
            </UiEntity>
          ) : (
            <UiEntity uiTransform={{ width: 800, flexDirection: 'column' }}>
              <UiEntity uiTransform={{ width: 800, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                {T('CONTAINMENT ARM', 40, INK, { font: 'display', h: 48 })}
                {T(clock(round.left), 44, late ? RED : INK, { font: 'mono', align: 'middle-right', h: 48 })}
              </UiEntity>
              <UiEntity uiTransform={{ width: 800, height: 30, padding: 4, borderWidth: 2, borderColor: rgba('#FFFFFF', 0.24) }} uiBackground={{ color: PANEL }}>
                <UiEntity uiTransform={{ positionType: 'absolute', position: { left: 4, top: 4 }, width: Math.round(788 * lagShare), height: 18 }} uiBackground={{ color: PALE_RED }} />
                <UiEntity uiTransform={{ positionType: 'absolute', position: { left: 4, top: 4 }, width: Math.round(788 * share), height: 18 }} uiBackground={{ color: share > 0.3 ? RED : AMBER }} />
              </UiEntity>
              <UiEntity uiTransform={{ width: 800, margin: { top: 8 }, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                {T(`${weakSpotsOnline().on}/${weakSpotsOnline().of} WEAK SPOTS${bossEvolution().stage >= 2 && bossEvolution().armour > 0.01 ? ` · ARMOUR ${Math.round(bossEvolution().armour * 100)}%` : ''}`, 24, SOFT, { font: 'mono', w: 520 })}
                {round.phase === 'fight' && isSpinning() ? Chip('OVERLOAD', HAZARD, true, 22) : round.phase === 'fight' && isHuntingMe() ? Chip('LOCKED ON YOU', RED, true, 22) : null}
              </UiEntity>
            </UiEntity>
          )}
        </UiEntity>
        {/* subjects chip, top right */}
        <UiEntity uiTransform={{ positionType: 'absolute', position: { right: 30, top: 24 }, padding: { left: 24, right: 24, top: 16, bottom: 16 }, flexDirection: 'row', alignItems: 'center', borderWidth: 2, borderColor: EDGE }} uiBackground={{ color: PANEL }}>
          {T(escaping ? 'ARM DESTROYED' : `${scenePlayers().length} SUBJECT${scenePlayers().length === 1 ? '' : 'S'}`, 30, escaping ? GREEN : SOFT, { font: escaping ? 'display' : 'mono' })}
          {!escaping && hunted ? <UiEntity uiTransform={{ margin: { left: 14 } }}>{Chip(`${hunted} HUNTED`, RED, true, 24)}</UiEntity> : null}
        </UiEntity>
        {/* the gun strip, bottom centre, between the joystick and the buttons */}
        <UiEntity uiTransform={{ positionType: 'absolute', position: { left: 0, bottom: 40 }, width: '100%', flexDirection: 'row', justifyContent: 'center' }}>
        {w.spec ? (
          <UiEntity uiTransform={{ width: 860, padding: { left: 28, right: 28, top: 16, bottom: 18 }, flexDirection: 'column', borderWidth: 2, borderColor: EDGE }} uiBackground={{ color: PANEL }}>
            <UiEntity uiTransform={{ width: 804, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              {T(w.spec.name.toUpperCase(), 46, w.raised ? INK : SOFT, { font: 'display', h: 54 })}
              {T(!w.raised ? 'LOWERED' : w.locked ? (w.lockLeft > 0 ? `OVERHEATED ${w.lockLeft.toFixed(1)} S` : 'OVERHEATED') : w.reload > 0 ? `RELOADING ${(w.reload * w.spec.interval).toFixed(1)} S` : w.spec.mode === 'rocket' ? 'READY' : `HEAT ${Math.round(Math.min(1, w.heat) * 100)}%`, 24, w.locked ? AMBER : w.raised ? gun : MUTED, { font: 'mono', align: 'middle-right' })}
            </UiEntity>
            <UiEntity uiTransform={{ width: 804, height: 12, margin: { top: 8 } }} uiBackground={{ color: TRACK }}>
              <UiEntity uiTransform={{ width: Math.round(804 * Math.min(1, w.locked && !w.spec.overheat ? 1 : w.heat)), height: 12 }} uiBackground={{ color: w.locked ? AMBER : gun }} />
            </UiEntity>
          </UiEntity>
        ) : (
          <UiEntity uiTransform={{ width: 860, padding: 24, borderWidth: 2, borderColor: EDGE }} uiBackground={{ color: PANEL }}>
            {T('Unarmed: run through a glowing gun on the catwalks', 30, SOFT, { w: 800 })}
          </UiEntity>
        )}
        </UiEntity>
        {/* our buttons: above Decentraland's own, on the right */}
        {/* PAD: throws a jump pad (always there, armed or not), left of FIRE */}
        <UiEntity uiTransform={{ positionType: 'absolute', position: { right: 330, bottom: 540 }, flexDirection: 'row', alignItems: 'center' }}>
          {jumpPadHud().nowhere ? T('NO FLOOR THERE', 24, AMBER, { font: 'mono', w: 260, align: 'middle-right' }) : null}
          <UiEntity uiTransform={{ margin: { right: 14 } }}>{T(`${jumpPadHud().charges}`, 34, PAD_COLOR, { font: 'mono', w: 30, align: 'middle-right' })}</UiEntity>
          {touchButton('PAD', 130, PAD_COLOR, false, () => throwJumpPad())}
        </UiEntity>
        {w.spec && w.raised ? (
          <UiEntity uiTransform={{ positionType: 'absolute', position: { right: 60, bottom: 540 }, flexDirection: 'row', alignItems: 'flex-end' }}>
            {touchButton('FIRE', 220, gun, false, () => setTouchFire(true), () => setTouchFire(false))}
          </UiEntity>
        ) : null}
      </ScreenInsetArea>
    ) : null,
    <UiEntity key="lab" uiTransform={LAYER}>{labScreen(true)}</UiEntity>,
    <UiEntity key="result" uiTransform={LAYER}>{resultScreen(true)}</UiEntity>
  ])
}

export const hud = () => (isMobile() || HUD.mobileLayout ? mobileHud() : desktop())
