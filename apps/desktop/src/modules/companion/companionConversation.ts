import { chatLabel } from '../../domain/chatProviders'
import { inboxVerifier } from '../browser-connection/workflows/inboxTool'
import { isCapabilityQuestion } from './agent/adaptiveTurn'
import type { MailPlanner } from '../browser-connection/workflows/mailPlanner'
import { localBrowserFailure } from '../browser-connection/nativeError'
import type { BrowserTaskGoal } from '../browser-connection/taskGoal'
import { enterTurn } from './agent/turnEntry'
import { createFormTool } from '../browser-connection/forms/tool'
import { classifyFormIntent } from '../browser-connection/forms/intent'
import type { CompanionMessage, CompanionVideoState } from '../../domain/models'
import { stripCompanionAddress } from '../../domain/companionIdentity'
import { needsLiveStatusTarget } from '../../domain/liveStatusIntent'
import { createCompanionProvider } from '../../infrastructure/companionProvider'
import { useLibraryStore } from '../../state/useLibraryStore'
import { applyContextPrivacy, applyHistoryPrivacy, assertExternalAiAllowed } from '../trust/trustPolicy'
import { createPrivacyProtectedProvider, PrivacySession, type PrivacyReviewRequest } from '../privacy'
import { AgentPermissionEngine, buildAgentAccess, buildAgentContext, createCompanionToolRegistry, runAgent } from './agent'
import type { AgentPermissionRequest, AgentRuntimeStatus } from './agent/types'
import { scheduledRegistry } from './agent/scheduledIntent'
import { resolveDirectAction } from './agent/directActions'
import { clearFolderChoice } from './agent/folderFlow'
import { localRitualTools } from './agent/ritualTools'
import { prepareOperationTurn, finishOperationTurn, offerOperationTraining } from '../operation-memory/turn'
import type { OperationSelection } from '../../domain/operations/types'
import { rememberBrowserTurn, forgetBrowserTurn } from '../browser-connection/taskSession'
import { clearTransferTurn } from './agent/transferChoices'
import { rememberTurn } from './agent/turnRouting'
import { prepareBrowserDelivery } from '../browser-connection/deliveryPlan'
import { createLiveCompanionApplicationServices } from './liveApplicationServices'
import { armBrowserHandoff,takeBrowserHandoffPlan } from '../browser-connection/managed/handoff'
import { privateConversation } from './conversationPrivacy'
import { inConversationLane } from './conversationLane'
import { clearLiveStatusTarget, rememberLiveStatusTarget } from './liveStatusSession'
export { createLiveCompanionApplicationServices } from './liveApplicationServices'

export interface CompanionTurnOptions {
  resumeBrowserTask?:boolean
  conversationChannel?:'main'|'desktop'
  onStatus?: (status?: AgentRuntimeStatus) => void
  onTextDelta?: (delta: string) => void
  onTextReset?: () => void
  /** Display only; never added to the persisted library or model history. */
  onTransientMessage?: (message: CompanionMessage) => void
  onVisualState?: (state: CompanionVideoState) => void
  requestPermission?: (request: AgentPermissionRequest) => Promise<boolean>
  requestPrivacyReview?: (request: PrivacyReviewRequest) => Promise<boolean>
  inputMode?: 'text' | 'voice'
  voiceReplyLength?: 'short' | 'standard'
  signal?: AbortSignal
  operation?: OperationSelection
  onOperationReceipt?: (status: 'awaiting_review' | 'handoff' | 'error', toolCount: number) => void
}

