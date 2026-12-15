import type { DeviceLinkClient, DeviceLinkRow } from '@yiyu/sync'
import type { RoutedAction } from './turnIntent'

type DeviceGoal = { action: RoutedAction; goal: string }
type Pending =
  | { kind: 'phone'; id?: string; goal: string }
  | { kind: 'device'; link: DeviceLinkClient; target: DeviceGoal }
  | { kind: 'query'; link: DeviceLinkClient; question: string; peer?: string }
  | { kind: 'file'; link: DeviceLinkClient; id: string; choices: NonNullable<DeviceLinkRow['choices']> }
  | { kind: 'receipt'; link: DeviceLinkClient; id: string }

type Active = Pending & { pairing?: string; expires: number }
type Lane = { active?: Active; timer?: ReturnType<typeof setTimeout> }
const lanes = new Map<boolean, Lane>()
const followUpMs = 15 * 60_000

// Keep the local selection tied to the same client and pairing keys. Heartbeat
// timestamps and transient online status must not invalidate a conversation.
function pairing(link?: DeviceLinkClient) {
  const view = link?.getSnapshot()
  return view && JSON.stringify([view.me, view.peers.filter(p => p.identity)
    .map(p => [p.id, p.identity?.publicKey] as const).sort(([a], [b]) => a.localeCompare(b))])
}

export function resetTurnHistory(local: boolean) {
  clearTimeout(lanes.get(local)?.timer)
  lanes.delete(local)
}

// One unfinished task per lane. Casual conversation and notification reads
// leave it untouched. Never put goals, receipt ids, paths or results in facts.
export function turnContext(local: boolean, link: DeviceLinkClient | undefined, signal: AbortSignal) {
  const keys = pairing(link)
  const old = lanes.get(local)?.active
  if (old && (old.expires <= Date.now() || old.kind !== 'phone' && (link !== old.link || old.pairing !== keys))) {
    resetTurnHistory(local)
  }
  const lane: Lane = lanes.get(local) ?? {}
  lanes.set(local, lane)
  let current = lane.active
  const valid = () => !signal.aborted && lane === lanes.get(local) && lane.active === current &&
    (!current || current.expires > Date.now()) && pairing(link) === keys
  const remember = (item: Pending) => {
    if (!valid()) return
    clearTimeout(lane.timer)
    lane.active = current = { ...item, pairing: item.kind === 'phone' ? undefined : keys, expires: Date.now() + followUpMs }
    lane.timer = setTimeout(() => resetTurnHistory(local), followUpMs)
  }
  const rememberRemote = (client: DeviceLinkClient, id: string, task: DeviceLinkRow) => {
    if (task.phase === 'waiting' && !task.continuedBy && task.choices?.length) {
      remember({ kind: 'file', link: client, id, choices: task.choices.map(({ label, id, detail }) => ({ label, id, detail })) })
    } else remember({ kind: 'receipt', link: client, id })
  }
  return { pending: current, valid, remember, rememberRemote }
}
