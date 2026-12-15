import { useLibraryStore } from '../../../state/useLibraryStore'
import { privateConversation, subscribeConversationPrivacy } from '../../companion/conversationPrivacy'
import type { BrowserTaskGoal } from '../taskGoal'

type Channel = 'main' | 'desktop'
type Pending = {
  channel: Channel
  goal: string
  origin: string
  epoch: number
  identity: string
  expires: number
  state: 'waiting' | 'ready' | 'delivering'
  resumeTask?: BrowserTaskGoal
}
const tasks = new Map<Channel, Pending>()
const timers = new Map<Channel, ReturnType<typeof setTimeout>>()
let unsubscribePrivacy: (() => void) | undefined
const receivers = new Map<Channel, (goal: string) => boolean>()
function identity() {
  const { data } = useLibraryStore.getState()
  return JSON.stringify([privateConversation(), data.companion.browser, data.companion.provider, data.settings.trust, data.companion.permissions])
}

export function cancelBrowserHandoff(channel?: Channel) {
  if (!channel) {
    for (const key of tasks.keys()) cancelBrowserHandoff(key)
    return
  }
  tasks.delete(channel)
  clearTimeout(timers.get(channel))
  timers.delete(channel)
  if (!tasks.size) {
    unsubscribePrivacy?.()
    unsubscribePrivacy = undefined
  }
}
function current(channel: Channel) {
  const task = tasks.get(channel)
  if (!task || task.expires > Date.now() && task.identity === identity()) return task
  cancelBrowserHandoff(channel)
}

/** One local continuation per window. No page content, credentials or browser references. */
export function armBrowserHandoff(channel: Channel, goal: string, origin: string, epoch: number, resumeTask?: BrowserTaskGoal) {
  cancelBrowserHandoff(channel)
  goal = goal.trim()
  // A trailing question mark is ordinary punctuation. URL parameters and
  // fragments, on the other hand, can carry credentials and must not be kept.
  if (!goal || goal.length > 1200 || /密码|password|Bearer\s|token\s*[:=]|[&#]|\?(?=\S)|https?:\/\/[^\s]*\?/iu.test(goal)) return
  // Login completion identifies a site, not the window. Avoid a second
  // dispatch from an older question about the same site.
  for (const task of tasks.values()) if (task.origin === origin) cancelBrowserHandoff(task.channel)
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !unsubscribePrivacy)
    unsubscribePrivacy = subscribeConversationPrivacy(() => cancelBrowserHandoff())
  tasks.set(channel, { channel, goal, origin, epoch, identity: identity(), expires: Date.now() + 300000,
    state: 'waiting', resumeTask: resumeTask && structuredClone(resumeTask) })
  timers.set(channel, setTimeout(() => cancelBrowserHandoff(channel), 300000))
}

export function receiveBrowserHandoff(channel: Channel, receive: (goal: string) => boolean) {
  receivers.set(channel, receive)
  const task = current(channel)
  if (task?.state === 'ready') deliver(task)
  return () => { if (receivers.get(channel) === receive) receivers.delete(channel) }
}
export function waitingBrowserHandoff() {
  return [...tasks.keys()].some(channel => current(channel)?.state === 'ready')
}
export function takeBrowserHandoffPlan(channel: Channel, goal: string) {
  const task = current(channel)
  if (task?.state !== 'delivering' || task.goal !== goal.trim()) return
  cancelBrowserHandoff(channel)
  return task.resumeTask
}
function deliver(task: Pending) {
  const receive = receivers.get(task.channel)
  if (!receive) return false
  task.state = 'delivering'
  const accepted = receive(task.goal) === true
  if ((!accepted || !task.resumeTask) && tasks.get(task.channel) === task) cancelBrowserHandoff(task.channel)
  return accepted
}
export function resumeAfterLogin(origin: unknown, epoch: number) {
  const match = [...tasks.values()].find(task => task.origin === origin && task.state === 'waiting')
  if (!match) return false
  const task = current(match.channel)
  if (!task) return false
  if (task.epoch !== epoch) { cancelBrowserHandoff(task.channel); return false }
  task.state = 'ready'
  return deliver(task)
}