export async function sendCompanionTurn(message: string, options: CompanionTurnOptions = {}) {
  const channel=options.conversationChannel??'main'
  const resuming = options.resumeBrowserTask ? takeBrowserHandoffPlan(channel,message) : undefined
  const operation = options.operation ? prepareOperationTurn(options.operation) : undefined
  const userText = operation?.message ?? message.trim()
  if (!userText) throw new Error('请输入想说的话')
  const store = useLibraryStore.getState()
  const { data, temporaryCompanionWorkIds } = store
  if (!operation && !resuming && data.companion.provider.providerId !== 'mock' && !data.settings.trust.externalAiProcessing) {
    const reply = '外部模型处理未开启，小鱼尚未执行操作。可在设置的隐私与安全中开启外部 AI 处理。'
    for (const role of ['user','companion'] as const) options.onTransientMessage?.({
      id: 'transient-'+crypto.randomUUID(), role, content: role==='user'?userText:reply,
      createdAt: new Date().toISOString(), contextSummary:'', localOnly:true,
    })
    return reply
  }
  const privateSession = privateConversation()
  const taskChannel = `${channel}:${privateSession ? 'private' : 'ordinary'}`
  const displayTransient = (role: CompanionMessage['role'], content: string) => {
    if (options.signal?.aborted) return
    const item: CompanionMessage = { id: `transient-${crypto.randomUUID()}`, role, content, createdAt: new Date().toISOString(), localOnly: true }
    options.onTransientMessage?.(item)
  }
  const directText = stripCompanionAddress(userText, data.companion.name)
  const access = buildAgentAccess(data, temporaryCompanionWorkIds)
  const allTools = createCompanionToolRegistry(options.onVisualState)
  const fullContext = applyContextPrivacy(buildAgentContext(data, access), data.settings.trust)
  const entering = enterTurn({data,channel:taskChannel,resuming,userText,directText,options,
    definitions:allTools.definitions(),localTime:fullContext.localTime})
  const entry = entering instanceof Promise ? await entering : entering
  const { transfer,folderFlow,scheduled,scheduleTurn,localBrowser,resolvedText,prepared,clean,requestedDelivery }=entry
  if (transfer) {
    displayTransient('user', userText)
    try {
      options.onStatus?.({ phase: 'thinking' })
      const reply = await transfer()
      displayTransient('companion', reply)
      return reply
    } finally {
      if (options.signal?.aborted) clearTransferTurn(taskChannel)
      options.onStatus?.(undefined)
    }
  }
  let continuation:BrowserTaskGoal|undefined
  let mail:MailPlanner|undefined
  if (localBrowser) {
    clearLiveStatusTarget(taskChannel)
    if(!options.resumeBrowserTask)displayTransient('user',userText)
    try {
      options.onStatus?.({phase:'thinking'})
      const reply = await localBrowser()
      if(typeof reply==='string'){
        displayTransient('companion',reply)
        return reply
      }
      continuation=reply.continueWith
      mail=reply.mail
    } catch(error) {
      options.signal?.throwIfAborted()
      const reply=localBrowserFailure(error)
      displayTransient('companion',reply)
      return reply
    } finally {
      if(options.signal?.aborted) forgetBrowserTurn(taskChannel)
      options.onStatus?.(undefined)
    }
  }
  if (!privateSession && !folderFlow) new PrivacySession([]).sanitize(clean)
  const taskText = operation?.goal ?? requestedDelivery?.query ?? clean
  const registry = scheduled ? scheduledRegistry(allTools) : allTools
  const chosenSite = continuation ?? resuming ?? prepared?.chosenTask ?? entry.site
  const intent = chosenSite ? undefined : entry.intent
  const localAction = !intent && !chosenSite && !folderFlow ? resolveDirectAction(taskText, registry.definitions(), data.companion.name) : undefined
  if (!folderFlow && (!localAction || !localRitualTools.has(localAction.name))) assertExternalAiAllowed(data.companion.provider.providerId, data.settings.trust, 'companion')
  const services = createLiveCompanionApplicationServices(data, access, options.requestPrivacyReview, options.signal, scheduled || intent ? '' : taskText, chosenSite)
  const browserDelivery = requestedDelivery ? prepareBrowserDelivery(requestedDelivery, services.browserTaskGoal) : undefined
  const formGoal = prepared?.chosenTask || prepared?.resolvedFromClarification ? taskText : userText
  const formIntent = classifyFormIntent(stripCompanionAddress(formGoal, data.companion.name))
  const formTurn = !browserDelivery && !operation && !scheduled && !folderFlow && !options.resumeBrowserTask
    && services.browserTaskGoal?.objective === 'page' && !services.browserTaskGoal.creator && !services.browserTaskGoal.stages
    && (formIntent === 'review' || (formIntent === 'possible' && services.browserTaskGoal.intent === 'review_form'))
  if (formTurn && !services.browserTaskGoal?.clarification) {
    const {permissions} = data.companion
    const task = services.browserTaskGoal!
    if (task.origins.length === 1 && task.interactionAllowed
        && (permissions.fullAccess || permissions.writeActions) && !task.downloadAllowed) registry.register(createFormTool(formGoal))
    else services.browserTaskGoal = {...task,clarification:'请指定一个已允许页面操作的网站，使用小鱼专用浏览器并开启写入权限。下载和提交请分两次进行。'}
  }
  const privateBrowserQuery = Boolean(services.browserTaskGoal) || operation?.scope === 'browser'
  if (!continuation&&!options.resumeBrowserTask&&(operation || folderFlow || privateBrowserQuery || !data.settings.trust.retainConversationHistory)) displayTransient('user', userText)
  // Shared conversation never implicitly attaches local documents or memories.
  // Any actual tool use keeps the entire turn local, even in ordinary mode.
  const context = scheduled || operation || privateBrowserQuery || !privateSession ? { page: scheduled ? 'scheduled-task' : operation ? 'operation-memory' : privateBrowserQuery ? 'browser-query' : 'shared-chat', companion: fullContext.companion, localTime: fullContext.localTime } : fullContext
  const assertBrowserAllowed = privateBrowserQuery && data.companion.browser?.enabled ? services.assertBrowserAuthority : undefined
  const authorizeBrowserSend = assertBrowserAllowed && services.browserTaskGoal?.origins.length && !data.companion.browser?.confirmQueryEgress ? services.authorizeBrowserQueryEgress : undefined
  const permissions = new AgentPermissionEngine(() => {
    const live = useLibraryStore.getState()
    return {
      policy: { autoAllow: ['read', 'presentation'] },
      resourcePermissions: live.data.companion.permissions,
      computer: live.data.companion.computer,
      access: buildAgentAccess(live.data, live.temporaryCompanionWorkIds),
      modules: live.data.settings.modules,
    }
  })
  const contextSummary = [context.activeWork?.title, context.activeChapter?.title].filter(Boolean).join('、') || '未授权作品或章节'
  const history = scheduled || scheduleTurn || operation || folderFlow || privateBrowserQuery ? [] : applyHistoryPrivacy(data.companion.messages.filter((item) => !item.localOnly && (privateSession ? inConversationLane(item, true) : item.syncScope === 'shared')).slice(-8).map((item) => ({
    role: item.role === 'companion' ? 'assistant' as const : 'user' as const,
    content: item.content,
  })), data.settings.trust)
  let thinkingTimer: ReturnType<typeof setTimeout> | undefined
  let streamingResponse = false
  let operationToolCount = 0
  const forwardStatus = (status?: AgentRuntimeStatus) => {
    globalThis.clearTimeout(thinkingTimer)
    thinkingTimer = undefined
    if (!status) {
      options.onStatus?.(undefined)
      return
    }
    if (status.phase === 'thinking') {
      streamingResponse = false
      thinkingTimer = globalThis.setTimeout(() => options.onStatus?.(status), 400)
      return
    }
    options.onStatus?.(status)
  }
  const pendingUser: CompanionMessage = { id: `message-${crypto.randomUUID()}`, role: 'user', content: resolvedText === userText ? clean : userText, createdAt: new Date().toISOString(), contextSummary, syncScope: privateSession ? 'local' : 'ordinary-local', localOnly: Boolean(scheduleTurn || localAction && localRitualTools.has(localAction.name)) }
  if (!operation && !folderFlow && !privateBrowserQuery && data.settings.trust.retainConversationHistory) store.addCompanionMessage(pendingUser)
  try {
    const result = await runAgent({
      message: clean,
      intent,
      history,
      context,
      provider: (!privateBrowserQuery && !scheduleTurn && entry.provider) || createPrivacyProtectedProvider(createCompanionProvider(data.companion.provider), {
        trust: { ...data.settings.trust, outboundProtection: !!scheduleTurn || !privateSession || data.settings.trust.outboundProtection || Boolean(data.companion.browser?.enabled) },
        destination: chatLabel(data.companion.provider.providerId),
        purpose: 'AI 伙伴对话',
        requestReview: options.requestPrivacyReview,
        assertAllowed: scheduleTurn?.assertAllowed ?? assertBrowserAllowed,
        authorizeSanitizedQuery: authorizeBrowserSend,
        reviewEachRequest: Boolean((assertBrowserAllowed || scheduleTurn) && data.companion.browser?.confirmQueryEgress),
      }),
      registry,
      permissions,
      services,
      onStatus: forwardStatus,
      onTextDelta: (delta) => {
        if (!streamingResponse) {
          streamingResponse = true
          forwardStatus({ phase: 'responding' })
        }
        options.onTextDelta?.(delta)
      },
      onTextReset: () => {
        streamingResponse = false
        options.onTextReset?.()
      },
      onAudit: (entry) => {
        useLibraryStore.getState().addCompanionAudit([entry])
        if (operation && entry.toolName !== 'app.capabilities') { operationToolCount += 1; options.onOperationReceipt?.(entry.resultStatus === 'error' ? 'error' : 'awaiting_review', operationToolCount) }
      },
      localBrowserReview: !scheduled && !operation && !folderFlow,
      requestPermission: options.requestPermission,
      responseMode: options.inputMode ?? 'text',
      voiceReplyLength: options.voiceReplyLength,
      signal: options.signal,
      assertAllowed: scheduleTurn?.assertAllowed ?? assertBrowserAllowed,
      operation,
      folderFlow,
      browserDelivery,
      mail,
      verifyInbox: !scheduled && !operation && !folderFlow && !formTurn && !browserDelivery && !mail ? inboxVerifier(services,taskText,options) : undefined,
    })
    if (scheduleTurn && result.execution.phase==='clarifying' && !result.audit.length && !options.signal?.aborted)
      scheduleTurn.remember(pendingUser.id)
    if (operation) finishOperationTurn(result, options.onOperationReceipt)
    else if (!formTurn && !scheduled && !folderFlow && !browserDelivery && !services.browserTaskGoal?.stages && !result.browserActionUncertain) offerOperationTraining(clean, result)
    const askingForStreamer = result.execution.phase === 'clarifying' && needsLiveStatusTarget(stripCompanionAddress(clean, data.companion.name))
    if (!operation && !options.signal?.aborted && (askingForStreamer || result.audit.some(entry => entry.toolName === 'web.live_status' || entry.toolName === 'web.search'))) {
      rememberLiveStatusTarget(clean, data.companion.name, taskChannel,intent?.mode==='live'?intent.subject:undefined)
    }
    const browserTask = services.browserTaskGoal
    if(data.companion.operationLearning?.enabled!==false&&prepared?.resolvedFromClarification&&browserTask?.origins.length===1&&result.audit.some(item=>item.toolName==='browser.verify'&&item.resultStatus==='success')){
      const role=browserTask.objective==='mail'?'mail':browserTask.objective==='page'&&/(?:通知|公告|门户)/u.test(clean)?'portal':undefined
      if(role)useLibraryStore.getState().setCompanionBrowser({preferredSites:{...useLibraryStore.getState().data.companion.browser?.preferredSites,[role]:browserTask.origins[0]}})
    }
    if((!formTurn || browserTask?.siteChoice)&&!operation&&!browserDelivery&&!browserTask?.stages&&!result.browserActionUncertain&&!options.signal?.aborted&&(!browserTask?.downloadAllowed||result.execution.phase==='clarifying'))rememberBrowserTurn(browserTask,useLibraryStore.getState().data.companion,taskChannel,clean)
    const transientReply = operation || folderFlow || privateBrowserQuery || result.audit.some(entry => entry.toolName.startsWith('browser.') && entry.toolName !== 'browser.status') || !data.settings.trust.retainConversationHistory
    if (transientReply) displayTransient('companion', result.text)
    else if (!options.signal?.aborted) {
      let shared = !privateSession && !result.audit.length && !pendingUser.localOnly
      if (shared) { try { new PrivacySession([]).sanitize(result.text) } catch { shared = false } }
      if (shared) useLibraryStore.getState().addCompanionMessage({ ...pendingUser, syncScope: 'shared' })
      useLibraryStore.getState().addCompanionMessage({ id: `message-${crypto.randomUUID()}`, role: 'companion', content: result.text, createdAt: new Date(Math.max(Date.now(), Date.parse(pendingUser.createdAt) + 1)).toISOString(), contextSummary, syncScope: shared ? 'shared' : privateSession ? 'local' : 'ordinary-local', localOnly: !!scheduleTurn || result.audit.some((entry) => localRitualTools.has(entry.toolName)) })
    }
    const last = useLibraryStore.getState().data.companion.messages.at(-1)
    if (!scheduleTurn && !transientReply && last?.role==='companion' && !options.signal?.aborted && data.settings.trust.shareRecentConversation) {
      rememberTurn(taskChannel,last.id,result.audit,registry.definitions(),
        result.execution.phase==='clarifying' && isCapabilityQuestion(result.text) ? {mode:'clarify',question:result.text} : intent)
    }
    const handoff=services.browserHandoff?.()
    const browserVerified=result.audit.some(item=>['browser.verify','browser.verify_collection'].includes(item.toolName)&&item.resultStatus==='success')
    if(!formTurn&&handoff&&(!browserVerified||handoff.resumeTask)&&!result.browserActionUncertain&&!operation&&!options.signal?.aborted)armBrowserHandoff(channel,clean,handoff.origin,handoff.epoch,handoff.resumeTask)
    return result.text
  } finally {
    if(options.signal?.aborted){forgetBrowserTurn(taskChannel);clearFolderChoice(taskChannel);clearLiveStatusTarget(taskChannel)}
    globalThis.clearTimeout(thinkingTimer)
    options.onStatus?.(undefined)
  }
}
