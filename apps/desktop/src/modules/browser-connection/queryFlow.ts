import { browserLoginReply } from './loginReply'
export { browserLoginReply } from './loginReply'
import { explicitBrowserTargets } from './targets'
import { BrowserRecovery } from './taskRecovery'
import type { AgentToolCall, AgentToolResult } from '../companion/agent/types'
import type { BrowserTaskGoal } from './taskGoal'
import { browserObjective } from './taskGoal'
import { isBrowserConnectionCheck } from './taskIntent'
import { browserInterruptionMessages, browserToolInterruption, type BrowserInterruption } from './taskInterruption'

const observeOnlyInstruction = '先前操作的结果未知。只可读取并核验当前页面，不得再打开页面、翻页、输入或下载。没有足够证据时说明结果仍待核对。'
const noProgressInstruction = '当前页面没有出现可确认的变化。请根据现场换用其他控件或筛选条件，或核验已有证据。不要再次尝试相同操作。'
const parameterInstruction = '本次参数未通过现场控件或用户原话核对。按当前控件和用户原话调整参数，或使用已有证据核验。'
const budgetInstruction = '本轮页面操作预算已用完。请核验现有证据，证据不足时说明结果仍待核对。'
type BrowserFlowStep = { nextCall?: AgentToolCall; reconsider?: AgentToolCall; reply?: string; instruction?: string; interruption?: BrowserInterruption }

export function unboundBrowserToolBlock(message: string, name: string, statusRequested=false) {
  if (!name.startsWith('browser.')) return
  if (name === 'browser.status' && (statusRequested || isBrowserConnectionCheck(message))) return
  return /(?:开播|直播|在播)/u.test(message)
    ? '你想查哪位主播？告诉我直播昵称就可以。'
    : '请告诉我要查看的网站和需要查询的内容。'
}

