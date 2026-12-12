import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentTask } from '../../../domain/models'
import { createSeedLibrary } from '../../../domain/seed'
import { restoreAgentTasks } from '../../../domain/agentTaskState'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { createAgentTaskFromDraft } from '../agent/taskPlan'
import { createCompanionToolRegistry } from '../agent/tools'
import { AgentTaskRuntime } from './AgentTaskRuntime'
import { openAgentTaskWorkspace } from './taskWorkspaceEvent'
import { projectLibrary, mergeLibrary } from '../../device-sync/libraryProjection'
import { keepTaskResult } from './taskResultMemory'

const mocks = vi.hoisted(() => ({ emit: vi.fn(), save: vi.fn(), browser: vi.fn(), generate: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ emitTo: mocks.emit }))
vi.mock('../../../infrastructure/libraryRepository', () => ({ libraryRepository: { save: mocks.save } }))
vi.mock('./browserStep', () => ({ runBrowserStep: mocks.browser }))
vi.mock('../../../infrastructure/companionProvider', () => ({ createCompanionProvider: () => ({ id: 'fixture', generate: mocks.generate }) }))

function readTasks() {
  return useLibraryStore.getState().data.companion.tasks
}

function installTasks(tasks: AgentTask[]) {
  const data = createSeedLibrary()
  data.companion.tasks = tasks
  useLibraryStore.setState({ data })
}

