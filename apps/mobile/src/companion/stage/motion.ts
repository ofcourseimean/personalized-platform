import type { Mood } from './presentation'
import type { VoicePhase } from '../figurine'

type Player = {
  view: { zoom: number; x: number; y: number }
  update(seconds: number): void
  draw(): void
  dispose(): void
  stop(): void
  lookAt(x: number, y: number): void
  expression(id: string | null): void
  setParameter(id: string, value: number): void
  wind(x: number, y: number): void
  lipSync(level: number): void
}
export type Direction = { x: number; y: number }
export type PerformanceState = {
  phase: VoicePhase
  mood: Mood
  touched: number
  motion: boolean
  zoom: number
  gaze?: Direction
  face?: Direction
  tilt: Direction
  reaction: string
  until: number
  side: number
  mouth: number
  sampled: number
}
export const clamp = (n: number, limit = 1) => Math.min(limit, Math.max(-limit, n))
const expressions: Record<Mood, string> = {
  warm: 'smile',
  joy: 'exp_happy',
  gentle: 'shy',
  sleepy: 'sleepy',
  bye: 'smile',
}

export function startMotion(
  canvas: HTMLCanvasElement,
  state: PerformanceState,
  ready: (ok: boolean) => void,
) {
  let ended = false,
    frame = 0,
    last = 0,
    elapsed = 0
  let previousHeight = 0,
    previousWidth = 0,
    previousZoom = 0
  let player: Player | undefined
  let expression: string | null = null
  let x = 0,
    y = 0,
    roll = 0,
    drift = 0,
    mouth = 0
  let zoom = state.zoom
  const root = canvas.parentElement!
  const failure = () => {
    cancelAnimationFrame(frame)
    if (!ended) ready(false)
  }
  const tick = (now: number) => {
    if (ended || !player) return
    frame = requestAnimationFrame(tick)
    const rest = now - state.touched
    const speaking = state.phase === 'speaking'
    const quiet = !state.motion || (!speaking && !state.gaze && !state.face && rest > 22000)
    if (document.hidden || now - last < (quiet ? 80 : 31)) return
    const dt = Math.min((now - last) / 1000, 0.1)
    last = now
    elapsed += dt
    const t = elapsed,
      ease = 1 - Math.exp(-dt * 6)
    const reaction = now < state.until ? state.reaction : ''
    const thinking = state.phase === 'thinking'
    const moving = state.motion ? 1 : 0
    const idle = { x: 0.1 * Math.sin(t * 0.84) * moving, y: thinking ? 0.3 : 0.05 }
    const target = state.gaze ?? state.face ?? idle
    x += (target.x - x) * ease
    y += (target.y - y) * ease
    const lean = reaction ? state.side * 6 : thinking ? -4 : state.phase === 'listening' ? 3 : 0
    roll += (lean + moving * (state.tilt.x * 4 + Math.sin(t * 1.36) * 1.6) - roll) * ease
    drift += (state.tilt.x * moving - drift) * ease
    zoom += (state.zoom - zoom) * ease
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    const height = Math.min(h, (w * 1024) / 576) * zoom
    const pan = drift * 6 + Math.sin(0.15 * t) * moving * 2
    const top = Math.max(h * 0.065, (h - height) / 2) + state.tilt.y * moving * 5
    player.view.zoom = zoom
    player.view.x = pan
    player.view.y = top + (height - h) / 2
    root.style.setProperty('--pan', (-pan * 1.6).toFixed(1) + 'px')
    root.style.setProperty('--feet', Math.round(top + height) + 'px')
    if (w !== previousWidth || h !== previousHeight || Math.abs(zoom - previousZoom) > 0.002) {
      previousWidth = w
      previousHeight = h
      previousZoom = zoom
      canvas.dataset.pose = [w / 2, top, height].join(',')
    }
    const next =
      reaction ||
      (speaking
        ? state.mood === 'gentle'
          ? null
          : 'smile'
        : thinking
          ? null
          : rest > 60000
            ? 'sleepy'
            : rest < 2800
              ? expressions[state.mood]
              : null)
    if (next !== expression) player.expression((expression = next))
    // The playback clock sends an RMS sample approximately every 50 ms.
    const level = !speaking
      ? 0
      : now - state.sampled < 250
        ? state.mouth
        : 0.22 + 0.14 * Math.sin(19 * t) + 0.07 * Math.cos(34 * t)
    mouth += (level - mouth) * (1 - Math.exp(-dt * 19))
    player.lipSync(mouth)
    player.lookAt(x, y)
    player.setParameter('ParamAngleZ', roll)
    player.setParameter('ParamBodyAngleX', 4 * x + drift * 3)
    player.setParameter('ParamBodyAngleZ', roll * 0.42)
    player.setParameter('ParamArmLSwing', moving * Math.sin(1.5 * t) * 0.16)
    player.setParameter('ParamArmRSwing', moving * Math.sin(1.5 * t + 0.8) * 0.13)
    player.wind(
      moving * (drift * 0.55 + Math.sin(t * 1.7) * 0.13 + (reaction ? state.side * 0.75 : 0)),
      0,
    )
    try {
      player.update(dt)
      player.draw()
    } catch {
      failure()
    }
  }

  canvas.addEventListener('webglcontextlost', failure)
  const base = new URL('./rose/', document.baseURI).href
  void import(/* @vite-ignore */ base + 'p2l.js')
    .then(async (runtime) => {
      if (ended) return
      const rig: Player = await runtime.P2LPlayer.create(
        canvas,
        base + 'p2l_runtime.wasm',
        base + 'layout.p2lrt',
      )
      rig.stop()
      if (ended) {
        rig.dispose()
        return
      }
      player = rig
      ready(true)
      tick(performance.now())
    })
    .catch(failure)
  return () => {
    ended = true
    cancelAnimationFrame(frame)
    canvas.removeEventListener('webglcontextlost', failure)
    player?.dispose()
  }
}
