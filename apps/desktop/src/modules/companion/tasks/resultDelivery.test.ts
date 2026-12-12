import { expect, it, vi } from 'vitest'
import { createAgentTaskFromDraft } from '../agent/taskPlan'
import { restoreAgentTasks } from '../../../domain/agentTaskState'
import { approveDelivery, deliveryReceipt, runResultDelivery } from './resultDelivery'
import { approveTaskResult, consumeTaskResultApproval, forgetTaskResults, keepTaskResult, localTaskResult } from './taskResultMemory'
import { createSeedLibrary } from '../../../domain/seed'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { TaskRun } from './taskRun'

const connection = vi.hoisted(() => ({ current: vi.fn() }))
vi.mock('../../device-link/runtime', async importOriginal => ({
  ...await importOriginal<typeof import('../../device-link/runtime')>(),
  getActiveDeviceLink: connection.current,
}))
vi.mock('../../../infrastructure/libraryRepository', () => ({ libraryRepository: { save: async () => {} } }))

function taskFixture() {
  const task = createAgentTaskFromDraft({ title: '接续测试', goal: '把结果交给配对设备', steps: [
    { title: '查看测试网页', action: 'browser.query', text: '查看测试网页的状态' },
    { title: '交接', action: 'result.deliver', deliveryKind: 'device', source: '{{steps.0.browserResult}}' },
  ] })
  task.steps[0].status = 'completed'
  task.steps[1].confirmationRequired = true
  task.currentStep = 1
  task.status = 'paused'
  return task
}

it('binds one-time approval to the exact current result and clears it on revocation', () => {
  const task = taskFixture()
  let allowed = true
  const assertAuthority = () => { if (!allowed) throw new Error('权限已撤销') }
  const source = task.steps[0]
  const target = { kind: 'device' as const, recipient: 'peer-B', publicKey: 'key-B', name: '设备 B' }
  keepTaskResult(task.id, source.id, { text: '已核验结果一', assertAuthority })
  expect(approveTaskResult(task, localTaskResult(task)!.id, target)).toBe(true)
  keepTaskResult(task.id, source.id, { text: '已核验结果二', assertAuthority })
  expect(consumeTaskResultApproval(task)).toBeUndefined()
  expect(approveTaskResult(task, localTaskResult(task)!.id, target)).toBe(true)
  allowed = false
  expect(consumeTaskResultApproval(task)).toBeUndefined()
  expect(localTaskResult(task)).toBeUndefined()
  forgetTaskResults(task.id)
})

it('awaits the original device receipt across restart and verifies its exact endpoints', () => {
  const task = taskFixture()
  task.status = 'running'
  task.steps[1] = { ...task.steps[1], status: 'running', dispatchPending: true, delivery: {
    transferId: 'file-1', sender: 'device-a', recipient: 'device-b', expires: Date.now() + 20_000,
  } }
  const [restored] = restoreAgentTasks([task])
  expect(restored).toMatchObject({ status: 'paused', steps: [{}, { blocked: 'waiting', remoteTaskId: 'file-1' }] })
  const receipt = { id: 'file-1', from: 'device-a', to: 'device-b', file: true, transfer: 'uploaded', expires: Date.now() + 20_000 }
  expect(deliveryReceipt(restored, receipt)).toBeUndefined()
  expect(deliveryReceipt(restored, { ...receipt, to: 'device-c', transfer: 'verified' })).toBeUndefined()
  expect(deliveryReceipt(restored, { ...receipt, transfer: 'verified' })).toEqual({ result: { verified: true, kind: 'device' } })
})

it('saves the transfer id before offering exactly one file to the reviewed peer', async () => {
  const task = taskFixture()
  const source = task.steps[0]
  const text = '网页核验正文，仅用于已选设备'
  const data = createSeedLibrary()
  data.companion.tasks = [task]
  useLibraryStore.setState({ data })
  const target = { kind: 'device' as const, recipient: 'peer-B', publicKey: 'key-B', name: '设备 B' }
  const read = () => useLibraryStore.getState().data.companion.tasks[0]
  const transfer = vi.fn(async () => {})
  const offer = vi.fn(async (_recipient, file: File, _parent, options: { id: string; assertAllowed(): void }) => {
    options.assertAllowed()
    expect(read().steps[1]).toMatchObject({ dispatchPending: true, delivery: { transferId: options.id, recipient: 'peer-B' } })
    expect(file.name).toBe('网页查询结果.txt')
    expect(file.size).toBe(new TextEncoder().encode(text).length)
  })
  connection.current.mockReturnValue({ getSnapshot: () => ({ me: 'peer-A', peers: [{ id: 'peer-B', name: '设备 B', identity: { publicKey: 'key-B' } }] }), subscribe: () => () => {}, offer, files: { transfer } })
  try {
    keepTaskResult(task.id, source.id, { text, assertAuthority: () => {} })
    await approveDelivery(task.id, localTaskResult(task)!.id, target)
    const run = new TaskRun(task.id, new AbortController().signal, read, useLibraryStore.getState().updateAgentTask)
    await run.claim()
    await run.step(1, { status: 'running' }, { status: 'running' })
    await expect(runResultDelivery(run, 1)).rejects.toMatchObject({ phase: 'waiting' })
    expect(offer).toHaveBeenCalledTimes(1)
    expect(offer.mock.calls[0][0]).toBe('peer-B')
    expect(transfer).toHaveBeenCalledWith(read().steps[1].delivery!.transferId, expect.any(AbortSignal))
    expect(JSON.stringify(read())).not.toContain(text)
  } finally {
    connection.current.mockReset()
    forgetTaskResults(task.id)
  }
})

it('aborts and retracts the existing file offer if access is revoked while uploading', async () => {
  const task = taskFixture()
  const data = createSeedLibrary()
  data.companion.tasks = [task]
  useLibraryStore.setState({ data })
  const target = { kind: 'device' as const, recipient: 'peer-B', publicKey: 'key-B', name: '设备 B' }
  const read = () => useLibraryStore.getState().data.companion.tasks[0]
  const offer = vi.fn(async () => {})
  const transfer = vi.fn(async (_id: string, signal: AbortSignal) => {
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
  })
  const cancel = vi.fn(async () => {})
  connection.current.mockReturnValue({ getSnapshot: () => ({ me: 'peer-A', peers: [{ id: 'peer-B', name: '设备 B', identity: { publicKey: 'key-B' } }] }), subscribe: () => () => {}, offer, files: { transfer, cancel } })
  try {
    keepTaskResult(task.id, task.steps[0].id, { text: '已核验结果', assertAuthority() {
      if (!useLibraryStore.getState().data.companion.permissions.fullAccess) throw new Error('权限被撤销')
    } })
    await approveDelivery(task.id, localTaskResult(task)!.id, target)
    const run = new TaskRun(task.id, new AbortController().signal, read, useLibraryStore.getState().updateAgentTask)
    await run.claim()
    await run.step(1, { status: 'running' }, { status: 'running' })
    const pending = expect(runResultDelivery(run, 1)).rejects.toMatchObject({ phase: 'waiting' })
    await vi.waitFor(() => expect(transfer).toHaveBeenCalledOnce())
    useLibraryStore.getState().setCompanionPermissions({ fullAccess: false })
    await pending
    expect(offer).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledExactlyOnceWith(read().steps[1].delivery!.transferId)
  } finally {
    connection.current.mockReset()
    forgetTaskResults(task.id)
  }
})