beforeEach(() => {
  vi.useFakeTimers()
  mocks.save.mockReset().mockResolvedValue(undefined)
  mocks.emit.mockReset().mockResolvedValue(undefined)
  mocks.browser.mockReset().mockResolvedValue({ verified: true })
  mocks.generate.mockReset()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('persists a wait, lets another task advance, and wakes once in StrictMode', async () => {
  const task = createAgentTaskFromDraft({
    title: '较长等待', goal: '等待结束',
    steps: [{ title: '等 10 秒', action: 'wait', durationMs: 10_000 }],
  })
  const next = createAgentTaskFromDraft({
    title: '较短等待', goal: '等待结束',
    steps: [{ title: '等 250 毫秒', action: 'wait', durationMs: 250 }],
  })
  installTasks([task, next])
  const view = render(<StrictMode><AgentTaskRuntime /></StrictMode>)

  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(readTasks()).toMatchObject([
    { status: 'queued', steps: [{ status: 'pending', waitUntil: expect.any(Number) }] },
    { status: 'queued', steps: [{ status: 'pending', waitUntil: expect.any(Number) }] },
  ])
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(readTasks().map(item => item.status)).toEqual(['queued', 'completed'])

  view.unmount()
  render(<StrictMode><AgentTaskRuntime /></StrictMode>)
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(readTasks().map(item => item.status)).toEqual(['completed', 'completed'])
  expect(mocks.emit.mock.calls.filter(([, event]) => event === 'companion:transient-message')).toHaveLength(2)
})

it('discards a browser receipt that arrives after the user stops the last step', async () => {
  let resolveBrowser!: (value: unknown) => void
  mocks.browser.mockImplementation(() => new Promise(resolve => { resolveBrowser = resolve }))
  const task = createAgentTaskFromDraft({
    title: '浏览器查询', goal: '查看已授权网页',
    steps: [{ title: '网页查询', action: 'browser.query', text: '查看已授权网页' }],
  })
  installTasks([task])
  render(<AgentTaskRuntime />)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(mocks.browser).toHaveBeenCalledOnce()

  act(() => { useLibraryStore.getState().cancelAgentTask(task.id) })
  await act(async () => { resolveBrowser({ verified: true }) })
  expect(readTasks()[0]).toMatchObject({ status: 'cancelled', steps: [{ status: 'pending' }] })
  expect(mocks.emit.mock.calls.filter(([, event]) => event === 'companion:transient-message')).toHaveLength(0)
})

function conditionalTask() {
  return createAgentTaskFromDraft({
    title: '等待待办', goal: '出现新的待办时核对其结果',
    steps: [
      { title: '等待待办出现', action: 'wait_until', condition: {
        toolName: 'todo.list', arguments: { status: 'pending' }, path: '0.id', operator: 'nonempty', intervalMs: 5000, timeoutMs: 20000,
      } },
      { title: '再次核对', action: 'tool.call', toolName: 'todo.list', arguments: { status: 'pending', date: '{{steps.0.0.dueDate}}' } },
    ],
  }, new Date(), createCompanionToolRegistry().definitions())
}

it('resumes a saved condition after restart and passes only the completed probe result to the next step', async () => {
  const task = conditionalTask()
  installTasks([task])
  useLibraryStore.getState().data.planner.todos = []
  const view = render(<AgentTaskRuntime />)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(readTasks()[0]).toMatchObject({
    status: 'queued', currentStep: 0, steps: [{ waitUntil: expect.any(Number), conditionCheck: { attempts: 1, deadline: expect.any(Number) } }, { status: 'pending' }],
  })
  const saved = JSON.parse(JSON.stringify(readTasks())) as AgentTask[]
  view.unmount()
  const restarted = restoreAgentTasks(saved)
  installTasks(restarted)
  useLibraryStore.getState().data.planner.todos = [{
    id: 'new-todo', title: '新待办', note: '', createdAt: new Date().toISOString(), dueDate: '2026-12-13', priority: 'low', completed: false,
  }]
  render(<AgentTaskRuntime />)
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(readTasks()[0]).toMatchObject({ status: 'completed', steps: [
    { conditionCheck: { attempts: 2 }, result: [{ id: 'new-todo' }] }, { status: 'completed' },
  ] })
})

it.each(['revoke', 'cancel', 'timeout'] as const)('stops a pending condition on %s', async cause => {
  const task = conditionalTask()
  installTasks([task])
  useLibraryStore.getState().data.planner.todos = []
  render(<AgentTaskRuntime />)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(readTasks()[0].status).toBe('queued')
  if (cause === 'revoke') {
    useLibraryStore.getState().data.companion.permissions.fullAccess = false
    useLibraryStore.getState().data.companion.permissions.todos = false
  }
  if (cause === 'cancel') await act(async () => { await useLibraryStore.getState().cancelAgentTask(task.id) })
  // Advance in stages so each queued checkpoint can schedule the next tick.
  for (let index = 0; index < 4; index++) await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  const current = readTasks()[0]
  expect(current.status).toBe(cause === 'cancel' ? 'cancelled' : 'failed')
  if (cause === 'revoke') expect(current.error).toContain('未授权')
  if (cause === 'timeout') expect(current.error).toContain('截止时间')
  expect(current.steps[1].status).toBe('pending')
  expect(mocks.emit.mock.calls.some(([, event]) => event === 'companion:transient-message')).toBe(false)
})

it('runs an expanded read suffix without replaying its persisted write prefix', async () => {
  const task = createAgentTaskFromDraft({
    title: '待办与查询', goal: '只建立一次待办后核对查询',
    steps: [
      { title: '建立待办', action: 'tool.call', toolName: 'todo.create', arguments: { title: '保留这一次写入' } },
      { title: '核对状态', action: 'tool.call', toolName: 'todo.list', arguments: { status: 'old-format' }, failurePolicy: 'replan' },
    ],
  }, new Date(), new Set(['todo.create', 'todo.list']))
  installTasks([task])
  const data = useLibraryStore.getState().data
  data.companion.permissions.writePolicy = 'balanced'
  data.companion.provider.providerId = 'custom'
  data.settings.trust.externalAiProcessing = true
  mocks.generate.mockResolvedValue({ type: 'tool_call', call: { id: 'change', name: 'task.replace_read_steps', arguments: {
    replaceCount: 1, steps: [
      { title: '重新读取待办', toolName: 'todo.list', arguments: { status: 'all' } },
      { title: '查作业', toolName: 'assignment.list', arguments: { status: 'pending' } },
    ],
  } } })
  render(<AgentTaskRuntime />)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(readTasks()[0]).toMatchObject({ status: 'completed', replanCount: 1, steps: [
    { id: task.steps[0].id, status: 'completed' }, { toolName: 'todo.list', status: 'completed' }, { toolName: 'assignment.list', status: 'completed' },
  ] })
  expect(useLibraryStore.getState().data.planner.todos.filter(item => item.title === '保留这一次写入')).toHaveLength(1)
})

it('requires workspace review before using private web evidence and keeps the resulting todo on this device', async () => {
  const text = '虚构站点结果，仅用于本机私密待办'
  const task = createAgentTaskFromDraft({
    title: '查网页并加待办', goal: '将核验过的结果留在本机待办',
    steps: [
      { title: '查看网页', action: 'browser.query', text: '查看已授权站点的测试状态' },
      { title: '核对待办交接', action: 'result.deliver', source: '{{steps.0.browserResult}}', deliveryKind: 'todo' },
    ],
  })
  installTasks([task])
  mocks.browser.mockImplementation(async (_step, _signal, _guard, collect) => {
    collect({ text, assertAuthority: () => {} })
    return { verified: true, browserResult: 'local' }
  })
  render(<AgentTaskRuntime />)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(readTasks()[0]).toMatchObject({ status: 'paused', currentStep: 1, steps: [
    { status: 'completed', result: { browserResult: 'local' } }, { confirmationRequired: true },
  ] })
  expect(JSON.stringify(readTasks())).not.toContain(text)
  expect(useLibraryStore.getState().data.planner.todos).toEqual([])
  await act(async () => { await useLibraryStore.getState().confirmAgentTaskStep(task.id) })
  expect(readTasks()[0].status).toBe('paused')
  act(() => openAgentTaskWorkspace(task.id))
  expect(screen.getByText(text)).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: '本机待办标题' }), { target: { value: '现场核验' } })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '保存到本机待办' }))
    await vi.advanceTimersByTimeAsync(0)
  })
  const { data } = useLibraryStore.getState()
  expect(data.planner.todos).toMatchObject([{ title: '现场核验', note: text, taskPrivateNote: true }])
  expect(readTasks()[0].status).toBe('completed')
  expect(JSON.stringify(readTasks())).not.toContain(text)
  expect(JSON.stringify(mocks.emit.mock.calls)).not.toContain(text)
  expect(JSON.stringify(mocks.generate.mock.calls)).not.toContain(text)
  const projection = projectLibrary(data)
  expect(JSON.stringify(projection)).not.toContain(text)
  expect(mergeLibrary(data, projection).planner.todos).toEqual(data.planner.todos)
})

