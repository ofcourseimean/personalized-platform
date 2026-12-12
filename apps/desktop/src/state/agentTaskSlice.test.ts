import { describe, expect, it, vi } from 'vitest'
import type { AgentTask } from '../domain/models'
import { restoreAgentTasks } from '../domain/agentTaskState'
import { createSeedLibrary } from '../domain/seed'
import { createAgentTaskSlice } from './agentTaskSlice'
import type { LibraryStore } from './libraryStoreTypes'
import type { LibraryStoreSetter } from './persistence'
import { TaskRun } from '../modules/companion/tasks/taskRun'

vi.mock('../infrastructure/libraryRepository', () => ({
  libraryRepository: { save: vi.fn().mockResolvedValue(undefined) },
}))

function task(): AgentTask {
  const timestamp = '2026-09-28T08:00:00.000Z'
  return {
    id: 'task-recording-confirm',
    title: '录屏与写入',
    goal: '确认恢复不重复写入',
    status: 'paused',
    currentStep: 3,
    artifacts: [],
    createdAt: timestamp,
    updatedAt: timestamp,
    steps: [
      { id: 'record', title: '开始录屏', action: 'screen.record_start', status: 'completed', failurePolicy: 'stop', completedAt: timestamp },
      { id: 'created', title: '创建待办', action: 'tool.call', toolName: 'todo.create', arguments: { title: '一次' }, result: { id: 'todo-1' }, status: 'completed', failurePolicy: 'ask', completedAt: timestamp },
      { id: 'speech', title: '讲解', action: 'speech.say', text: '已经创建。', status: 'completed', failurePolicy: 'stop', completedAt: timestamp },
      { id: 'confirm', title: '修改待办', action: 'tool.call', toolName: 'todo.update', arguments: { id: 'todo-1' }, status: 'pending', failurePolicy: 'ask', confirmationRequired: true },
      { id: 'stop', title: '停止录屏', action: 'screen.record_stop', status: 'pending', failurePolicy: 'stop' },
    ],
  }
}

function fixture(initial = [task()]) {
    const data = createSeedLibrary()
    data.companion.tasks = initial
    let state = { data, saveStatus: 'idle' } as LibraryStore
    const set: LibraryStoreSetter = (partial) => {
      const changes = typeof partial === 'function' ? partial(state) : partial
      state = { ...state, ...changes }
    }
    const actions = createAgentTaskSlice(() => state, set)
    state = { ...state, ...actions }
    return { actions, read: () => state.data.companion.tasks }
}

describe('agent task state', () => {
  it('restarts recording steps without replaying completed tool calls after confirmation', () => {
    const { actions, read } = fixture()
    actions.confirmAgentTaskStep('task-recording-confirm')

    const updated = read()[0]
    expect(updated).toMatchObject({ status: 'queued', currentStep: 0 })
    expect(updated.steps[0]).toMatchObject({ status: 'pending' })
    expect(updated.steps[1]).toMatchObject({ status: 'completed', result: { id: 'todo-1' } })
    expect(updated.steps[2]).toMatchObject({ status: 'pending' })
    expect(updated.steps[3]).toMatchObject({ status: 'pending', confirmed: true, confirmationRequired: false })
    expect(updated.steps[4]).toMatchObject({ status: 'pending' })
  })

  it('cannot overwrite a stopped last step with a late success', async () => {
    const initial: AgentTask = { ...task(), status: 'queued', steps: [task().steps[3]], currentStep: 0 }
    const { actions, read } = fixture([initial])
    const run = new TaskRun(initial.id, new AbortController().signal, () => read()[0], actions.updateAgentTask)
    await run.claim()
    await run.step(0, { status: 'running', dispatchPending: true })
    actions.cancelAgentTask(initial.id)
    await expect(run.commit({ status: 'completed' })).rejects.toMatchObject({ name: 'AbortError' })
    expect(read()[0]).toMatchObject({ status: 'cancelled', steps: [{ blocked: 'uncertain' }] })
  })

  it('retains active tasks even when 20 newer tasks were saved', () => {
    const { actions, read } = fixture()
    for (let index = 0; index < 23; index++) actions.addAgentTask({ ...task(), id: `history-${index}`, status: 'completed' })
    expect(read()).toHaveLength(21)
    expect(read()[0]).toMatchObject({ id: task().id, status: 'paused' })
    expect(read()[1].id).toBe('history-3')
  })

  it('advances only after the matching remote receipt and ignores a late stop result', async () => {
    const initial = task()
    initial.steps = [{ ...initial.steps[3], toolName: 'device.run', blocked: 'waiting', remoteTaskId: 'remote-a' }]
    initial.currentStep = 0
    const { actions, read } = fixture([initial])
    actions.resumeAgentTask(initial.id)
    await actions.settleAgentTaskWait(initial.id, 'remote-b', { result: { phase: 'completed' } })
    expect(read()[0]).toMatchObject({ status: 'paused', steps: [{ blocked: 'waiting' }] })
    await actions.settleAgentTaskWait(initial.id, 'remote-a', { result: { phase: 'completed' } })
    expect(read()[0]).toMatchObject({ status: 'queued', steps: [{ status: 'completed', blocked: undefined }] })

    const stopped = fixture([initial])
    stopped.actions.cancelAgentTask(initial.id)
    await stopped.actions.settleAgentTaskWait(initial.id, 'remote-a', { result: { phase: 'completed' } })
    expect(stopped.read()[0].status).toBe('cancelled')
  })
  it('resumes a read-only condition checkpoint after a process restart and blocks legacy in-flight writes', () => {
    const initial = task()
    const conditionCheck = { attempts: 3, deadline: Date.now() + 1000 }
    const [waiting, legacy] = restoreAgentTasks([
      { ...initial, status: 'running', runId: 'condition-run', currentStep: 0, steps: [
        { id: 'condition', title: '等待数据', action: 'wait_until', status: 'running', failurePolicy: 'stop', conditionCheck },
      ] },
      { ...initial, status: 'running', currentStep: 0, steps: [{ ...initial.steps[3], status: 'running' }] },
    ])
    expect(waiting).toMatchObject({ status: 'queued', runId: undefined, steps: [{ status: 'pending', conditionCheck }] })
    expect(legacy).toMatchObject({ status: 'paused', steps: [{ status: 'pending', blocked: 'uncertain' }] })
  })
})
