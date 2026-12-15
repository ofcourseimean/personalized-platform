import { syncSummary } from '../../../domain/taskSources'
import { runSourceSync } from './sourceSync'
import { emitTo } from '@tauri-apps/api/event'
import { getAllWindows, getCurrentWindow } from '@tauri-apps/api/window'
import type { AgentTaskStep } from '../../../domain/models'
import { createComputerService } from '../../../infrastructure/computerService'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { viewForAgentDestination } from '../agent/featureContract'
import { AgentPermissionEngine } from '../agent/permission'
import { buildAgentAccess } from '../agent/context'
import { TaskActionConfirmationRequired, TaskActionRegistry, taskReadCanPlan, taskReadIsRetryable } from '../agent/taskActionRegistry'
import { uncertainTaskStep } from '../../../domain/agentTaskState'
import { TaskBusinessFailure, TaskDeliveryReviewRequired, TaskStepBlocked } from '../../task-kernel/taskOutcome'
import { browserResultIndex } from '../../task-kernel/taskDelivery'
import { TaskRun, taskAbortError } from './taskRun'
import { createCompanionToolRegistry } from '../agent/tools'
import { createLiveCompanionApplicationServices } from '../liveApplicationServices'
import { prepareSpeech, playAudio, resultRecord, waitFor, type RecordingContext } from './taskMedia'
import { nextOccurrence } from './taskSchedule'
import { runBrowserStep } from './browserStep'
import { runConditionWait } from './conditionWait'
import { tryReplanningTask } from './replanTask'
import { taskArtifactFromResult } from '../../task-kernel/taskArtifacts'
import { keepTaskResult } from './taskResultMemory'
import { runResultDelivery } from './resultDelivery'

const isTauri = () => '__TAURI_INTERNALS__' in window

const abortError = taskAbortError

export function currentPermissionEnvironment() {
  const state = useLibraryStore.getState()
  return {
    modules: state.data.settings.modules,
    policy: { autoAllow: ['read', 'presentation'] as ('read' | 'presentation')[] },
    resourcePermissions: state.data.companion.permissions,
    computer: state.data.companion.computer,
    access: buildAgentAccess(state.data, state.temporaryCompanionWorkIds),
  }
}

