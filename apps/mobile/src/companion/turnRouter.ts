import type { DeviceLinkClient, DeviceLinkRow } from '@yiyu/sync'
import { requestLinkPlan } from '../model'
import type { MobileNative } from '../native'
import { mentionsOtherDevice } from './phoneTaskIntent'
import { isExecutableTurn, mentionsOrdinal } from './turnIntent'
import { capabilityReply, fileReference } from './turnRequests'
import { resetTurnHistory, turnContext } from './turnContext'
export { resetTurnHistory }

type Pending = NonNullable<ReturnType<typeof turnContext>['pending']>
export type HandledTurn = { reply: string; spoken?: string }
const normalized = (text: string) => text.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}]/gu, '')
const ownPhone = /(?:在|用|让|这部|这台)(?:这台|这部|当前|本机|我这部)?(?:手机|本机)(?:上|里|来|[^，。！？]{0,6}(?:去|帮|为))/u

function mention(content: string, name: string) {
  const value = normalized(name)
  return value.length >= 2 && normalized(content).includes(value)
}

function phoneResult(pending: Extract<Pending, { kind: 'phone' }>, native?: MobileNative): HandledTurn {
  try {
    const state = JSON.parse(pending.id ? native?.phoneTaskReceipt?.(pending.id) ?? '{}' : '{}') as { phase?: string; text?: string }
    if (typeof state.text === 'string' && state.text.length <= 550) {
      return { reply: state.text, spoken: state.phase === 'completed' ? '手机代办已核对到结果，请在对话中查看。' : '当前状态已经更新，可以在手机上查看。' }
    }
  } catch { /* The native process can be restarted while a task is under way. */ }
  return { reply: '手机代办暂时没有本轮回执。请查看手机代办页。' }
}

function presentRemote(outcome: { task: DeviceLinkRow; file?: DeviceLinkRow }, peerName: string): HandledTurn {
  const { task, file } = outcome
  const reply = [task.answer || (task.phase === 'completed' ? `「${peerName}」已完成任务。`
    : task.phase === 'submitted' ? `「${peerName}」已交给系统处理。` : '暂时没有确认任务完成，请在设备联动查看。')]
  if (task.choices?.length && !task.continuedBy && task.phase === 'waiting') {
    reply.push('请核对文件：\n' + task.choices.map((item, index) => `${index + 1}. ${item.label}${item.detail ? '（'+item.detail+'）' : ''}`).join('\n') + '\n回复序号或完整文件名即可续选。')
  }
  if (file?.payload.type === 'file' && file.transfer === 'verified' && file.savedPath) {
    reply.push(`「${file.payload.name}」已保存，可在设备联动中打开。`)
  }
  const spoken = task.choices?.length && task.phase === 'waiting' ? '请核对候选文件并告诉我序号。'
    : task.phase === 'completed' ? '跨端任务已确认，请在对话中查看结果。'
      : task.phase === 'submitted' ? '请求已交给目标设备处理。' : '当前回执已更新，请在对话中查看。'
  return { reply: reply.join('\n'), spoken }
}

