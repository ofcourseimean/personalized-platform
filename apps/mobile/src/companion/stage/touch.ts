import { clamp, type Direction, type PerformanceState } from './motion'

export function touch(
  canvas: HTMLCanvasElement,
  state: PerformanceState,
  actions: {
    controls: () => void
    chat: () => void
    captions: () => void
    close: () => void
  },
) {
  const points = new Map<number, Direction>()
  let origin = { x: 0, y: 0 }
  let pressed = 0,
    previous = 0,
    distance = 0,
    initialZoom = 0,
    stroke = 0
  let consumed = false,
    stroked = false
  const pinch = () => {
    const [a, b] = [...points.values()]
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
  const reaction = (event: PointerEvent, pet = false) => {
    const [cx, top, height] = (canvas.dataset.pose ?? '').split(',').map(Number)
    if (!height) return
    const x = (event.clientX - cx) / (height * 0.5625),
      y = (event.clientY - top) / height
    const head = Math.abs(x) < 0.155 && y >= 0 && y < 0.167
    const hair = Math.abs(x) < 0.36 && y > 0.045 && y < 0.34
    if (pet && !head && !hair) return
    if (!head && !hair && !(Math.abs(x) < (y < 0.51 ? 0.31 : 0.14) && y > 0.16 && y < 0.99)) {
      actions.captions()
      return
    }
    const now = performance.now()
    state.side = x < 0 ? -1 : 1
    state.reaction = head
      ? pet || now - previous < 1600
        ? 'exp_happy'
        : y < 0.095
          ? 'smile'
          : 'exp_wink'
      : hair
        ? 'shy'
        : 'smile'
    state.until = now + (pet ? 1400 : 1050)
    if (now - previous > 450) window.YiyuMobile?.stageTap?.()
    previous = now
    if (!state.motion || pet) return
    const ring = document.createElement('span')
    ring.className = 'rose-kiss'
    ring.style.left = event.clientX + 'px'
    ring.style.top = event.clientY + 'px'
    ring.textContent = '♡'
    canvas.parentElement?.append(ring)
    ring.onanimationend = () => ring.remove()
  }
  const track = (event: PointerEvent) => {
    state.touched = performance.now()
    const [cx, top, h] = (canvas.dataset.pose ?? '').split(',').map(Number)
    if (h)
      state.gaze = {
        x: clamp((event.clientX - cx) / (h * 0.23)),
        y: clamp((top + h * 0.11 - event.clientY) / (h * 0.25)),
      }
  }
  canvas.onpointerdown = (event) => {
    canvas.setPointerCapture(event.pointerId)
    points.set(event.pointerId, { x: event.clientX, y: event.clientY })
    clearTimeout(pressed)
    if (points.size > 1) {
      consumed = true
      distance = Math.max(1, pinch())
      initialZoom = state.zoom
      return
    }
    track(event)
    consumed = stroked = false
    stroke = 0
    origin = points.get(event.pointerId)!
    pressed = window.setTimeout(() => {
      consumed = true
      actions.controls()
    }, 580)
  }
  canvas.onpointermove = (event) => {
    const prior = points.get(event.pointerId)
    if (!prior) return
    points.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (points.size > 1) {
      state.zoom = Math.max(0.85, Math.min(2.65, (initialZoom * pinch()) / distance))
      return
    }
    if (consumed) return
    track(event)
    stroke += Math.abs(event.clientX - prior.x)
    if (stroke > 10 || Math.abs(event.clientY - origin.y) > 10) clearTimeout(pressed)
    if (stroke > 32) {
      const before = state.until
      reaction(event, true)
      stroke = 0
      stroked ||= state.until > before
    }
  }
  canvas.onpointercancel = canvas.onpointerup = (event) => {
    clearTimeout(pressed)
    if (!points.delete(event.pointerId)) return
    if (points.size === 0) state.gaze = undefined
    if (consumed || stroked || event.type === 'pointercancel') return
    const dy = event.clientY - origin.y,
      dx = event.clientX - origin.x
    if (Math.abs(dy) > 80 && Math.abs(dy) > Math.abs(dx) * 1.6) {
      if (dy < 0) actions.chat()
      else actions.close()
    } else if (Math.hypot(dx, dy) < 15) reaction(event)
  }
  return () => {
    clearTimeout(pressed)
    canvas.onpointerdown = canvas.onpointermove = canvas.onpointercancel = canvas.onpointerup = null
  }
}