it.each(['skipped', 'ahead'] as const)('does not announce completion from a %s checkpoint', async kind => {
  const task = createAgentTaskFromDraft({ title: '检查点', goal: '核对执行记录', steps: [
    { title: '第一个步骤', action: 'wait', durationMs: 250 },
    { title: '第二个步骤', action: 'wait', durationMs: 250 },
  ] })
  if (kind === 'skipped') task.steps[0].status = task.steps[1].status = 'skipped'
  else task.currentStep = 1
  installTasks([task])
  render(<AgentTaskRuntime />)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(readTasks()[0].status).toBe(kind === 'skipped' ? 'failed' : 'paused')
  expect(mocks.emit.mock.calls.some(([, event]) => event === 'companion:transient-message')).toBe(false)
})

it.each(['revoke', 'expire'] as const)('removes an open task preview when its result is no longer authorized (%s)', async change => {
  const task = createAgentTaskFromDraft({ title: '网页交接', goal: '核对本机结果', steps: [
    { title: '查询网页', action: 'browser.query', text: '查询页面数据' },
    { title: '确认目标', action: 'result.deliver', source: '{{steps.0.browserResult}}', deliveryKind: 'todo' },
  ] })
  task.steps[0].status = 'completed'
  task.currentStep = 1
  task.status = 'paused'
  task.steps[1].confirmationRequired = true
  installTasks([task])
  const text = '授权到期后不应保留这段预览'
  keepTaskResult(task.id, task.steps[0].id, { text, assertAuthority() {
    if (!useLibraryStore.getState().data.companion.permissions.fullAccess) throw new Error('已撤销')
  } })
  render(<AgentTaskRuntime />)
  act(() => openAgentTaskWorkspace(task.id))
  expect(screen.getByText(text)).toBeTruthy()
  if (change === 'revoke') act(() => useLibraryStore.getState().setCompanionPermissions({ fullAccess: false }))
  else await act(async () => { await vi.advanceTimersByTimeAsync(20 * 60_000) })
  expect(screen.queryByText(text)).toBeNull()
  expect(screen.queryByRole('button', { name: '保存到本机待办' })).toBeNull()
  expect(screen.getByRole('button', { name: '重新查询' })).toBeTruthy()
})
