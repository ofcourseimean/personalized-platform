import { StrictMode } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentTask } from '../../../domain/models'
import { createSeedLibrary } from '../../../domain/seed'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { createAgentTaskFromDraft } from '../agent/taskPlan'
import { AgentTaskRuntime } from './AgentTaskRuntime'

const mocks = vi.hoisted(() => ({ emit: vi.fn(), save: vi.fn(), browser: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ emitTo: mocks.emit }))
vi.mock('../../../infrastructure/libraryRepository', () => ({ libraryRepository: { save: mocks.save } }))
vi.mock('./browserStep', () => ({ runBrowserStep: mocks.browser }))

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
