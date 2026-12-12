import type { Records } from '@yiyu/sync'
import { changeRecords, getSnapshot } from '../repository'
import { requestLinkPlan, requestModel } from '../model'
import { getActiveDeviceLink, getRecentMirroredNotifications } from '../../../desktop/src/modules/device-link/runtime'
import { PrivacySession } from '../../../desktop/src/modules/privacy/privacySession'
export interface Message extends Record<string, unknown> {
  id: string
  role: 'user' | 'companion'
  content: string
  createdAt: string
}
const localKey = 'yiyu.mobile.private-chat.v2',
  modeKey = 'yiyu.mobile.private-mode.v2'
function loadPrivate(): Message[] {
  try {
    let stored = localStorage.getItem(localKey)
    if (!stored && localStorage.getItem('yiyu.mobile.chat-remember') === 'true') {
      // Old optional history stays local; never promote it to shared records.
      const legacy: unknown = JSON.parse(localStorage.getItem('yiyu.mobile.chat.v1') ?? '[]')
      if (Array.isArray(legacy))
        stored = JSON.stringify(
          legacy.map((item) => ({
            ...item,
            createdAt: item.createdAt ?? '1970-01-01T00:00:00Z',
          })),
        )
    }
    const value: unknown = JSON.parse(stored ?? '[]')
    return Array.isArray(value) ? value.filter(validMessage).slice(-100) : []
  } catch {
    return []
  }
}
function validMessage(value: unknown): value is Message {
  if (!value || typeof value !== 'object') return false
  const item = value as Message
  return (
    typeof item.id === 'string' &&
    ['user', 'companion'].includes(item.role) &&
    typeof item.content === 'string' &&
    item.content.length <= 12000 &&
    typeof item.createdAt === 'string' &&
    Number.isFinite(Date.parse(item.createdAt))
  )
}
function privateMode() {
  try {
    return localStorage.getItem(modeKey) === 'true'
  } catch {
    return true
  }
}
let snapshot = {
  private: privateMode(),
  local: loadPrivate(),
  busy: false,
  error: '',
}
let controller: AbortController | undefined
const listeners = new Set<() => void>()
function emit(change: Partial<typeof snapshot>) {
  snapshot = { ...snapshot, ...change }
  listeners.forEach((listener) => listener())
}
export const conversationSnapshot = () => snapshot
export const subscribeConversation = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function conversationMessages(records: Records, local = snapshot.private): Message[] {
  if (local) return snapshot.local
  return Object.entries(records)
    .filter(([key, value]) => key.startsWith('chat/') && value.scope === 'shared')
    .map(([, value]) => value)
    .filter(validMessage)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}
