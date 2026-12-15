import { createCompanionProvider } from '../../infrastructure/companionProvider'
import { useLibraryStore } from '../../state/useLibraryStore'
import { createPrivacyProtectedProvider, type PrivacyReviewRequest } from '../privacy'
import { assertExternalAiAllowed } from '../trust/trustPolicy'
import { decideTurn } from './agent/turnRouting'
import type { IntentPlan, TurnPlan } from './agent/intentPlan'
import { browserInterruptionMessages } from '../browser-connection/taskInterruption'
import { AgentPermissionEngine, buildAgentAccess, buildAgentContext, createCompanionToolRegistry, runAgent } from './agent'
import { remoteRegistry, remoteReceipt, type RemoteAction } from './agent/remoteScope'
import type { AgentPermissionRequest } from './agent/types'
import { createLiveCompanionApplicationServices } from './liveApplicationServices'

interface RemoteOptions {
  action: RemoteAction
  assertAllowed?(): void
  signal?: AbortSignal
  requestPermission(request: AgentPermissionRequest): Promise<boolean>
  requestPrivacyReview(request: PrivacyReviewRequest): Promise<boolean>
  onVerifiedBrowserResult?(result: { text: string; assertAuthority(): void }): void
}

// The shared router also knows desktop-only workflows. A remote task has
// neither a local selection nor authority to start another job or transfer.
function remoteIntent(plan: TurnPlan | undefined, action: RemoteAction): IntentPlan | undefined {
  switch (plan?.mode) {
    case 'browser_status': return { mode: 'read', tools: ['browser.status'] }
    case 'read': case 'act': case 'browser': case 'live': return plan
    case 'live_room': return action === 'assist' ? plan : undefined
  }
}

function unsupportedRemoteRequest(mode: TurnPlan['mode']) {
  switch (mode) {
    case 'schedule': return '已识别为定时任务。远程代办不能创建定时任务，请在目标电脑的一隅中设置。本次没有立即执行。'
    case 'plan': return '这项操作需要创建多步任务。请在目标电脑的一隅中确认计划。'
    case 'file_lookup': case 'transfer': return '文件查找和传输需要使用设备联动的文件功能。本次没有发送文件。'
    case 'continue': case 'cancel': return '远程代办无法接续或取消电脑本地对话中的任务。请在原会话中操作。'
    case 'folder': case 'count': case 'seat': case 'live_room': return '本次跨设备请求不支持这项操作。请在目标电脑上发起。'
  }
}

