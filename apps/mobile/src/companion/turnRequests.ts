import type { DeviceLinkRow } from '@yiyu/sync'
import type { TurnIntent } from './turnIntent'
import type { TurnPlanInput } from '../model'

type Capability = Extract<TurnIntent, { mode: 'need_capability' }>['capability']

// Model requests are advisory. They cannot supply instructions to display,
// choose a peer, enable a setting, or dispatch a task.
export function capabilityReply(need: Capability, facts: TurnPlanInput): string {
  switch (need) {
    case 'goal': return '想让我具体做什么，最后要核对哪个结果？这次还没有执行。'
    case 'application': return '请告诉我在哪个应用里做什么，我会在操作前请你核对。'
    case 'phone_task': return facts.localPhone
      ? '可以使用本机代办。请说明目标应用和具体操作，之后还需要在手机上确认。'
      : '当前版本不能操作这台手机的应用。可以手动处理，或明确指定支持代办的配对设备。'
    case 'device': return facts.peers.length
      ? '请说明要在哪台设备上做什么，我还没有派发任务。'
      : '当前没有可用的配对设备。请先在设备联动完成配对。'
    case 'notifications': return facts.notificationsCount
      ? '请告诉我要查看哪个应用或什么关键词的已镜像通知。'
      : '近期没有可查的镜像通知。请在设备联动核对通知镜像是否开启及所选应用。'
    case 'file_choice': return facts.pending === 'file'
      ? '请直接回复上一条列表的序号或完整文件名。还没有取回文件。'
      : '这段会话没有待选文件。请先指定设备和要查找的文件。'
    case 'browser_query':
    case 'find_file': {
      const action = need === 'browser_query' ? '网页查询' : '文件查找'
      const peers = facts.peers.filter(peer => peer.actions.includes(need))
      if (!peers.length) return '当前没有支持' + action + '的配对设备。请先核对配对和目标设备上的授权。'
      return need === 'browser_query' ? '请说明用哪台设备、在哪个网站查什么。尚未打开网页。'
        : '请说明在哪台设备查找什么文件。尚未发出查找请求。'
    }
  }
}

type Choices = NonNullable<DeviceLinkRow['choices']>

// Keep the displayed order in this lane only. The planner sees positions in
// the user's own text, never the list, its receipt, paths, or opaque IDs.
export function fileReference(prompt: string, choices: Choices) {
  const literal = (label: string) => new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  const matches = choices.flatMap(({ label }, index) =>
    label && literal(label).test(prompt) ? [{ label, ordinal: index + 1 }] : [])
  const ambiguous = matches.length > 1
  const ordinal = matches[0]?.ordinal
  let masked = matches.sort((a, b) => b.label.length - a.label.length)
    .reduce((value, item) => value.replace(literal(item.label), ambiguous ? '[多项候选]' : '第' + ordinal + '份'), prompt)
  for (const { detail } of choices) {
    if (detail && detail.length >= 2) masked = masked.replace(literal(detail), '[候选目录]')
  }
  if (!matches.length && masked === prompt) return
  return { ambiguous, prompt: masked, ordinal }
}
