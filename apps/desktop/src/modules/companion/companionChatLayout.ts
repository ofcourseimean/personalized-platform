import { PhysicalSize, PhysicalPosition } from '@tauri-apps/api/dpi'
import { availableMonitors, type Monitor, type Window as TauriWindow } from '@tauri-apps/api/window'
import type { ChatCharacter, ChatPresentation } from './chatPresentation'
import { chatPlacement } from './chatPlacement'

function nearestMonitor(monitors: Monitor[], x: number, y: number) {
  return monitors.reduce<Monitor | undefined>((nearest, monitor) => {
    if (!nearest) return monitor
    const distance = (candidate: Monitor) => {
      const area = candidate.workArea
      return Math.hypot(Math.max(area.position.x - x, 0, x - area.position.x - area.size.width), Math.max(area.position.y - y, 0, y - area.position.y - area.size.height))
    }
    return distance(monitor) < distance(nearest) ? monitor : nearest
  }, undefined)
}

let pendingLayout = Promise.resolve()
const sizeKey = 'yiyu.companion.chat-size.v1'
type Dimensions = { width: number; height: number }
export const minimumChatSize = { width: 290, height: 320 }
let previous: (Dimensions & { mode: ChatPresentation; scale: number }) | undefined

function preferredSize(): Dimensions | undefined {
  try {
    const size = JSON.parse(window.localStorage.getItem(sizeKey) ?? 'null')
    if (size?.width >= minimumChatSize.width && size?.height >= minimumChatSize.height && size.width <= 7680 && size.height <= 4320) {
      return { width: Math.round(size.width), height: Math.round(size.height) }
    }
  } catch { /* Invalid or unavailable preferences use the default. */ }
}

function rememberSize(size: Dimensions, scale: number) {
  const width = Math.round(size.width / scale), height = Math.round(size.height / scale)
  if (width < minimumChatSize.width || height < minimumChatSize.height) return
  try { window.localStorage.setItem(sizeKey, JSON.stringify({ width, height })) } catch { /* Optional preference. */ }
}

export function positionCompanionChat(portrait: TauriWindow, chat: TauriWindow, mode: ChatPresentation = 'full', character: ChatCharacter = 'pet') {
  const next = pendingLayout.catch(() => undefined).then(() => applyChatLayout(portrait, chat, mode, character))
  pendingLayout = next
  return next
}

async function applyChatLayout(portrait: TauriWindow, chat: TauriWindow, mode: ChatPresentation, character: ChatCharacter) {
  const [position, size, monitors, actual] = await Promise.all([portrait.outerPosition(), portrait.outerSize(), availableMonitors(), chat.outerSize()])
  const monitor = nearestMonitor(monitors, position.x + size.width / 2, position.y + size.height / 2)
  if (!monitor) return
  const area = monitor.workArea
  if (previous?.mode === 'full' && (actual.width !== previous.width || actual.height !== previous.height)) {
    rememberSize(actual, previous.scale)
  }
  const next = chatPlacement({ ...position, ...size }, { ...area.position, ...area.size }, monitor.scaleFactor, mode, character, preferredSize())
  // Physical sizing uses the target monitor, even before the native window crosses screens.
  if (mode !== previous?.mode) await chat.setResizable(mode === 'full')
  if (mode === 'full') {
    await chat.setMinSize(new PhysicalSize(Math.min(area.size.width, Math.round(minimumChatSize.width * monitor.scaleFactor)), Math.min(area.size.height, Math.round(minimumChatSize.height * monitor.scaleFactor))))
  } else if (!previous || previous.mode === 'full') await chat.setMinSize(null)
  await chat.setSize(new PhysicalSize(next.width, next.height))
  previous = { width: next.width, height: next.height, mode, scale: monitor.scaleFactor }
  await chat.setPosition(new PhysicalPosition(next.x, next.y))
}