// No local conversation history, pending selections, training, or follow-up handlers.
export async function sendRemoteCompanionTurn(goal: string, options: RemoteOptions): Promise<ReturnType<typeof remoteReceipt>> {
  const { signal, action } = options
  let privacyDeclined = false
  const requestPrivacyReview = async (request: PrivacyReviewRequest) => {
    const allowed = await options.requestPrivacyReview(request)
    privacyDeclined ||= !allowed
    return allowed
  }
  const message = goal.trim()
  if (!message) return { phase: 'failed', answer: '缺少代办目标。' }
  signal?.throwIfAborted()
  options.assertAllowed?.()
  const { data } = useLibraryStore.getState()
  const { provider } = data.companion
  const browserGrant = (state: typeof data) => JSON.stringify([
    state.companion.browser, state.companion.provider, state.companion.permissions.fullAccess,
    state.companion.permissions.internet, state.settings.trust,
  ])
  const resultGrant = options.onVerifiedBrowserResult ? browserGrant(data) : undefined
  assertExternalAiAllowed(provider.providerId, data.settings.trust, 'companion')
  const access = buildAgentAccess(data, [])
  const { localTime, companion } = buildAgentContext(data, access)
  const registry = remoteRegistry(createCompanionToolRegistry(), action)
  const privacyStop = { phase: 'waiting', browserInterruption: 'privacy_review', answer: browserInterruptionMessages.privacy_review } as const
  let routing: Awaited<ReturnType<typeof decideTurn>>
  try {
    routing = await decideTurn(message, data, localTime, registry.definitions(), {
      signal, channel: 'remote:' + crypto.randomUUID(), requestPrivacyReview, onStart: () => {},
    })
  } catch (error) {
    signal?.throwIfAborted()
    options.assertAllowed?.()
    if (privacyDeclined) return privacyStop
    throw error
  }
  signal?.throwIfAborted()
  options.assertAllowed?.()
  if (privacyDeclined) return privacyStop
  const plan = routing?.intent
  if (plan?.mode === 'clarify') return { phase: 'waiting', browserInterruption: 'target', answer: plan.question }
  const intent = remoteIntent(plan, action)
  const chosen = routing?.site
  if (!chosen && !intent) {
    const reason = plan && unsupportedRemoteRequest(plan.mode)
    if (reason) return { phase: 'waiting', answer: reason }
    return { phase: 'waiting', browserInterruption: 'target', answer: '尚未识别出可在目标设备执行的操作，请补充具体目标。' }
  }
  // Never ask local browser matching to reinterpret an unrelated model decision.
  const browserGoal = chosen || intent?.mode === 'browser' ? message : ''
  const services = createLiveCompanionApplicationServices(data, access, requestPrivacyReview, signal, browserGoal, chosen)
  const browser = services.browserTaskGoal
  if (action === 'browser_query' && browser?.downloadAllowed) {
    return { phase: 'waiting', browserInterruption: 'permission', answer: '查询只允许浏览。下载文件请改用需要确认的跨端代办。' }
  }
  const browserGuard = browser && data.companion.browser?.enabled ? services.assertBrowserAuthority : undefined
  const assertAuthority = () => {
    browserGuard?.()
    const live = useLibraryStore.getState().data
    assertExternalAiAllowed(live.companion.provider.providerId, live.settings.trust, 'companion')
    if (live.companion.provider !== provider || live.settings.trust !== data.settings.trust) {
      throw new Error('模型或隐私设置已变化，跨端操作已停止。')
    }
  }
  const assertAllowed = () => {
    signal?.throwIfAborted()
    options.assertAllowed?.()
    assertAuthority()
  }
  const permissions = new AgentPermissionEngine(() => {
    const live = useLibraryStore.getState().data
    return {
      policy: { autoAllow: ['read', 'presentation'] },
      resourcePermissions: live.companion.permissions, computer: live.companion.computer,
      access: buildAgentAccess(live, []), modules: live.settings.modules,
    }
  })
  const result = await runAgent({
    message, history: [], context: { page: browser ? 'browser-query' : 'remote', localTime, companion },
    registry, services, permissions, intent,
    provider: createPrivacyProtectedProvider(createCompanionProvider(provider), {
      trust: { ...data.settings.trust, outboundProtection: true },
      destination: provider.providerId === 'deepseek' ? 'DeepSeek' : provider.providerId,
      purpose: '跨设备代办', requestReview: requestPrivacyReview, assertAllowed,
      authorizeSanitizedQuery: browserGuard && browser?.origins.length && !data.companion.browser?.confirmQueryEgress ? services.authorizeBrowserQueryEgress : undefined,
      reviewEachRequest: Boolean(browserGuard && data.companion.browser?.confirmQueryEgress),
    }),
    signal, assertAllowed, requestPermission: options.requestPermission,
    onAudit: entry => useLibraryStore.getState().addCompanionAudit([entry]),
  }).catch((error: unknown) => {
    assertAllowed()
    if (privacyDeclined) return undefined
    throw error
  })
  signal?.throwIfAborted()
  if (!result) return privacyStop
  const receipt = remoteReceipt(result, action, privacyDeclined)
  if (action === 'browser_query' && browserGuard && receipt.phase === 'completed' && options.onVerifiedBrowserResult) {
    assertAllowed()
    options.onVerifiedBrowserResult({ text: receipt.answer, assertAuthority() {
      const live = useLibraryStore.getState().data
      if (browserGrant(live) !== resultGrant) throw new Error('网页结果的授权已经变化。')
    } })
  }
  return receipt
}
