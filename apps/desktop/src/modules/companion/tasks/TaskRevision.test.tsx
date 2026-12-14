import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { restoreAgentTasks } from '../../../domain/agentTaskState'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { createAgentTaskFromDraft } from '../agent/taskPlan'
import { createCompanionToolRegistry } from '../agent/tools'
import { AgentTaskRuntime } from './AgentTaskRuntime'
import { openAgentTaskWorkspace } from './taskWorkspaceEvent'

const generate = vi.hoisted(() => vi.fn())
const activeDevice = vi.hoisted(() => vi.fn())
vi.mock('../../device-link/runtime', () => ({ getActiveDeviceLink: activeDevice }))
vi.mock('@tauri-apps/api/event', () => ({ emitTo: async () => {} }))
vi.mock('../../../infrastructure/libraryRepository', () => ({ libraryRepository: { save: async () => {} } }))
vi.mock('../../../infrastructure/companionProvider', () => ({
  createCompanionProvider: () => ({ id: 'fixture', generate }),
}))
const read = { title: '读取待办', toolName: 'todo.list', arguments: { status: 'pending' } }
const create = (title: string) => ({ title: '新增', toolName: 'todo.create', arguments: { title } })
const taskState = () => useLibraryStore.getState().data.companion.tasks[0]
const todos = () => useLibraryStore.getState().data.planner.todos
function install() {
  const data = createSeedLibrary()
  data.companion.provider.providerId = 'custom'
  data.settings.trust.externalAiProcessing = true
  data.companion.permissions.writePolicy = 'balanced'
  data.companion.tasks = [createAgentTaskFromDraft({
    title: '核对任务', goal: '查看当天待办，若无记录就查询全部待办，再分别建立收拾行李和预订车票',
    steps: [
      { ...read, action: 'tool.call', arguments: { date: '2026-12-20' }, failurePolicy: 'replan' },
      { ...read, action: 'tool.call' },
    ],
  }, new Date(), createCompanionToolRegistry().definitions())]
  useLibraryStore.setState({ data })
}
function proposal(steps: unknown[]) {
  return { type: 'tool_call', call: { id: 'edit', name: 'task.revise_steps', arguments: { replaceCount: 1, steps } } }
}
async function settle() {
  await act(async () => { await vi.advanceTimersByTimeAsync(0); await vi.dynamicImportSettled() })
}
beforeEach(() => { vi.useFakeTimers(); generate.mockReset(); activeDevice.mockReset(); install() })
afterEach(() => { cleanup(); vi.useRealTimers() })

it('reviews a successful empty result, and requires exact one-step approval even with balanced permissions', async () => {
  const id = taskState().id
  generate.mockResolvedValue(proposal([read, create('收拾行李'), create('预订车票')]))
  render(<AgentTaskRuntime />)
  await settle()
  expect(taskState()).toMatchObject({ status: 'paused', currentStep: 2, steps: [
    { status: 'completed', result: [], receiptReviewed: true }, { status: 'completed' },
    { confirmationRequired: true }, { status: 'pending' },
  ] })
  expect(generate).toHaveBeenCalledOnce()
  expect(JSON.parse(generate.mock.calls[0][0].messages[1].content).completed[0]).toMatchObject({ observedItems: 0, empty: true })
  expect(todos()).toHaveLength(0)
  // A stale chat confirm event does not substitute for inspecting resolved arguments.
  await act(async () => { await useLibraryStore.getState().confirmAgentTaskStep(id) })
  await settle()
  expect(taskState().status).toBe('paused')
  expect(todos()).toHaveLength(0)
  act(() => openAgentTaskWorkspace(id))
  await settle()
  expect(screen.getByLabelText('核对调整后的步骤').querySelector('pre')?.textContent).toContain('收拾行李')
  fireEvent.click(screen.getByRole('button', { name: '仅允许此步并继续' }))
  await settle()
  expect(todos().map(item => item.title)).toEqual(['收拾行李'])
  expect(taskState()).toMatchObject({ status: 'paused', currentStep: 3 })
  expect(screen.getByLabelText('核对调整后的步骤').querySelector('pre')?.textContent).toContain('预订车票')
  fireEvent.click(screen.getByRole('button', { name: '仅允许此步并继续' }))
  await settle()
  expect(taskState().status).toBe('completed')
  expect(todos().map(item => item.title).sort()).toEqual(['收拾行李', '预订车票'].sort())
  expect(generate).toHaveBeenCalledOnce()
})

it('resumes a revised wait without regenerating steps or extending the deadline after restart', async () => {
  generate.mockResolvedValue(proposal([{ ...read, condition: { operator: 'nonempty', intervalMs: 5000, timeoutMs: 10000 } },
    create('收拾行李')]))
  const view = render(<AgentTaskRuntime />)
  await settle()
  expect(taskState()).toMatchObject({ status: 'queued', currentStep: 1 })
  const deadline = taskState().steps[1].conditionCheck?.deadline
  expect(deadline).toEqual(Date.now() + 10000)
  const restarted = restoreAgentTasks(JSON.parse(JSON.stringify([taskState()])))
  view.unmount()
  const { data } = useLibraryStore.getState()
  useLibraryStore.setState({ data: { ...data, companion: { ...data.companion, tasks: restarted } } })
  render(<AgentTaskRuntime />)
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(taskState().steps[1].conditionCheck).toEqual({ deadline, attempts: 2 })
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(taskState()).toMatchObject({ status: 'failed', currentStep: 1 })
  expect(taskState().error).toContain('截止时间')
  expect(todos()).toHaveLength(0)
  expect(generate).toHaveBeenCalledOnce()
})

