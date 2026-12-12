import type { TakeoverNative } from './service'
import type { TakeoverAction, TakeoverObservation, TakeoverProgress, TakeoverWindowScope } from './types'
import { supportsTakeoverAction, takeoverActionLimit, takeoverOperations } from './types'
import { TakeoverProposalError, type TakeoverDecision } from './model'
import { detectPrivacy } from '../privacy/detectors'
import { describeTakeoverError } from './errors'
import { ProgressMemory, waitForWindowChange } from './progressMemory'
import { ExecutionSession } from '../task-kernel/session'

export interface TakeoverRunnerOptions {
  native: TakeoverNative
  windowId: string
  scope?: TakeoverWindowScope
  control: boolean
  decide(observation: TakeoverObservation, result: string, signal: AbortSignal): Promise<TakeoverDecision>
  progress(progress: TakeoverProgress): void
  assertAllowed(): void
  result?(status: 'awaiting_review' | 'handoff' | 'error' | 'cancelled', actions: number): void
}

export class TakeoverRunner {
  private readonly executionState = new ExecutionSession('window', (takeoverActionLimit + 5) * 2 + 1)
  private abort = new AbortController()
  private session?: string
  private running = false
  private actions = 0
  private rounds = 0
  private waits = 0
  private expires = Date.now() + 180_000
  private lastResult = '尚未操作'
  private pending?: { action: TakeoverAction; revision: number; observation: TakeoverObservation }
  private readonly options: TakeoverRunnerOptions
  private execution?: Promise<void>
  private interruption = 0
  private expiryTimer?: ReturnType<typeof setTimeout>
  private stopped = false
  private resuming = false
  private reported = false
  private reobservations = 0
  private suspended = false
  private expectedWindow = 0
  private proposalRecoveries = 0
  private unverifiedFill = false
  private readonly memory = new ProgressMemory()
  constructor(options: TakeoverRunnerOptions) { this.options = options }
  private report(status: 'awaiting_review' | 'handoff' | 'error' | 'cancelled') { if (!this.reported) { this.reported = true; this.options.result?.(status, this.actions) } }
  get resumable() { return !this.stopped && (this.running || this.resuming || Boolean(this.pending) || this.abort.signal.aborted) }
  private update(phase: TakeoverProgress['phase'], message: string, target?: string, localPreview?: string) { this.options.progress({ phase, actions: this.actions, message, target, pending: this.pending?.action, localPreview }) }
  private reobserve(error: unknown) {
    if (!/\bTAKEOVER_(?:WINDOW_CHANGED_BEFORE_ACTION|STALE_OBSERVATION|ELEMENT_CHANGED|ELEMENT_NOT_OBSERVED)\b/u.test(String(error)) || this.reobservations >= 2) return false
    this.reobservations += 1
    this.actions -= 1
    this.lastResult = '动作尚未发出，现场已变；按新窗口和控件重新判断'
    return true
  }
  private guard() {
    if (this.abort.signal.aborted) throw new DOMException('接管已暂停或停止', 'AbortError')
    if (Date.now() >= this.expires) throw new Error('本次接管达到时间上限，请重新确认后开始')
    this.options.assertAllowed()
  }
  private acceptAction(observation: TakeoverObservation, action: TakeoverAction, verified: boolean) {
    this.memory.dispatched(observation, action)
    if (action.operation === 'fill' && !verified) this.unverifiedFill = true
    this.lastResult = verified ? '当前控件状态已由原生接口核对，请结合新观察判断任务目标'
      : this.unverifiedFill ? '填写值尚未核对。只观察当前窗口，证据不足时交还用户。'
      : '操作已发出，请检查当前观察是否符合用户目标'
  }
  async start() {
    this.expiryTimer = setTimeout(() => { void this.stop().then(() => this.update('error', '本次接管已到3分钟上限，请重新确认后开始。')) }, Math.max(0, this.expires - Date.now()))
    this.execution = this.run(false); await this.execution
  }
  async resume() {
    if (!this.resumable || this.resuming) return
    this.resuming = true
    try {
      this.update('paused', '正在等待上一轮退出，随后重新观察；不会重放旧操作。')
      const interruption = this.interruption
      await this.execution
      if (this.stopped || interruption !== this.interruption) return
      this.abort = new AbortController(); this.pending = undefined
      this.execution = this.run(false); await this.execution
    } finally { this.resuming = false }
  }
  async confirmAction() { if (this.stopped || this.resuming || !this.pending || this.running) return; this.abort = new AbortController(); this.execution = this.run(true); await this.execution }
  async pause() {
    this.interruption += 1
    this.abort.abort(); this.pending = undefined
    const id = this.session
    const suspend = this.options.native.suspend
    if (id && !this.stopped && this.options.scope?.additionalWindowIds.length && suspend) {
      this.suspended = true
      try { await suspend(id) }
      catch {
        this.session = undefined
        this.suspended = false
        this.stopped = true
        await this.options.native.end(id).catch(() => undefined)
        this.update('error', '窗口会话已失效，请重新选择窗口后开始。')
        return
      }
    } else {
      this.session = undefined
      this.suspended = false
      if (id) await this.options.native.end(id).catch(() => undefined)
    }
    if (this.stopped) return
    this.update('paused', '已暂停。继续时重新观察，不重放上一项操作。')
  }
  async stop() { this.stopped = true; clearTimeout(this.expiryTimer); await this.pause(); this.report('cancelled'); this.update('stopped', '接管已停止；已发出的当前动作无法撤回，不会继续下一步。') }
  private async run(confirm: boolean) {
    if (this.running) return
    this.running = true
    try {
      this.guard()
      if (!this.session) {
        this.expectedWindow = 0
        const mode = this.options.control ? 'control' : 'read'
        this.session = this.options.scope
          ? await this.options.native.begin(this.options.windowId, mode, this.options.scope)
          : await this.options.native.begin(this.options.windowId, mode)
      }
      if (confirm && this.pending) {
        const pending = this.pending; this.pending = undefined; this.guard(); this.update('acting', '正在执行你确认的控件操作')
        this.actions += 1
        try {
          const result = await this.options.native.act(this.session, pending.revision, pending.action, true)
          this.guard()
          this.acceptAction(pending.observation, pending.action, result.verified)
        } catch (error) {
          if (!this.reobserve(error)) throw error
        }
      }
      while (true) {
        this.executionState.transition('observing')
        this.guard(); this.update('observing', '正在观察选定窗口')
        const observation = await this.options.native.observe(this.session)
        this.guard()
        if ((observation.windowIndex ?? 0) !== this.expectedWindow) throw new Error('当前观察与本次切换目标不一致。')
        this.suspended = false
        if (this.rounds >= takeoverActionLimit + 2 + this.waits) { this.report('handoff'); this.update('finished', '已达到观察上限，请核对当前结果。'); break }
        this.update('thinking', observation.windowKind === 'owned_dialog' ? '正在处理这次操作弹出的窗口' : '小鱼正在决定下一步')
        this.rounds += 1
        const context = this.memory.context(this.lastResult)
        let decision: TakeoverDecision
        try { decision = await this.options.decide(observation, context, this.abort.signal) }
        catch (error) {
          this.guard()
          if (!(error instanceof TakeoverProposalError) || this.proposalRecoveries >= 1) throw error
          this.proposalRecoveries++
          this.lastResult = '上一条建议与当前控件不匹配。请根据新观察选择有效操作或交还用户。'
          continue
        }
        // Recheck live authority after every asynchronous model response.
        if (this.abort.signal.aborted) break
        this.guard()
        if (decision.type === 'wait') {
          if (this.waits >= 3) { this.report('handoff'); this.update('finished','窗口仍未就绪，已停止等待。'); break }
          this.waits++
          this.update('checking','等待应用加载，稍后重新观察')
          await waitForWindowChange(this.abort.signal, [750, 1500, 2500][this.waits - 1])
          this.lastResult = '已等待并重新观察，未派发操作。'
          continue
        }
        if (decision.type === 'result') {
          let localPreview: string | undefined
          if (decision.status !== 'verified' && this.options.native.visual && !observation.windowUnavailable
            && (decision.status === 'handoff' || !observation.controls.some(item => takeoverOperations.some(operation => supportsTakeoverAction(item, operation))))) {
            const visual = await this.options.native.visual(this.session, observation.revision).catch(() => undefined)
            this.guard()
            if (visual?.revision === observation.revision && typeof visual.image === 'string' && visual.image.startsWith('data:image/bmp;base64,') && visual.image.length < 3_500_000) localPreview = visual.image
          }
          this.report(decision.status === 'handoff' ? 'handoff' : 'awaiting_review')
          this.update('finished', decision.status === 'verified' ? `窗口显示：${decision.evidence}` : decision.status === 'observed' ? `观察结束：${decision.evidence}` : `交还你处理：${decision.evidence}`, undefined, localPreview)
          break
        }
        if (this.unverifiedFill) {
          this.report('handoff')
          this.update('finished', '填写结果尚未确认，请核对当前输入框。')
          break
        }
        this.guard()
        if (this.actions >= takeoverActionLimit) {
          this.report('handoff'); this.update('finished', '已达到操作上限，当前结果待核对。'); break
        }
        if (decision.type === 'switch') {
          const target = observation.windows?.find(window => window.index === decision.windowIndex && window.index !== observation.windowIndex)
          const switchWindow = this.options.native.switchWindow
          if (!target || !switchWindow) throw new Error('切换目标超出了本次窗口范围')
          if (this.memory.repeatedSwitch(observation.windowIndex ?? 0, target.index, decision.evidence)) {
            this.report('handoff'); this.update('finished','窗口间重复切换，没有新的操作或证据。'); break
          }
          this.executionState.transition('acting')
          this.update('acting', `正在切换到「${target.title}」`)
          this.actions += 1
          try {
            const receipt = await switchWindow(this.session, observation.revision, target.index)
            if (receipt.windowIndex !== target.index) throw new Error('窗口切换回执无法核验')
            this.expectedWindow = target.index
            this.guard()
            this.memory.switched(observation.windowIndex ?? 0, target.index, decision.evidence)
            this.lastResult = `任务已从窗口 ${observation.windowIndex} 切到窗口 ${target.index}，接下来重新观察。`
          } catch (error) {
            if (!this.reobserve(error)) throw error
          }
          continue
        }
        const next = this.memory.next(observation, decision.action)
        if (next === 'wait') {
          this.update('checking', '窗口还没有变化，稍等后重新观察')
          await waitForWindowChange(this.abort.signal)
          this.lastResult = '相同控件已操作过，未重复派发。请依据新状态换一种操作或交还用户。'
          continue
        }
        if (next === 'handoff') {
          this.report('handoff')
          this.update('finished', '窗口没有变化，已停止重复操作。请核对应用是否还在加载。')
          break
        }
        const control = observation.controls.find(control => control.id === decision.action.elementId)
        this.executionState.transition('acting')
        if (decision.action.operation === 'fill' && (decision.factId || this.options.scope?.additionalWindowIds.length
          || (observation.windows?.length ?? 0) > 1 || observation.windowKind === 'owned_dialog')) {
          const fact = decision.factId ? this.memory.resolve(decision.factId, observation.windowIndex ?? 0) : undefined
          const text = fact?.text ?? decision.action.text
          if (!control || !supportsTakeoverAction(control, 'fill') || typeof text !== 'string' || text.length > 2000
            || /\p{Cc}/u.test(text) || detectPrivacy(text).some(finding => finding.severity === 'secret')) throw new Error('资料不适合填写到当前输入框')
          const source = fact ? observation.windows?.find(item => item.index === fact.source) : undefined
          if (fact && !source) throw new Error('来源窗口已离开本次授权范围')
          this.pending = { action: { ...decision.action, text }, revision: observation.revision, observation }
          this.update('waiting', source ? `请核对从「${source.title}」带到「${observation.windowTitle}」的内容。`
            : `请核对将填入「${observation.windowTitle}」的文字。`, control.name)
          break
        }
        this.update('acting', decision.action.operation === 'fill' ? '正在填写普通输入框' : '正在操作当前控件', control?.name)
        try {
          this.actions += 1
          const result = await this.options.native.act(this.session, observation.revision, decision.action, false)
          this.guard()
          this.acceptAction(observation, decision.action, result.verified)
          this.update('checking', '正在重新观察并核对结果')
        } catch (error) {
          this.guard()
          const reason = String(error)
          if (reason.includes('TAKEOVER_ACTION_CONFIRMATION_REQUIRED')) {
            this.actions -= 1; this.pending = { action: decision.action, revision: observation.revision, observation }; this.update('waiting', decision.action.operation === 'fill' ? '请核对这个输入框并确认填写。' : '请核对当前控件并确认这次操作。', control?.name)
            return
          }
          if (this.reobserve(error)) continue
          // Do not retry a write: failure may occur after dispatch.
          throw error
        }
      }
    } catch (error) {
      if (!this.abort.signal.aborted) { this.report('error'); this.update('error', describeTakeoverError(error)) }
    } finally {
      this.running = false
      if (!this.pending && !this.suspended) { const id = this.session; this.session = undefined; if (id) await this.options.native.end(id).catch(() => undefined); if (!this.abort.signal.aborted) clearTimeout(this.expiryTimer) }
    }
  }
}
