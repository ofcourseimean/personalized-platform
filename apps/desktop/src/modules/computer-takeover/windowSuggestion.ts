import type { TakeoverWindow } from './types'

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()

export function suggestedWindows(goal: string, windows: TakeoverWindow[]) {
  const request = normalize(goal)
  const candidates = new Map<string, { position: number; ids: Set<string> }>()
  for (const window of windows) {
    const title = normalize(window.title)
    const tokens = [title, ...title.split(/\s[-–—|]\s/u)]
    for (const raw of tokens) {
      const token = raw.trim()
      const position = token.length >= 2 ? request.indexOf(token) : -1
      if (position < 0) continue
      const match = candidates.get(token) ?? { position, ids: new Set<string>() }
      match.ids.add(window.windowId)
      candidates.set(token, match)
    }
  }
  return [...new Set([...candidates.values()].filter(item => item.ids.size === 1)
    .sort((left, right) => left.position - right.position).flatMap(item => [...item.ids]))]
}
