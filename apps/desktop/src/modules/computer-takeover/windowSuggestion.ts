import type { TakeoverWindow } from './types'

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()

export function suggestedWindow(goal: string, windows: TakeoverWindow[]) {
  const request = normalize(goal)
  const matches = windows.filter(window => {
    const title = normalize(window.title)
    const names = [title, ...title.split(/\s[-–—|]\s/u)]
    return names.some(name => name.trim().length >= 2 && request.includes(name.trim()))
  })
  return matches.length === 1 ? matches[0].windowId : ''
}
