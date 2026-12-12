import { emitTo } from '@tauri-apps/api/event'
import { getAllWindows, getCurrentWindow } from '@tauri-apps/api/window'
import type { AgentTaskArtifact, AgentTaskStep } from '../../../domain/models'
import { createComputerService } from '../../../infrastructure/computerService'
import { createCompanionProvider } from '../../../infrastructure/companionProvider'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { createPrivacyProtectedProvider } from '../../privacy'
import { assertExternalAiAllowed } from '../../trust/trustPolicy'
import { viewForAgentDestination } from '../agent/featureContract'
import { AgentPermissionEngine } from '../agent/permission'
import { buildAgentAccess, buildAgentContext } from '../agent/context'
import { TaskActionConfirmationRequired, TaskActionRegistry, taskReadIsRetryable } from '../agent/taskActionRegistry'
import { uncertainTaskStep } from '../../../domain/agentTaskState'
import { TaskBusinessFailure, TaskStepBlocked } from '../../task-kernel/taskOutcome'
import { TaskRun, taskAbortError, waitForTaskRead } from './taskRun'
import { proposeReadStep, replanCandidates, taskReplanLimit } from '../agent/taskReplan'
import { createCompanionToolRegistry } from '../agent/tools'
import { createLiveCompanionApplicationServices } from '../liveApplicationServices'
import { prepareSpeech, playAudio, resultRecord, waitFor, type RecordingContext } from './taskMedia'
import { nextOccurrence } from './taskSchedule'
import { runBrowserStep } from './browserStep'

const isTauri = () => '__TAURI_INTERNALS__' in window

const abortError = taskAbortError

export function taskById(id: string) {
  return useLibraryStore.getState().data.companion.tasks.find((task) => task.id === id)
}

function currentPermissionEnvironment() {
  const state = useLibraryStore.getState()
  return {
    modules: state.data.settings.modules,
    policy: { autoAllow: ['read', 'presentation'] as ('read' | 'presentation')[] },
    resourcePermissions: state.data.companion.permissions,
    computer: state.data.companion.computer,
    access: buildAgentAccess(state.data, state.temporaryCompanionWorkIds),
  }
}

async function tryReplacingReadStep(run: TaskRun, index: number, tools: ReturnType<TaskActionRegistry['definitions']>) {
  const task = run.current()
  const currentStep = task.steps[index]
  const definition = tools.find(tool => tool.name === currentStep.toolName)
  if (!definition || !taskReadIsRetryable(definition) || !replanCandidates(tools, definition).length
    || task.schedule || (task.replanCount ?? 0) >= taskReplanLimit) return false
  const data = useLibraryStore.getState().data
  const config = data.companion.provider
  const trust = data.settings.trust
  if (config.providerId === 'mock' || !trust.externalAiProcessing) return false
  await run.commit({ replanCount: (task.replanCount ?? 0) + 1, error: '正在调整当前查询步骤…' })
  const checkAllowed = () => {
    run.current()
    const live = useLibraryStore.getState().data
    assertExternalAiAllowed(config.providerId, live.settings.trust, 'companion')
    if (live.companion.provider !== config || live.settings.trust !== trust) throw new Error('模型或隐私配置已变更。')
  }
  const context = buildAgentContext(data, currentPermissionEnvironment().access)
  try {
    const signal = AbortSignal.any([run.signal, AbortSignal.timeout(45_000)])
    const step = await waitForTaskRead(() => proposeReadStep({
      task, index, tools, signal,
      context: { page: 'task-replan', companion: context.companion, localTime: context.localTime },
      permissions: new AgentPermissionEngine(currentPermissionEnvironment),
      provider: createPrivacyProtectedProvider(createCompanionProvider(config), {
        trust, destination: config.providerId, purpose: '调整任务步骤', assertAllowed: checkAllowed,
        requestReview: async () => false,
      }),
    }), signal)
    checkAllowed()
    await run.step(index, step, { error: undefined })
    return true
  } catch {
    run.current()
    return false
  }
}

