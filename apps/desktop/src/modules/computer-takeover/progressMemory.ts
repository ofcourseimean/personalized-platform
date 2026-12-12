import type { TakeoverAction, TakeoverObservation } from './types'

function screenKey(screen: TakeoverObservation) {
  // Observation IDs change on each read. Compare visible state, never the lease.
  return JSON.stringify([screen.windowIndex, screen.windowTitle, screen.windowKind, screen.truncated,
    screen.controls.map(item => [item.automationId, item.name, item.controlType, item.selected,
      item.expanded, item.canFill, item.canInvoke, item.canScroll])])
}

/** Ephemeral per-run history. Never add filled text or UI identifiers to model history. */
export class ProgressMemory {
  private recent: string[] = []
  private previous?: { screen: string; operation: string; index: number }
  private repeats = 0
  private evidence = new Map<number, {id:string;quote:string}[]>()
  private nextId = 0
  private switches = new Set<string>()

  resolve(id:string, destination:number) {
    for (const [source,items] of this.evidence) {
      const fact = items.find(item => item.id === id)
      if (source !== destination && fact) return {source, text:fact.quote}
    }
    throw new Error('跨窗口引用不属于本次任务或已过期')
  }
  repeatedSwitch(from:number,to:number,quote?:string) {
    return this.switches.has(JSON.stringify([from,to,quote]))
  }

  context(last: string) {
    const history = this.recent.length ? '\n近期动作：' + this.recent.join(' → ') : ''
    const facts = this.evidence.size ? '\n可供跨窗口填写的本机引用：' + JSON.stringify(
      [...this.evidence].map(([source, items]) => ({ source, factIds: items.map(item => item.id) })),
    ) : ''
    return last + history + facts
  }
  switched(from: number, to: number, quote?: string) {
    this.switches.add(JSON.stringify([from,to,quote]))
    if (quote) {
      const facts = this.evidence.get(from) ?? []
      this.evidence.set(from, [...facts.filter(item => item.quote !== quote), {id:'fact-'+(++this.nextId), quote}].slice(-3))
    }
    this.record('切换到窗口 ' + to)
    this.previous = undefined
    this.repeats = 0
  }
  private record(label: string) { this.recent = [...this.recent, label].slice(-6) }

  dispatched(screen: TakeoverObservation, action: TakeoverAction) {
    this.switches.clear()
    this.previous = { screen: screenKey(screen), operation: action.operation,
      index: screen.controls.findIndex(item => item.id === action.elementId) }
    this.record('窗口 ' + (screen.windowIndex ?? 0) + ' ' + action.operation)
    this.repeats = 0
  }
  next(screen: TakeoverObservation, action: TakeoverAction) {
    if (!this.previous || this.previous.operation !== action.operation ||
      this.previous.index !== screen.controls.findIndex(item => item.id === action.elementId) ||
      this.previous.screen !== screenKey(screen)) return 'act'
    return ++this.repeats === 1 ? 'wait' : 'handoff'
  }
}

export function waitForWindowChange(signal: AbortSignal, duration = 750) {
  return new Promise<void>((resolve, reject) => {
    const cancel = () => { clearTimeout(timer); reject(new DOMException('已暂停', 'AbortError')) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve() }, duration)
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
  })
}
