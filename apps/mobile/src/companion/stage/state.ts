import { useSyncExternalStore } from 'react'
import { salutation, type Mood } from './presentation'

const key = 'yiyu.mobile.appearance'
export const preferences = {
  get(name: string) {
    try {
      return localStorage.getItem(name)
    } catch {
      return null
    }
  },
  set(name: string, value: string) {
    try {
      localStorage.setItem(name, value)
    } catch {
      /* In-memory settings still work. */
    }
  },
}
type Stage = {
  enabled: boolean
  view: 'closed' | 'manual' | 'voice'
  mood: Mood
  caption: string
  turn: number
}
let state: Stage = {
  enabled: preferences.get(key) === 'rose',
  view: 'closed',
  mood: 'warm',
  caption: '',
  turn: 0,
}
const subscribers = new Set<() => void>()
const subscribe = (fn: () => void) => {
  subscribers.add(fn)
  return () => {
    subscribers.delete(fn)
  }
}
export function useStage() {
  return useSyncExternalStore(subscribe, () => state)
}
function change(patch: Partial<Stage>) {
  state = { ...state, ...patch }
  subscribers.forEach((fn) => fn())
}
export function chooseRose(on: boolean) {
  preferences.set(key, on ? 'rose' : 'classic')
  if (!on) dismiss()
  change({ enabled: on })
}
export function visit() {
  change({ view: 'manual', mood: 'warm', caption: '', turn: state.turn + 1 })
}
export function dismiss() {
  change({ view: 'closed', caption: '', turn: state.turn + 1 })
}
export function resetCaption() {
  if (state.view === 'voice') return dismiss()
  change({ caption: '', turn: state.turn + 1 })
}
export function beginSpeech(text: string) {
  const greeting = salutation(text)
  const turn = state.turn + 1
  change({ turn, caption: '', mood: 'warm' })
  const present = (mood?: Mood) => {
    if (state.turn !== turn) return
    const affect = greeting ?? mood
    if (!affect) {
      if (state.view === 'voice') dismiss()
      return
    }
    if (state.view === 'closed') {
      if (
        !state.enabled ||
        affect === 'bye' ||
        document.querySelector('dialog[open],[aria-modal="true"]')
      )
        return
      if (window.YiyuMobile?.offerStage?.() === false || document.hidden) return
    }
    change({ view: state.view === 'manual' ? 'manual' : 'voice', mood: affect })
  }
  if (greeting) present(greeting)
  return {
    present,
    caption(text: string) {
      if (state.turn === turn && state.view !== 'closed') change({ caption: text })
    },
  }
}
