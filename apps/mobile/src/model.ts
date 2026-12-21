import { PrivacySession } from '../../desktop/src/modules/privacy/privacySession'
import { findingsRequiringConfirmation } from '../../desktop/src/modules/privacy/reviewPolicy'
import './native'
import { currentChatLabel } from './chatSettings'
import { readTurnIntent, type TurnIntent, type RoutedAction } from './companion/turnIntent'
export async function requestModel(
  material: string,
  kind: 'chat' | 'idea' | 'conversation',
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) throw new Error('本轮已暂停。')
  const native = window.YiyuMobile
  if (
    !native ||
    (kind === 'idea' && !native.ideaRound) ||
    (kind === 'conversation' && !native.chatWithContext)
  )
    throw new Error('请安装本次更新的安卓版，并在手机设置中配置模型密钥。')
  const privacy = new PrivacySession([]),
    clean = privacy.sanitize(material)
  const needsReview = findingsRequiringConfirmation(clean.findings).length > 0
  if (needsReview && document.hidden)
    throw new Error('这轮需要隐私确认，请回一隅后再发送；没有向模型发送。')
  if (
    needsReview &&
    !confirm(`将把已脱敏的文字发送给 ${currentChatLabel()}：\n\n${clean.text.slice(0, 600)}\n\n是否继续？`)
  )
    throw new Error('已取消，内容没有发送。')
  if (signal?.aborted) throw new Error('本轮已暂停。')
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID()
    const finish = (content?: string, error?: string) => {
      clearTimeout(timer)
      window.removeEventListener('yiyu-chat-result', listener)
      signal?.removeEventListener('abort', abort)
      if (error) reject(new Error(error))
      else if (!content?.trim()) reject(new Error('模型没有返回可用文字，原内容仍保留。'))
      else resolve(privacy.restore(content ?? ''))
    }
    const listener = (event: Event) => {
      const result = (event as CustomEvent<{ id: string; content: string; success: boolean }>)
        .detail
      if (result?.id === id) finish(result.content, result.success ? undefined : result.content)
    }
    const abort = () => finish(undefined, '本轮已暂停；已发送的模型请求可能仍计入额度。')
    const timer = setTimeout(
      () => finish(undefined, '这次模型返回较慢，原有内容仍保留，可以稍后重试。'),
      55_000,
    )
    window.addEventListener('yiyu-chat-result', listener)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      if (kind === 'idea') native.ideaRound!(id, clean.text)
      else if (kind === 'conversation') native.chatWithContext!(id, clean.text)
      else native.chat(id, clean.text)
    } catch {
      finish(undefined, '手机模型连接暂不可用。')
    }
  })
}

export type TurnPlanInput = {
  prompt: string
  history: string[]
  peers: { platform: string; actions: readonly string[]; mentioned: boolean }[]
  notificationsCount: number
  localPhone: boolean
  pending?: 'device' | 'file' | 'receipt' | 'phone' | 'query'
  pendingAction?: RoutedAction
  choiceCount?: number
}

export function requestLinkPlan(input: TurnPlanInput, signal?: AbortSignal): Promise<TurnIntent> {
  const native = window.YiyuMobile
  if (!native?.linkPlan || signal?.aborted) return Promise.resolve({ mode: 'none' })
  const privacy = new PrivacySession([])
  const prompt = privacy.sanitize(input.prompt)
  if (findingsRequiringConfirmation(prompt.findings).length) return Promise.resolve({ mode: 'none' })
  const history = input.history.slice(-3).flatMap(message => {
    try {
      const prior = privacy.sanitize(message.slice(0, 420))
      return findingsRequiringConfirmation(prior.findings).length ? [] : [prior.text]
    } catch { return [] }
  })
  const req = JSON.stringify({ ...input, prompt: prompt.text, history, peers: input.peers.slice(0, 20) })
  return new Promise(resolve => {
    const id = crypto.randomUUID()
    const finish = (raw?: string) => {
      clearTimeout(timer)
      window.removeEventListener('yiyu-link-plan-result', listener)
      signal?.removeEventListener('abort', onAbort)
      if (raw && !signal?.aborted) try {
        resolve(readTurnIntent(raw, input.prompt, value => privacy.restore(value)))
        return
      } catch { /* Invalid model output cannot result in an action. */ }
      resolve({ mode: 'none' })
    }
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; content: string; success: boolean }>).detail
      if (detail?.id === id) finish(detail.success ? detail.content : undefined)
    }
    const onAbort = () => { native.cancelLinkPlan?.(id); finish() }
    const timer = setTimeout(onAbort, 14_000)
    window.addEventListener('yiyu-link-plan-result', listener)
    signal?.addEventListener('abort', onAbort, { once: true })
    try { native.linkPlan!(id, req) } catch { finish() }
  })
}
