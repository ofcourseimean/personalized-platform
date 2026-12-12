import { FILE_TTL } from '@yiyu/sync'
import type { AgentTask } from '../../../domain/models'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { getActiveDeviceLink } from '../../device-link/runtime'
import { detectPrivacy } from '../../privacy'
import { TaskDeliveryReviewRequired, TaskStepBlocked } from '../../task-kernel/taskOutcome'
import { taskDeliverySource } from '../../task-kernel/taskDelivery'
import { AgentPermissionEngine } from '../agent/permission'
import { buildAgentAccess } from '../agent/context'
import { createCompanionToolRegistry } from '../agent/tools'
import { runBrowserStep } from './browserStep'
import type { TaskRun } from './taskRun'
import { approveTaskResult, consumeTaskResultApproval, keepTaskResult, type DeliveryTarget } from './taskResultMemory'

function currentTodoPermission(title: string) {
  const state = useLibraryStore.getState()
  const definition = createCompanionToolRegistry().lookup('todo.create')!.definition
  const decision = new AgentPermissionEngine({
    modules: state.data.settings.modules,
    policy: { autoAllow: [] },
    resourcePermissions: state.data.companion.permissions,
    access: buildAgentAccess(state.data, state.temporaryCompanionWorkIds),
  }).check(definition, { title })
  if (!decision.allowed && !decision.requiresConfirmation) throw new TaskDeliveryReviewRequired(decision.reason)
}

export async function approveDelivery(taskId: string, resultId: string, target: DeliveryTarget) {
  const state = useLibraryStore.getState()
  const task = state.data.companion.tasks.find(item => item.id === taskId)
  if (!task || !approveTaskResult(task, resultId, target)) throw new Error('这次确认已失效，请重新核对。')
  if (!await state.queueAgentTaskDelivery(taskId, task.steps[task.currentStep].id)) throw new Error('交接检查点未确认保存。')
}

export async function refreshDeliveryResult(taskId: string, signal: AbortSignal) {
  const read = () => useLibraryStore.getState().data.companion.tasks.find(item => item.id === taskId)
  const task = read()
  const source = task && taskDeliverySource(task)
  const step = task?.steps[task.currentStep]
  if (!source || !step?.confirmationRequired || task?.status !== 'paused') throw new Error('这项任务未在等待核对。')
  const assertAllowed = () => {
    const live = read()
    if (live?.status !== 'paused' || live.steps[live.currentStep]?.id !== step.id) throw new Error('任务目标已经变化。')
  }
  await runBrowserStep(source, signal, assertAllowed, result => keepTaskResult(taskId, source.id, result))
}

export async function runResultDelivery(run: TaskRun, index: number) {
  const task = run.current()
  const step = task.steps[index]
  const approved = consumeTaskResultApproval(task)
  if (!approved) throw new TaskDeliveryReviewRequired('请在任务工作区核对网页结果与交接目标。')
  const { result, target } = approved
  result.assertAuthority()
  if (target.kind === 'todo') {
    const title = target.title.trim()
    if (!title || title.length > 100 || detectPrivacy(title).some(finding => finding.severity === 'secret')) throw new TaskDeliveryReviewRequired('待办标题无效。')
    currentTodoPermission(title)
    const saved = await useLibraryStore.getState().finishAgentTaskTodo(task.id, run.runId, step.id, title, result.text)
    if (!saved) throw new TaskStepBlocked('uncertain', '待办保存回执未确认，请到待办列表核对。')
    return
  }
  const client = getActiveDeviceLink()
  if (!client) throw new TaskDeliveryReviewRequired('设备联动未连接，请重新核对目标。')
  const assertTarget = () => {
    result.assertAuthority()
    const peer = client.getSnapshot().peers.find(item => item.id === target.recipient)
    if (result.expires <= Date.now() || getActiveDeviceLink() !== client || peer?.identity?.publicKey !== target.publicKey || peer.name !== target.name) {
      throw new TaskDeliveryReviewRequired('配对设备身份已变化，请重新选择。')
    }
  }
  const checkRecipient = () => {
    run.current()
    assertTarget()
  }
  checkRecipient()
  const id = crypto.randomUUID()
  const delivery = { transferId: id, sender: client.getSnapshot().me, recipient: target.recipient, expires: Date.now() + FILE_TTL }
  await run.step(index, { dispatchPending: true, delivery })
  try {
    await client.offer(target.recipient, new File([result.text], '网页查询结果.txt', { type: 'text/plain' }), undefined, {
      id, signal: run.signal, assertAllowed: checkRecipient,
    })
  } catch {
    run.current()
    const row = await client.row(id).catch(() => 'unknown' as const)
    if (!row) {
      await run.step(index, { dispatchPending: undefined, delivery: undefined })
      throw new TaskDeliveryReviewRequired('未建立文件传输，请重新核对交接。')
    }
    if (row === 'unknown') throw new TaskStepBlocked('waiting', '正在核对本次文件传输，暂不再次发送。', id)
  }
  const revoked = new AbortController()
  const checkRevocation = () => {
    try { assertTarget() }
    catch { revoked.abort() }
  }
  const unsubscribeStore = useLibraryStore.subscribe(checkRevocation)
  const unsubscribeLink = client.subscribe(checkRevocation)
  const timer = setTimeout(checkRevocation, Math.max(0, result.expires - Date.now()))
  try {
    checkRevocation()
    if (!revoked.signal.aborted) await client.files.transfer(id, AbortSignal.any([run.signal, revoked.signal]))
  } catch (error) {
    if (!revoked.signal.aborted) throw error
  } finally {
    unsubscribeStore()
    unsubscribeLink()
    clearTimeout(timer)
  }
  if (revoked.signal.aborted) {
    await client.files.cancel(id).catch(() => undefined)
    throw new TaskStepBlocked('waiting', '网页授权或接收身份已变化，正在核对原传输的撤回结果。', id)
  }
  run.current()
  throw new TaskStepBlocked('waiting', '已交给文件传输，等目标设备校验完整文件。', id)
}

export function deliveryReceipt(task: AgentTask, receipt: { id: string; from: string; to: string; transfer?: string; expires: number; file: boolean }) {
  const delivery = task.steps[task.currentStep]?.delivery
  if (!delivery || !receipt.file || receipt.id !== delivery.transferId || receipt.from !== delivery.sender || receipt.to !== delivery.recipient) return
  if (receipt.transfer === 'verified') return { result: { verified: true, kind: 'device' } }
  if (receipt.transfer === 'cancelled' || receipt.transfer === 'rejected') return { error: '未完成文件交接。' }
  if (Math.min(delivery.expires, receipt.expires) <= Date.now()) return { error: '传输已到期，尚未核实接收。', uncertain: true }
}