export async function executeTask(run: TaskRun, audioRef: { current?: HTMLAudioElement }) {
  const { signal } = run
  await run.claim()
  const task = run.current()
  const recordingPlan = task.steps.some(step => step.action === 'screen.record_start')
  const prepared = recordingPlan ? await prepareSpeech(task, signal) : undefined
  const addArtifact = async (artifact: Omit<AgentTaskArtifact, 'id' | 'createdAt'>) => {
    const current = run.current()
    await run.commit({
      artifacts: [...current.artifacts, { ...artifact, id: `task-artifact-${crypto.randomUUID()}`, createdAt: new Date().toISOString() }],
    })
  }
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
    if (step.action === 'browser.query') return runBrowserStep(step, signal, () => { run.current() })
    if (step.action === 'tool.call') {
      return createTaskActions().execute(step, run.current(), index, { signal, beforeDispatch: markDispatch })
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
      recording = { id: result.recordingId, path: result.path, startedAt: performance.now(), narration: [] }
      return
    }
    if (!recording) throw new Error('当前没有由这个任务启动的录屏')
    const recordingForStep = recording
    await markDispatch()
    const stopped = resultRecord(await computer.execute({ action: 'screen_record_stop', params: { recordingId: recording.id } }, false))
    const rawPath = typeof stopped.path === 'string' ? stopped.path : recording.path
    recording = undefined
    run.current()
    if (recordingForStep.narration.length) {
      const composed = resultRecord(await computer.execute({
        action: 'media_narration_compose',
        params: { sourcePath: rawPath, segments: recordingForStep.narration },
      }, false))
      const path = typeof composed.path === 'string' ? composed.path : undefined
      if (!path) throw new Error('音画合成没有返回文件路径')
      await addArtifact({ type: 'video', label: '带伙伴旁白的视频', path })
    } else {
      await addArtifact({ type: 'video', label: '任务录屏', path: rawPath })
    }
  }

  const preparedPaths = [...(prepared?.values() ?? [])].flatMap((item) => item.path ? [item.path] : [])
  try {
    await run.commit({ status: 'running' })
    const first = Math.max(0, run.current().currentStep)
    for (let index = first; index < task.steps.length; index += 1) {
      const latest = run.current()
      const step = latest.steps[index]
      if (step.status === 'completed' || step.status === 'skipped') continue
      if (step.blocked) throw new TaskStepBlocked(step.blocked, step.error ?? uncertainTaskStep)
      await run.step(index, { status: 'running', startedAt: new Date().toISOString(), error: undefined })
      run.current()
      const tools = step.toolName ? createTaskActions().definitions() : []
      const definition = tools.find(item => item.name === step.toolName)
      let result: unknown
      try {
        result = await runStep(step, index)
      } catch (error) {
        if (step.failurePolicy === 'replan' && !(error instanceof TaskStepBlocked || error instanceof TaskActionConfirmationRequired)
          && await tryReplacingReadStep(run, index, tools)) {
          index -= 1
          continue
        }
        if (step.failurePolicy !== 'retry' || !taskReadIsRetryable(definition) || error instanceof TaskActionConfirmationRequired) throw error
        run.current()
        await waitFor(700, signal)
        run.current()
        result = await runStep(step, index)
      }
      const current = run.current()
      let artifacts = current.artifacts
      if (result && typeof result === 'object' && 'path' in result && typeof result.path === 'string') {
        const path = result.path
        artifacts = [...artifacts, {
          id: `task-artifact-${crypto.randomUUID()}`, type: /\.(?:mp3|wav|m4a)$/i.test(path) ? 'audio' : 'file',
          path, label: step.title, createdAt: new Date().toISOString(),
        }]
      }
      await run.step(index, {
        status: 'completed', result, completedAt: new Date().toISOString(), confirmed: undefined,
        confirmationRequired: undefined, dispatchPending: undefined,
      }, { artifacts })
    }
    const completed = run.current()
    const recurring = nextOccurrence(completed)
    await run.commit({ status: 'completed', runId: undefined, completedAt: new Date().toISOString(), error: undefined, ...recurring })
    const after = taskById(task.id)
    if (after?.status !== 'completed' && !(recurring.schedule?.lastRun && after?.schedule?.lastRun === recurring.schedule.lastRun && after.status === 'queued')) return
    const video = completed.artifacts.findLast((artifact) => artifact.type === 'video')
    const content = video ? `任务“${task.title}”已经完成。视频已保存到：${video.path}` : `任务“${task.title}”已经完成。`
    await emitTo('companion-chat', 'companion:transient-message', { role: 'companion', content }).catch(() => undefined)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return
    const latest = run.current()
    const index = latest.currentStep
    const step = latest.steps[index]
    const message = error instanceof Error ? error.message : '任务执行失败'
    if (error instanceof TaskActionConfirmationRequired) {
      await run.step(index, {
        status: 'pending', startedAt: undefined, confirmed: undefined, confirmationRequired: true,
        dispatchPending: undefined, error: message,
      }, { status: 'paused', runId: undefined, error: `等待确认：${message}` })
      return
    }
    const blocked = error instanceof TaskStepBlocked ? error.phase
      : step?.dispatchPending && !(error instanceof TaskBusinessFailure) ? 'uncertain' : undefined
    if (blocked || step?.failurePolicy === 'ask' || step?.failurePolicy === 'replan') {
      const reason = blocked && !(error instanceof TaskStepBlocked) ? uncertainTaskStep : message
      await run.step(index, {
        status: 'pending', startedAt: undefined, confirmed: undefined, confirmationRequired: undefined,
        dispatchPending: undefined, blocked, error: reason,
        remoteTaskId: error instanceof TaskStepBlocked ? error.remoteTaskId : undefined,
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