it.each(['unrelated', 'revoked', 'malformed'])('stops a %s revision without touching the verified prefix', async reason => {
  generate.mockImplementation(async () => {
    if (reason === 'revoked') useLibraryStore.getState().data.companion.permissions.fullAccess = false
    if (reason === 'malformed') return { type: 'text', text: '已经执行完成' }
    return proposal([read, create(reason === 'unrelated' ? '创建另一件事' : '收拾行李')])
  })
  render(<AgentTaskRuntime />)
  await settle()
  expect(taskState()).toMatchObject({ status: 'paused', currentStep: 1, steps: [
    { status: 'completed' }, { status: 'pending', toolName: 'todo.list' },
  ] })
  expect(todos()).toHaveLength(0)
  expect(generate).toHaveBeenCalledOnce()
})

it('keeps the original plan after an explicit review, without repeating the successful query', async () => {
  generate.mockResolvedValue({ type: 'text', text: 'keep' })
  render(<AgentTaskRuntime />)
  await settle()
  expect(taskState()).toMatchObject({ status: 'completed', receiptReviewCount: 1, steps: [
    { status: 'completed', receiptReviewed: true }, { status: 'completed' },
  ] })
  expect(generate).toHaveBeenCalledOnce()
})

it('prevents a proposed write from duplicating a preserved pending operation', async () => {
  const task = taskState()
  task.steps.push({ ...task.steps[1], ...create('收拾行李'), id: 'existing' })
  generate.mockResolvedValue(proposal([read, create('收拾行李')]))
  render(<AgentTaskRuntime />)
  await settle()
  expect(taskState()).toMatchObject({ status: 'paused', currentStep: 1 })
  expect(taskState().steps.at(-1)?.id).toBe('existing')
  expect(todos()).toHaveLength(0)
})

function installExpiredWait() {
  const task = taskState()
  task.status = 'paused'
  task.updatedAt = new Date(Date.now() - 5 * 86400_000).toISOString()
  Object.assign(task.steps[0], { toolName: 'device.run', arguments: { action: 'find_file', goal: '报告' },
    remoteTaskId: 'sent-once', blocked: 'waiting' })
  return task
}

it('restores an already verified file receipt at startup even after the polling deadline', async () => {
  installExpiredWait()
  const taskProgress = vi.fn(async () => ({
    task: { payload: { type: 'task', action: 'find_file' }, phase: 'completed', answer: '收到',
      route: { id: 'sent-once', from: 'local', expires: Date.now() - 1000 } },
    file: { payload: { type: 'file', name: '报告.pdf' }, transfer: 'verified', savedPath: '报告.pdf', route: { expires: Date.now() - 1000 } },
  }))
  activeDevice.mockReturnValue({ getSnapshot: () => ({ ready: true, me: 'local' }), taskProgress })
  generate.mockResolvedValue({ type: 'text', text: 'keep' })
  render(<AgentTaskRuntime />)
  await settle()
  expect(taskProgress).toHaveBeenCalledOnce()
  expect(taskState().steps[0]).toMatchObject({ status: 'completed', result: { file: { savedPath: '报告.pdf' } } })
  expect(taskState().status).toBe('completed')
})

it('stops polling missing offline receipts and refuses to replay an unverified dispatch', async () => {
  const task = installExpiredWait()
  render(<AgentTaskRuntime />)
  await settle()
  expect(taskState().steps[0].blocked).toBe('uncertain')
  await act(async () => { await useLibraryStore.getState().resumeAgentTask(task.id) })
  expect(taskState().status).toBe('paused')
  expect(generate).not.toHaveBeenCalled()
})

it('reserves failure recovery after two successful keep decisions', async () => {
  const task = taskState()
  const step = task.steps[0]
  task.steps = [step, { ...step, id: 'another', arguments: { date: '2026-12-21' } },
    { ...step, id: 'missing', arguments: { date: '{{steps.0.0.date}}' } }]
  generate.mockResolvedValueOnce({ type: 'text', text: 'keep' }).mockResolvedValueOnce({ type: 'text', text: 'keep' })
    .mockResolvedValue(proposal([read]))
  render(<AgentTaskRuntime />)
  await settle()
  expect(generate.mock.calls.map(([r]) => JSON.parse(r.messages[1].content).failed.reason))
    .toEqual(['receipt', 'receipt', 'missing_reference'])
  expect(taskState()).toMatchObject({ status: 'completed', receiptReviewCount: 2, replanCount: 1 })
})

it('recovers an interrupted read-only review without replaying its producer', async () => {
  generate.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue({ type: 'text', text: 'keep' })
  const view = render(<AgentTaskRuntime />)
  await settle()
  const snapshot = JSON.parse(JSON.stringify(taskState()))
  expect(snapshot).toMatchObject({ currentStep: 1, receiptReviewCount: 1 })
  expect(snapshot.steps[0].receiptReviewed).toBeUndefined()
  view.unmount()
  const { data } = useLibraryStore.getState()
  const [task] = restoreAgentTasks([snapshot])
  expect(task.status).toBe('paused')
  useLibraryStore.setState({ data: { ...data, companion: { ...data.companion, tasks: [task] } } })
  await useLibraryStore.getState().resumeAgentTask(task.id)
  render(<AgentTaskRuntime />)
  await settle()
  expect(taskState()).toMatchObject({ status: 'completed', receiptReviewCount: 2 })
  expect(taskState().steps[0]).toMatchObject({ completedAt: snapshot.steps[0].completedAt, receiptReviewed: true })
  expect(generate).toHaveBeenCalledTimes(2)
})