export function browserPurposeBlock(message: string, call: AgentToolCall, task?: BrowserTaskGoal) {
  if (call.name === 'browser.creator_activity') return task?.creator ? undefined : '本轮没有绑定创作者个人空间查询。'
  if (call.name !== 'browser.followed_live') return
  if ((task?.objective ?? browserObjective(message)) !== 'followed_live') return '关注直播工具只能回答当前关注主播的开播情况，不能回答视频更新、邮件或普通网页问题；本次没有请求这个用途。'
}
// Program-owned bounded query sequence. The page service may separately
// continue an opted-in cached login; page instructions cannot grant actions.
export class BrowserQueryFlow {
  readonly task: BrowserTaskGoal
  private readonly message: string
  private prepared=false
  private reconsidered=false
  requiresVerification=false
  private readonly recovery=new BrowserRecovery()
  constructor(task: BrowserTaskGoal, message: string) { this.task = task; this.message = message }
  get initialCall(): AgentToolCall | undefined {
    if (this.task.clarification || this.task.creator || this.task.objective === 'followed_live' || this.task.origins.length !== 1) return
    this.prepared = Boolean(this.task.explicitPage)
    return this.call(this.prepared ? 'browser.ensure_page' : 'browser.tabs', { origin: this.task.origins[0] })
  }
  get observationOnly() { return this.recovery.observationOnly }
  advance(call: AgentToolCall, result: AgentToolResult): BrowserFlowStep | undefined {
    if (call.name === 'browser.ensure_page') this.prepared = true
    const envelope = result.data as { data?: unknown; verified?: boolean; pageProgress?: string; loginEnabled?: boolean } | undefined
    const receipt = call.name === 'browser.act' ? envelope?.data as { actionStatus?: string; nextTabId?: number } | undefined : undefined
    if (!result.success && result.error?.code === 'PermissionDenied') {
      return {reply:browserInterruptionMessages.permission,interruption:'permission'}
    }
    let code = result.error?.browserCode
    if (envelope?.verified === true && receipt?.actionStatus === 'stale') code = 'BROWSER_STALE'
    if (envelope?.verified === true && receipt?.actionStatus === 'blocked') code = 'BROWSER_ACTION_BLOCKED'
    if (code === 'BROWSER_NO_PROGRESS' || call.name === 'browser.act' && ['BROWSER_ARGUMENT', 'BROWSER_BUDGET'].includes(code ?? '')) {
      this.requiresVerification = true
      const instruction = code === 'BROWSER_NO_PROGRESS' ? noProgressInstruction : code === 'BROWSER_ARGUMENT' ? parameterInstruction : budgetInstruction
      return { instruction }
    }
    if (['browser.act', 'browser.extract', 'browser.locate', 'browser.verify'].includes(call.name) && ['BROWSER_STALE', 'BROWSER_ACTION_BLOCKED'].includes(code ?? '')) {
      const nextCall = this.observe(call)
      if (nextCall && this.recovery.refresh()) return {
        nextCall, instruction: '旧引用已失效。根据新页面重新判断目标是否已完成，再选择新控件，不可复用旧引用。',
      }
      return { reconsider:this.offerObservation(nextCall), reply: '网页控件反复变化，暂时无法确认本次结果。现有操作引用已失效。', interruption: 'page_changed' }
    }
    if (code === 'BROWSER_PAGE_PENDING' && ['browser.read_page', 'browser.observe', 'browser.extract', 'browser.locate', 'browser.verify', 'browser.read_content'].includes(call.name)) {
      return this.waitForPage(call)
    }
    if (code === 'BROWSER_PAGE_PENDING' && call.name === 'browser.ensure_page') {
      if (!this.recovery.reopen()) return {reply:'网站入口仍在跳转，请稍后再试。',interruption:'page_pending'}
      return { nextCall: this.call('browser.tabs', { origin: this.task.origins[0] }) }
    }
    if (code === 'BROWSER_TAB_CHANGED' && ['browser.read_page','browser.observe','browser.extract','browser.verify'].includes(call.name)) {
      if (this.observationOnly || !this.recovery.reopen()) return { reply: '目标标签页已经变化，当前结果无法核对。', interruption: 'page_changed' }
      return { nextCall: this.call('browser.tabs', { origin: this.task.origins[0] }), instruction: '原标签页已变化，将重新核对同站标签身份。已发出的动作不会重发。' }
    }
    if (call.name === 'browser.collect' || call.name === 'browser.read_content') {
      this.requiresVerification = true
      if (call.name === 'browser.collect' && result.success && (result.data as { actionOutcomeUnknown?: boolean } | undefined)?.actionOutcomeUnknown === true) {
        this.recovery.markUncertain()
        return { instruction: observeOnlyInstruction }
      }
      return
    }
    if (!['browser.tabs','browser.ensure_page','browser.read_page','browser.observe','browser.act'].includes(call.name)) return
    if (call.name === 'browser.act') {
      if (result.success && envelope?.verified === true && receipt?.actionStatus === 'dispatched') {
        this.recovery.changed()
        return { nextCall: this.observe(call, receipt.nextTabId) }
      }
      if (code === 'BROWSER_ACTION_UNKNOWN' || result.success || !code && result.error?.code === 'ExecutionFailed' && !/授权|权限|取消|停止|不在线|失效/u.test(result.error.message)) {
        if (this.observationOnly) return { reply: '先前网页操作仍待核对，当前没有证据确认结果。' }
        this.recovery.markUncertain()
        this.requiresVerification = true
        return { nextCall: this.observe(call), instruction: observeOnlyInstruction }
      }
    }
    if (!result.success && code === 'BROWSER_BUDGET') return { reply: '本轮已达到浏览请求或时间上限，当前页面结果仍待核对。' }
    if (!result.success && this.observationOnly) return { reply: '先前网页操作仍待核对，当前页面没有返回可用的核验证据。' }
    const interruption = browserToolInterruption(result)
    if (!result.success && interruption) return { reply: browserInterruptionMessages[interruption], interruption }
    if (!result.success) return { reply: '目标网页没有读到，不能据此回答本次查询。请按上面的连接或授权提示处理后再试；没有继续遍历其他网站。' }
    if (envelope?.verified !== true) return { reply: '页面回执无法核验，暂时不能判断本次查询结果。' }
    if (['browser.read_page','browser.observe'].includes(call.name)) {
      const page = envelope.data as { loginState?: string; observationId?: string; loading?: boolean } | undefined
      const loginReply = browserLoginReply(page?.loginState, envelope.loginEnabled)
      if (loginReply) return { reply: loginReply, interruption: 'login' }
      if (page?.loading) return this.waitForPage(call)
      this.recovery.ready()
      this.requiresVerification ||= typeof page?.observationId === 'string'
      if (envelope.pageProgress === 'unchanged') return { instruction: noProgressInstruction }
      return
    }
    const tabs = Array.isArray(envelope.data) ? envelope.data as Array<{ tabId?: number; title?: string; url?: string }> : []
    if(!tabs.length){
      if(!this.prepared){this.prepared=true;return {nextCall:this.call('browser.ensure_page',{origin:this.task.origins[0]})}}
      return {reply:'已经尝试准备本次授权页面，但没有取得可用标签页；目标结果仍未知，没有换账号或其他网站。'}
    }
    let selected = tabs.length === 1 ? tabs[0] : undefined
    if (!selected) {
      const origin = this.task.origins[0]
      const targets = explicitBrowserTargets(this.message)
      const requested = targets.pages.get(origin)
      const adjacent:typeof tabs = []
      const matching = tabs.filter(tab => {
        if (typeof tab.url !== 'string') return false
        try {
          const url = new URL(tab.url)
          if (url.origin !== origin || targets.invalid || targets.multipleEntries.has(origin)) return false
          if (requested) {
            if(url.href===requested)return true
            // Chinese prose can immediately follow a path without a space.
            // Prefer an exact URL and never accept a partial ASCII path.
            if(url.pathname!=='/' && requested.startsWith(url.href) &&
              /^\p{Script=Han}+$/u.test(decodeURIComponent(requested.slice(url.href.length))))adjacent.push(tab)
            return false
          }
          return this.task.objective === 'updates' && /\/dynamic(?:\/|$)/u.test(url.pathname)
        } catch { return false }
      })
      if (matching.length === 1) selected = matching[0]
      else if (!matching.length && adjacent.length===1) selected=adjacent[0]
    }
    if (!selected || !Number.isSafeInteger(selected.tabId) || selected.tabId! < 0) return { reply: '这个网站打开了多个页面或账号，暂时不能确定目标。请提供要查看的页面链接，或只保留目标页面后重试；不会任选一个账号读取。', interruption: 'target' }
    return { nextCall: this.call('browser.read_page', { origin: this.task.origins[0], tabId: selected.tabId! }) }
  }
  private waitForPage(call: AgentToolCall): BrowserFlowStep {
    const nextCall = this.observe(call)
    if (nextCall && this.recovery.wait()) return { nextCall }
    return { reconsider:this.offerObservation(nextCall), reply: '目标页面仍在加载，暂时无法核对本次结果。已发出的操作仍待页面确认。', interruption: 'page_pending' }
  }
  private offerObservation(next?:AgentToolCall) {
    if(!next||this.reconsidered||this.observationOnly)return
    this.reconsidered=true
    this.requiresVerification=true
    return next
  }
  private observe(call: AgentToolCall, nextTabId?: number) {
    const tabId = nextTabId ?? (call.arguments as { tabId?: number } | undefined)?.tabId
    if (!Number.isSafeInteger(tabId) || tabId! < 0) return
    return this.call('browser.observe', { origin: this.task.origins[0], tabId: tabId! })
  }
  private call(name: string, args: Record<string, unknown>): AgentToolCall { return { id: `browser-goal-${crypto.randomUUID()}`, name, arguments: args } }
}
