import type { CompanionVideoLibrary, CompanionVideoState, CompanionData } from '../../domain/models'
import { configuredClipsForState } from './companionVideoPlayback'
import type { CompanionDesktopSnapshot } from './companionDesktop'

export const showcaseKeys = {
  greeting: '1', nodding: '2', shy: '3', celebrating: '4', concerned: '5',
  listening: '6', speaking: '7', yawning: '8', sleepy: '9', idle: '0',
  clothes_adjust: 'Q', hands_behind_sway: 'W', hair_adjust: 'E', hands_clasped: 'R',
  lean_forward: 'T', playful_sway: 'Y', looking: 'U', stretching: 'I',
} satisfies Record<CompanionVideoState, string>

const actions = Object.keys(showcaseKeys) as CompanionVideoState[]

export function showcaseLibrary(source: CompanionDesktopSnapshot, desktop: CompanionData['desktop']) {
  const visual = source.visual.type === 'video' ? source.visual : {
    type: 'video' as const, videos: desktop.videoAssets ?? {}, clips: desktop.videoClips,
  }
  const library: CompanionVideoLibrary = {}
  for (const state of actions) {
    const clips = configuredClipsForState(visual, state).filter(id => source.assetMimeTypes[id] === 'video/webm')
    if (clips.length) library[state] = clips
  }
  return library
}

// The renderer loops only the base clip. Manual clips use the existing one-shot preview path.
export function showcaseSnapshot(source: CompanionDesktopSnapshot, library: CompanionVideoLibrary): CompanionDesktopSnapshot {
  const idle = library.idle?.[0]
  if (!idle) return source
  return {
    ...source, desktopVisible: true, desktopMode: 'interactive', pixelPetEnabled: false,
    action: 'idle', visual: { type: 'video', videos: { idle } }, showcase: library,
    previewVideoAssetIds: [...new Set([...source.previewVideoAssetIds, ...Object.values(library).flat()])],
  }
}

export function showcaseSelection(library: CompanionVideoLibrary, code: string, previous?: string) {
  const ids = actions.flatMap(state => library[state] ?? [])
  if (code === 'Space') return previous && ids.includes(previous) ? previous : ids[0]
  if (code === 'ArrowRight' || code === 'ArrowLeft') {
    const index = previous ? ids.indexOf(previous) : -1
    if (index < 0) return code === 'ArrowRight' ? ids[0] : ids.at(-1)
    return ids[(index + (code === 'ArrowRight' ? 1 : -1) + ids.length) % ids.length]
  }
  const key = code.replace(/^(Digit|Numpad|Key)/, '')
  const state = actions.find(action => showcaseKeys[action] === key)
  const group = state && library[state]
  if (!group?.length) return
  const index = previous ? group.indexOf(previous) : -1
  return group[(index + 1) % group.length]
}