export function setConversationPrivate(value: boolean) {
  if (snapshot.busy) return
  localStorage.setItem(modeKey, String(value))
  emit({ private: value, error: '' })
}
async function append(messages: Message[], local: boolean) {
  if (local) {
    const next = [...snapshot.local, ...messages].slice(-100)
    localStorage.setItem(localKey, JSON.stringify(next))
    emit({ local: next })
  } else
    await changeRecords((current) => ({
      ...current,
      ...Object.fromEntries(
        messages.map((message) => [`chat/${message.id}`, { ...message, scope: 'shared' }]),
      ),
    }))
}
export function stopConversation() {
  cancelConversation()
  window.YiyuMobile?.stopVoice?.()
}
export function cancelConversation() { controller?.abort() }
export async function sendConversation(input: string, voice = false): Promise<string> {
  const content = input.trim()
  if (snapshot.busy) throw new Error('上一轮还在进行，请先结束它。')
  if (!content || content.length > 3000) throw new Error('请说短一点，这轮最多3000字。')
  const abort = new AbortController(),
    local = snapshot.private
  controller = abort
  emit({ busy: true, error: '' })
  try {
    if (!local) new PrivacySession([]).sanitize(content)
    const history = conversationMessages(getSnapshot().records, local).slice(-8)
    // Keep bounded *whole* messages, never mix private and shared lanes.
    while (history.reduce((size, message) => size + message.content.length, content.length) > 15000)
      history.shift()
    const user: Message = {
      id: `message-${crypto.randomUUID()}`,
      role: 'user',
      content,
      createdAt: new Date().toISOString(),
    }
    await append([user], local)
    if (abort.signal.aborted) throw new Error('本轮已结束。')
    const material = [...history, user].map((message) => ({
      role: message.role === 'companion' ? 'assistant' : 'user',
      content: message.content,
    }))
    if (voice)
      material[material.length - 1].content += '\n（这是语音会话，请自然简短回答，不超过500字。）'
    while (material.length > 1 && JSON.stringify(material).length > 18000) material.shift()

    let reply = ''
    const link = getActiveDeviceLink()
    if (link) {
      const snap = link.getSnapshot()
      const peers = snap.peers.filter(p => p.identity)
      const notifs = getRecentMirroredNotifications(30)
      if (peers.length > 0 || notifs.length > 0) {
        const plan = await requestLinkPlan(
          content,
          peers.map(p => ({ id: p.id, name: p.name, platform: p.identity?.platform ?? 'device', actions: p.identity?.actions ?? [] })),
          notifs.length,
          abort.signal,
        )
        if (abort.signal.aborted) throw new Error('本轮已结束。')
        if (plan.mode === 'notifications') {
          const appNeedle = (plan.app ?? '').trim().toLowerCase()
          const queryNeedle = (plan.query ?? '').trim().toLowerCase()
          const filtered = notifs.filter(row => {
            if (row.payload.type !== 'notification') return false
            if (appNeedle && !row.payload.app.toLowerCase().includes(appNeedle) && !row.payload.pkg.toLowerCase().includes(appNeedle)) return false
            if (queryNeedle && !`${row.payload.title} ${row.payload.text}`.toLowerCase().includes(queryNeedle)) return false
            return true
          }).slice(0, 15)
          const digest = filtered.length
            ? filtered.map(row => {
                const p = row.payload as Extract<typeof row.payload, { type: 'notification' }>
                return `- [${p.app}] ${p.title || '系统'} (${new Date(p.at).toLocaleString('zh-CN')}): ${p.text}`
              }).join('\n')
            : '（近期没有符合条件的跨端同步通知记录。）'
          material[material.length - 1].content += `\n\n【近期同步通知】\n${digest}\n请根据以上信息自然简洁回答用户；若无对应通知，直接告知。`
          while (material.length > 1 && JSON.stringify(material).length > 18000) material.shift()
        } else if (plan.mode === 'device_run') {
          const needle = (plan.device ?? '').trim().toLowerCase()
          const matched = needle
            ? peers.filter(p => p.name.toLowerCase() === needle || p.name.toLowerCase().includes(needle) || p.identity?.platform.toLowerCase() === needle)
            : (() => {
                const candidates = peers.filter(p => p.identity?.actions.includes(plan.action))
                const online = candidates.filter(p => Date.now() - p.seen < 45_000)
                return online.length === 1 ? online : candidates.length === 1 ? candidates : []
              })()
          const targetPeer = matched.length === 1 ? matched[0] : undefined
          if (!targetPeer) {
            reply = peers.length === 0
              ? '目前还没有在线配对的其他设备，先去「设备联动」配对并上线后再试吧。'
              : `目前有多台配对设备（${peers.map(p => p.name).join('、')}），请告诉我你要操作哪一台设备。`
          } else if (!targetPeer.identity?.actions.includes(plan.action)) {
            reply = `「${targetPeer.name}」当前未开启「${plan.action}」能力，无法远程执行。`
          } else if (plan.action === 'assist' && !confirm(`将在「${targetPeer.name}」上由小鱼自动操作以下事项，是否继续？\n\n${plan.goal}`)) {
            reply = '已取消，没有让其他设备执行这项操作。'
          } else {
            const outcome = await link.sendTaskAndWait(
              targetPeer.id,
              { action: plan.action, goal: plan.goal, ...(plan.action === 'assist' ? { confirmedBySender: true } : {}) },
              { timeoutMs: plan.action === 'assist' || plan.action === 'browser_query' ? 120_000 : 60_000, signal: abort.signal },
            )
            const parts = [outcome.task.answer || (
              outcome.task.phase === 'completed' ? `${targetPeer.name} 已完成任务。`
                : outcome.task.phase === 'submitted' ? `${targetPeer.name} 已将操作交给系统。`
                  : `${targetPeer.name} 尚未确认任务完成。可在设备联动中核对。`
            )]
            if (outcome.task.choices?.length) {
              parts.push('找到多个匹配文件：\n' + outcome.task.choices.map((c, idx) => `${idx + 1}. ${c.label}`).join('\n') + '\n你可以告诉我具体要哪一个。')
            }
            if (outcome.file?.payload.type === 'file' && outcome.file.transfer === 'verified' && outcome.file.savedPath) {
              const savedLabel = outcome.file.savedPath.startsWith('content://')
                ? `Download/一隅/${outcome.file.payload.name}`
                : outcome.file.savedPath
              parts.push(`文件「${outcome.file.payload.name}」已保存至 ${savedLabel}。`)
            }
            reply = parts.join('\n')
          }
        }
      }
    }

    if (!reply) {
      reply = await requestModel(JSON.stringify(material), 'conversation', abort.signal)
    }
    if (abort.signal.aborted) throw new Error('本轮已结束。')
    if (reply.length > 12000) throw new Error('回复过长，没有写入会话。请缩小问题后再试。')
    if (!local) new PrivacySession([]).sanitize(reply)
    await append(
      [
        {
          id: `message-${crypto.randomUUID()}`,
          role: 'companion',
          content: reply,
          createdAt: new Date(Math.max(Date.now(), Date.parse(user.createdAt) + 1)).toISOString(),
        },
      ],
      local,
    )
    return reply
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : '这轮没有接通。'
    emit({ error })
    throw new Error(error)
  } finally {
    if (controller === abort) {
      controller = undefined
      emit({ busy: false })
    }
  }
}
export async function clearConversation() {
  if (snapshot.busy) return
  if (snapshot.private) {
    localStorage.setItem(localKey, '[]')
    localStorage.removeItem('yiyu.mobile.chat.v1')
    localStorage.removeItem('yiyu.mobile.chat-remember')
    emit({ local: [] })
    return
  }
  await changeRecords((current) =>
    Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith('chat/'))),
  )
}