export async function executeTask(run: TaskRun, audioRef: { current?: HTMLAudioElement }) {
  const { signal } = run
  const task = run.current()
  const recordingPlan = task.steps.some(step => step.action === 'screen.record_start')
  const prepared = recordingPlan ? await prepareSpeech(task, signal) : undefined
  const computer = createComputerService(useLibraryStore.getState().data.companion.computer)
  const createTaskActions = () => {
    const liveStore = useLibraryStore.getState()
    const liveData = liveStore.data
    const access = buildAgentAccess(liveData, liveStore.temporaryCompanionWorkIds)
    return new TaskActionRegistry(
      createCompanionToolRegistry(),
      new AgentPermissionEngine(currentPermissionEnvironment),
      createLiveCompanionApplicationServices(liveData, access, undefined, signal),
      run.runId,
      (entry) => useLibraryStore.getState().addCompanionAudit([entry]),
    )
  }
  let recording: RecordingContext | undefined

  const runStep = async (step: AgentTaskStep, index: number): Promise<unknown> => {
    const markDispatch = async () => {
      await run.step(index, { dispatchPending: true })
      run.current()
    }
    if (step.action === 'app.open') {
      await createTaskActions().execute({ ...step, toolName: 'app.open', arguments: { destination: step.destination! } }, task, index, { signal })
      await waitFor(900, signal)
      const expected = viewForAgentDestination(step.destination!)
      if (!expected || useLibraryStore.getState().data.session.activeView !== expected) throw new Error('页面没有切换到计划目标')
      return
    }
    if (step.action === 'wait') {
      const waitUntil = step.waitUntil ?? Date.now() + (step.durationMs ?? 1000)
      if (waitUntil > Date.now()) {
        if (!recording) {
          await run.step(index, { status: 'pending', waitUntil }, { status: 'queued', runId: undefined })
          throw abortError()
        }
        await run.step(index, { waitUntil })
        await waitFor(Math.max(0, waitUntil - Date.now()), signal)
      }
      return
    }
    if (step.action === 'wait_until') return runConditionWait(run, step, index, createTaskActions())
    if (step.action === 'source.sync') return runSourceSync(run, index)
    if (step.action === 'browser.query') {
      const handoff = run.current().steps.some(item => item.action === 'result.deliver' && browserResultIndex(item.source) === index)
      return runBrowserStep(step, signal, () => { run.current() }, handoff ? result => keepTaskResult(task.id, step.id, result) : undefined)
    }
    if (step.action === 'result.deliver') return runResultDelivery(run, index)
    if (step.action === 'tool.call') {
      return createTaskActions().execute(step, run.current(), index, { signal, beforeDispatch: markDispatch, requirePlannableRead: !!task.schedule })
    }
    if (step.action === 'speech.say') {
      const audio = prepared ?? await prepareSpeech({ ...task, steps: [step] }, signal)
      run.current()
      const speech = audio.get(step.id)
      if (!speech) throw new Error('没有准备好这一步的旁白')
      if (recording && speech.path) recording.narration.push({ path: speech.path, startMs: Math.max(0, Math.round(performance.now() - recording.startedAt)) })
      await emitTo('main', 'companion:task-speech-state', { active: true }).catch(() => undefined)
      await emitTo('companion-chat', 'companion:speech-state', { active: true, paused: false, text: step.text }).catch(() => undefined)
      try {
        await playAudio(speech.blob, signal, audioRef)
      } finally {
        await emitTo('main', 'companion:task-speech-state', { active: false }).catch(() => undefined)
        await emitTo('companion-chat', 'companion:speech-state', { active: false, paused: false }).catch(() => undefined)
      }
      return
    }
    if (step.action === 'screen.record_start') {
      if (!isTauri()) throw new Error('录屏任务只能在 Windows 桌面版运行')
      const main = getCurrentWindow()
      await main.show()
      run.current()
      await main.setFocus()
      const windows = await getAllWindows()
      run.current()
      await windows.find((item) => item.label === 'companion-chat')?.hide()
      await waitFor(500, signal)
      await markDispatch()
      const result = resultRecord(await computer.execute({ action: 'screen_record_start', params: { source: step.source || 'desktop', fps: step.fps ?? 30 } }, false))
      if (typeof result.recordingId !== 'string' || typeof result.path !== 'string') throw new Error('录屏没有返回任务编号或文件路径')
      recording = { id: result.recordingId, startedAt: performance.now(), narration: [] }
      return
    }
    if (step.action !== 'screen.record_stop') throw new TaskBusinessFailure('这个任务步骤无法由当前版本执行。')
    if (!recording) throw new Error('当前没有由这个任务启动的录屏')
    const recordingForStep = recording
    await markDispatch()
    const stopped = resultRecord(await computer.execute({ action: 'screen_record_stop', params: { recordingId: recording.id } }, false))
    recording = undefined
    run.current()
    const rawPath = typeof stopped.path === 'string' ? stopped.path : undefined
    if (stopped.stopped !== true || stopped.recordingId !== recordingForStep.id || stopped.outputVerified !== true || !rawPath) {
      throw new Error('未核验录屏文件，无法确认产物。')
    }
    if (recordingForStep.narration.length) {
      const composed = resultRecord(await computer.execute({
        action: 'media_narration_compose',
        params: { sourcePath: rawPath, segments: recordingForStep.narration },
      }, false))
      const path = typeof composed.path === 'string' ? composed.path : undefined
      if (!path || composed.outputVerified !== true || composed.sourcePath !== rawPath || composed.segmentCount !== recordingForStep.narration.length) {
        throw new Error('未核验音画合成文件，无法确认产物。')
      }
      return { path, label: '带伙伴旁白的视频', outputVerified: true }
    }
    return { path: rawPath, label: '任务录屏', outputVerified: true }
  }

  const preparedPaths = [...(prepared?.values() ?? [])].flatMap((item) => item.path ? [item.path] : [])
  try {
    await run.commit({ status: 'running' })
    const checkpoint = run.current()
    const first = checkpoint.currentStep
    const unresolved = checkpoint.steps.findIndex(step => step.status !== 'completed' && step.status !== 'skipped' || step.blocked || step.dispatchPending)
    if (!checkpoint.steps.length || !Number.isSafeInteger(first) || first < 0 || first > checkpoint.steps.length || unresolved >= 0 && unresolved < first) {
      const message = '任务检查点与执行记录不一致，请先核对已执行的步骤。'
      if (unresolved >= 0) {
        const step = checkpoint.steps[unresolved]
        await run.step(unresolved, { blocked: step.blocked ?? 'uncertain', dispatchPending: undefined, error: message },
          { status: 'paused', runId: undefined, error: message })
      } else await run.commit({ status: 'failed', runId: undefined, error: message })
      return
    }
    for (let index = first; ; index += 1) {
      const latest = run.current()
      if (index >= latest.steps.length) break
      const step = latest.steps[index]
      if (step.blocked) throw new TaskStepBlocked(step.blocked, step.error ?? uncertainTaskStep)
      if (step.dispatchPending) throw new TaskStepBlocked('uncertain', uncertainTaskStep)
      if (step.status === 'completed' || step.status === 'skipped') continue
      const prior = latest.steps[index - 1]
      if (!recording && !latest.schedule && prior?.status === 'completed' && prior.failurePolicy === 'replan'
        && !prior.receiptReviewed && !prior.replanned && prior.result !== undefined && step.action === 'tool.call') {
        const available = createTaskActions().definitions()
        const producer = available.find(tool => tool.name === prior.toolName)
        if (prior.action === 'wait_until' || producer && (taskReadCanPlan(producer) || ['device.run', 'device.task_status'].includes(producer.name))) {
          if (await tryReplanningTask(run, index, available, currentPermissionEnvironment, { receipt: true })) {
            index--
            continue
          }
        }
      }
      await run.step(index, { status: 'running', startedAt: new Date().toISOString(), error: undefined })
      run.current()
      const tools = step.toolName ? createTaskActions().definitions() : []
      const definition = tools.find(item => item.name === step.toolName)
      let result: unknown
      try {
        result = await runStep(step, index)
      } catch (error) {
        if (step.failurePolicy === 'replan' && definition && taskReadCanPlan(definition) && !recording &&
          await tryReplanningTask(run, index, tools, currentPermissionEnvironment, { error })) {
          index -= 1
          continue
        }
        if (step.failurePolicy !== 'retry' || !taskReadIsRetryable(definition)
          || error instanceof TaskActionConfirmationRequired || error instanceof TaskBusinessFailure || error instanceof TaskStepBlocked) throw error
        const retries = step.retryCount ?? 0
        if (retries >= 2) throw error
        const waitUntil = Date.now() + (retries === 0 ? 700 : 2000)
        run.current()
        if (!recording) {
          await run.step(index, { status: 'pending', retryCount: retries + 1, waitUntil }, { status: 'queued', runId: undefined })
          throw abortError()
        }
        await run.step(index, { retryCount: retries + 1 })
        await waitFor(Math.max(0, waitUntil - Date.now()), signal)
        index--
        continue
      }
      const current = run.current()
      if (current.steps[index].status === 'completed') continue
      const artifact = taskArtifactFromResult(step, result)
      const artifacts = artifact ? [...current.artifacts, artifact] : current.artifacts
      await run.step(index, {
        status: 'completed', result, completedAt: new Date().toISOString(), confirmed: undefined,
        confirmationRequired: undefined, dispatchPending: undefined, waitUntil: undefined,
      }, { artifacts })
    }
    const completed = run.current()
    if (completed.steps.some(step => step.status !== 'completed' || step.blocked || step.dispatchPending)) {
      await run.commit({ status: 'failed', runId: undefined, error: '仍有步骤缺少完成记录，任务尚未全部核验。' })
      return
    }
    const recurring = nextOccurrence(completed)
    await run.commit({ status: 'completed', runId: undefined, completedAt: new Date().toISOString(), error: undefined, ...recurring })
    const after = useLibraryStore.getState().data.companion.tasks.find(item => item.id === task.id)
    if (after?.status !== 'completed' && !(recurring.schedule?.lastRun && after?.schedule?.lastRun === recurring.schedule.lastRun && after.status === 'queued')) return
    const video = completed.artifacts.findLast((artifact) => artifact.type === 'video')
    const summary = syncSummary(completed.steps[0])
    const content = summary ? completed.steps[0].title + ' · ' + summary : video ? `任务“${task.title}”已经完成。视频已保存到：${video.path}` : `任务“${task.title}”已经完成。`
    await emitTo('companion-chat', 'companion:transient-message', { role: 'companion', content }).catch(() => undefined)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return
    const latest = run.current()
    const index = latest.currentStep
    const step = latest.steps[index]
    const message = error instanceof Error ? error.message : '任务执行失败'
    if (step?.action === 'source.sync' && latest.schedule && latest.schedule.repeat !== 'once' &&
        ['BROWSER_PAGE_PENDING','BROWSER_BUSY','BROWSER_TIMEOUT','BROWSER_LOADING'].includes((error as {browserCode?:string})?.browserCode ?? '')) {
      // No observation was committed. Let transient network errors recover
      // without repeating a login challenge or granting a different account.
      if (!step.retryCount) {
        await run.step(index, { status:'pending', retryCount:1, waitUntil:Date.now()+300000, error:message },
          { status:'queued', runId:undefined, error:'暂时未取得作业列表，5 分钟后重试。' })
      } else {
        const next = nextOccurrence(latest)
        if (next.schedule) next.schedule.summary = '本次未取得列表，保留已有记录，下个周期继续'
        await run.commit({ ...next, error:undefined })
      }
      return
    }
    if (error instanceof TaskActionConfirmationRequired || error instanceof TaskDeliveryReviewRequired && !step?.delivery) {
      await run.step(index, {
        status: 'pending', startedAt: undefined, confirmed: undefined, confirmationRequired: true,
        dispatchPending: undefined, error: message,
      }, { status: 'paused', runId: undefined, error: `等待确认：${message}` })
      return
    }
    const blocked = step?.delivery ? 'waiting' : error instanceof TaskStepBlocked ? error.phase
      : step?.dispatchPending && !(error instanceof TaskBusinessFailure) ? 'uncertain' : undefined
    if (blocked || step?.failurePolicy === 'ask' || step?.failurePolicy === 'replan') {
      const reason = blocked && !(error instanceof TaskStepBlocked) ? uncertainTaskStep : message
      await run.step(index, {
        status: 'pending', startedAt: undefined, confirmed: undefined, confirmationRequired: undefined,
        dispatchPending: undefined, blocked, error: reason,
        remoteTaskId: step?.delivery?.transferId ?? (error instanceof TaskStepBlocked ? error.remoteTaskId : undefined),
      }, { status: 'paused', runId: undefined, error: reason })
    } else {
      await run.step(index, {
        status: 'failed', completedAt: new Date().toISOString(), confirmed: undefined,
        confirmationRequired: undefined, dispatchPending: undefined, error: message,
      }, { status: 'failed', runId: undefined, error: message })
    }
  } finally {
    if (recording) {
      await computer.execute({ action: 'screen_record_stop', params: { recordingId: recording.id } }, false).catch(() => undefined)
    }
    if (preparedPaths.length) {
      await computer.execute({ action: 'media_narration_cleanup', params: { paths: preparedPaths } }, false).catch(() => undefined)
    }
    audioRef.current?.pause()
    await emitTo('main', 'companion:task-speech-state', { active: false }).catch(() => undefined)
  }
}