export async function routeTurn(options: {
  prompt: string
  history: string[]
  local: boolean
  signal: AbortSignal
  native?: MobileNative
  link?: DeviceLinkClient
  notifications: readonly DeviceLinkRow[]
  present?: (mood?: import('./stage/presentation').Mood) => void
  beforePhone?: () => void
}): Promise<HandledTurn | undefined> {
  const { prompt, history, local, signal, native, link, notifications, beforePhone } = options
  signal.throwIfAborted()
  const peers = link?.getSnapshot().peers.filter(peer => peer.identity) ?? []
  const { pending, valid, remember, rememberRemote } = turnContext(local, link, signal)
  const expiredReply = { reply: '上一轮任务已经变化或过期。请先核对设备联动或手机代办记录。' }
  const canPhone = native?.linkCapabilities?.() === 'assist' && Boolean(native?.openPhoneTask || native?.openPhoneTaskForTurn)
  const openPhone = (goal: string): HandledTurn | undefined => {
    if (native?.linkCapabilities?.() !== 'assist' || (!native.openPhoneTask && !native.openPhoneTaskForTurn)) return
    if (goal.length > 600) return { reply: '这项代办目标超过 600 字，请先缩短说明。' }
    signal.throwIfAborted()
    beforePhone?.()
    if (native.openPhoneTaskForTurn) {
      const id = crypto.randomUUID()
      if (!native.openPhoneTaskForTurn(id, goal)) return { reply: '当前无法打开手机代办，请回到一隅后再试。' }
      remember({ kind: 'phone', id, goal })
    } else {
      native.openPhoneTask?.(goal)
      remember({ kind: 'phone', goal })
    }
    return { reply: '请在手机代办页或系统提醒中选定应用并确认。' }
  }
  const named = peers.filter(peer => mention(prompt, peer.name))
  const readRemote = async (task: Extract<Pending, { kind: 'file' | 'receipt' }>) => {
    await task.link.tick()
    signal.throwIfAborted()
    if (!valid()) return expiredReply
    const outcome = await task.link.taskProgress(task.id)
    if (!valid()) return expiredReply
    rememberRemote(task.link, task.id, outcome.task)
    return presentRemote(outcome, peers.find(peer => peer.id === outcome.task.route.to)?.name ?? '目标设备')
  }
  const readChoice = async (task: Extract<Pending, { kind: 'file' }>, ordinal: number): Promise<HandledTurn> => {
    const expected = task.choices[ordinal - 1]
    if (!expected) return { reply: '没有这个序号。请从上一条回执的文件列表里选择。' }
    const current = await task.link.taskProgress(task.id)
    signal.throwIfAborted()
    if (!valid()) return expiredReply
    const choices = current.task.phase === 'waiting' && !current.task.continuedBy ? current.task.choices : undefined
    const choice = choices?.[ordinal - 1]
    if (!task.link.getSnapshot().peers.some(peer => peer.identity && peer.id === current.task.route.to)) return expiredReply
    if (current.task.route.id !== task.id || !choice || choice.id !== expected.id || choice.label !== expected.label || choice.detail !== expected.detail) {
      return { reply: '文件列表已经变化。请先问我「结果呢」，核对最新列表后再选。' }
    }
    const id = await task.link.chooseTaskFile(task.id, choice.id, signal)
    if (!valid()) return expiredReply
    remember({ kind: 'receipt', link: task.link, id })
    const outcome = await task.link.waitForTask(id, { signal, timeoutMs: 60_000 })
    if (!valid()) return expiredReply
    rememberRemote(task.link, id, outcome.task)
    return presentRemote(outcome, peers.find(peer => peer.id === outcome.task.route.to)?.name ?? '目标设备')
  }
  const file = pending?.kind === 'file' ? fileReference(prompt, pending.choices) : undefined
  const facts = {
    prompt: file?.prompt ?? prompt, history: pending?.kind === 'file' ? [] : history, localPhone: canPhone, notificationsCount: notifications.length,
    peers: peers.map(peer => ({ platform: peer.identity!.platform, actions: peer.identity!.actions, mentioned: named.includes(peer) })),
    pending: pending?.kind,
    pendingAction: pending?.kind === 'device' ? pending.target.action : pending?.kind === 'query' ? 'browser_query' : undefined,
    choiceCount: pending?.kind === 'file' ? pending.choices.length : undefined,
  }
  const plan = await requestLinkPlan(facts, signal)
  signal.throwIfAborted()
  if (!valid()) return expiredReply
  // Model decisions are mandatory even for literal filenames, ordinals and
  // progress questions. Only check authority and grounded references here.
  if (plan.mode === 'social' && !file) {
    options.present?.(plan.mood)
    return
  }
  options.present?.()
  if (plan.mode === 'social') return { reply: capabilityReply('file_choice', facts) }
  if (plan.mode === 'forget') {
    resetTurnHistory(local)
    return { reply: '已清除本会话的待续任务。已派发的任务请在设备联动或手机代办查看和取消。' }
  }
  if (file?.ambiguous) return { reply: '涉及多份文件，请回复单个序号。还没有取回文件。' }
  // Only filenames were masked before validation. Recheck the original
  // prompt in that case, without reinterpreting a validated browser query.
  if (file && (!isExecutableTurn(prompt) || (plan.mode !== 'choose_file' && plan.mode !== 'status'))) return { reply: capabilityReply('file_choice', facts) }
  if (plan.mode === 'none') return
  if (plan.mode === 'need_capability') {
    if (plan.capability === 'browser_query' && link && named.length <= 1 &&
        peers.some(peer => peer.identity?.actions.includes('browser_query')) && prompt.length <= 1500) {
      if (pending?.kind !== 'query') remember({ kind: 'query', link, question: prompt, peer: named[0]?.id })
      return { reply: '请补充要查的网站或查询内容，我会接着刚才的问题查询。' }
    }
    return { reply: capabilityReply(plan.capability, facts) }
  }
  if (plan.mode === 'phone_task' || plan.mode === 'resume_phone') {
    if (named.length || mentionsOtherDevice(prompt)) return { reply: capabilityReply('device', facts) }
    if (!canPhone) return { reply: capabilityReply('phone_task', facts) }
    if (plan.mode === 'phone_task') return openPhone(prompt)
    if (pending?.kind !== 'phone' || !pending.goal) return { reply: capabilityReply('goal', facts) }
    return openPhone(`刚才的目标：${pending.goal}\n这次的要求：${prompt}`)
  }
  if (plan.mode === 'status') {
    if (pending?.kind === 'phone') return phoneResult(pending, native)
    if (pending?.kind === 'file' || pending?.kind === 'receipt') return readRemote(pending)
    if (pending?.kind === 'device') return { reply: '这项操作还没派发。请告诉我具体用哪台配对设备。' }
    if (pending?.kind === 'query') return { reply: '网页查询尚未派发。请补充要查的网站或查询内容。' }
    return { reply: '这段会话暂无可关联的任务回执。已发出的跨设备任务可以在设备联动查看。' }
  }
  if (plan.mode === 'choose_file') {
    if (pending?.kind !== 'file') return { reply: '当前没有待选择的文件。' }
    if (mentionsOrdinal(facts.prompt, plan.choice) && (!file?.ordinal || file.ordinal === plan.choice)) return readChoice(pending, plan.choice)
    return { reply: '请回复文件序号或完整文件名，我会从刚才的列表中核对。' }
  }
  if (plan.mode === 'notifications') {
    const app = normalized(plan.app), query = normalized(plan.query)
    const rows = notifications.filter(row => row.payload.type === 'notification'
      && (!app || normalized(row.payload.app).includes(app) || normalized(row.payload.pkg).includes(app))
      && (!query || normalized(`${row.payload.title} ${row.payload.text}`).includes(query)))
    if (!rows.length) return { reply: '近期没有符合条件的已镜像通知。' }
    return { reply: [`近期找到 ${rows.length} 条已镜像通知：`, ...rows.slice(0, 12).flatMap(row => row.payload.type === 'notification'
      ? [`· ${row.payload.app}：${row.payload.title || '系统通知'} ${row.payload.text}`.slice(0, 350)] : [])].join('\n'),
    spoken: `近期找到 ${rows.length} 条符合条件的同步通知，详情可以在手机上查看。` }
  }
  if (ownPhone.test(prompt)) return { reply: capabilityReply('phone_task', facts) }
  if (plan.mode === 'resume_device' && named.length !== 1) return { reply: capabilityReply('device', facts) }
  const query = plan.mode === 'resume_query' && pending?.kind === 'query' ? pending : undefined
  if (plan.mode === 'resume_query' && !query) return { reply: capabilityReply('browser_query', facts) }
  if (query?.peer && named.some(peer => peer.id !== query.peer)) return { reply: '指定的设备已改变，请重新说明要在哪台设备查询什么。' }
  const target = query ? { action: 'browser_query' as const, goal: query.question + '，' + prompt } :
    plan.mode === 'device_run' ? plan : plan.mode === 'resume_device' && pending?.kind === 'device' ? pending.target : undefined
  if (target && target.goal.length > 1800) return { reply: '这项查询超过 1800 字，请先缩短目标。' }
  if (!target) return
  if (!link || !peers.length) return { reply: '没有可用的已配对设备。请先在设备联动完成配对。' }
  const capable = peers.filter(peer => peer.identity?.actions.includes(target.action))
  const candidates = query?.peer ? capable.filter(peer => peer.id === query.peer) : named.length ? named : capable
  if (candidates.length !== 1) {
    if (!candidates.length) return { reply: '目前没有支持这项操作的配对设备。' }
    remember({ kind: 'device', link, target })
    return { reply: `请告诉我在哪台设备操作：${candidates.map(peer => peer.name).join('、')}。` }
  }
  const peer = candidates[0]
  if (!peer.identity?.actions.includes(target.action)) return { reply: `「${peer.name}」当前不支持这项操作。` }
  if (target.action === 'assist' && (document.hidden || !confirm(`将在「${peer.name}」上开始代办：\n\n${target.goal}\n\n是否继续？`))) {
    return { reply: document.hidden ? '这项远程代办需要你回到一隅确认，尚未发出。' : '已取消，没有向其他设备派发任务。' }
  }
  signal.throwIfAborted()
  if (!valid()) return expiredReply
  const id = await link.send(peer.id, { type: 'task', action: target.action, goal: target.goal,
    ...(target.action === 'assist' ? { confirmedBySender: true } : {}) }, undefined, signal)
  if (!valid()) return expiredReply
  remember({ kind: 'receipt', link, id })
  const outcome = await link.waitForTask(id, { signal, timeoutMs: target.action === 'assist' || target.action === 'browser_query' ? 120_000 : 60_000 })
  if (!valid()) return expiredReply
  rememberRemote(link, id, outcome.task)
  return presentRemote(outcome, peer.name)
}
