import type { AgentTask } from '../../../domain/models'
import { detectPrivacy } from '../../privacy'
import { taskDeliverySource } from '../../task-kernel/taskDelivery'

interface BrowserResult { text: string; assertAuthority(): void }
interface LocalResult extends BrowserResult { id: string; expires: number }
export type DeliveryTarget = { kind: 'todo'; title: string } | { kind: 'device'; recipient: string; publicKey: string; name: string }
const lifetime = 20 * 60_000
const results = new Map<string, LocalResult>()
const approvals = new Map<string, { resultId: string; target: DeliveryTarget }>()
const key = (taskId: string, stepId: string) => `${taskId}/${stepId}`

export function keepTaskResult(taskId: string, stepId: string, result: BrowserResult) {
  const text = result.text.trim()
  if (!text || new TextEncoder().encode(text).length > 16_384 || detectPrivacy(text).some(finding => finding.severity === 'secret')) {
    throw new Error('网页结果为空、超出交接容量或含有敏感凭据。')
  }
  result.assertAuthority()
  const id = crypto.randomUUID()
  const entry = key(taskId, stepId)
  for (const [name, value] of results) if (value.expires <= Date.now()) results.delete(name)
  if (results.size >= 24 && !results.has(entry)) results.delete(results.keys().next().value!)
  results.set(entry, { id, text, expires: Date.now() + lifetime, assertAuthority: result.assertAuthority })
  setTimeout(() => { if (results.get(entry)?.id === id) results.delete(entry) }, lifetime)
}

export function localTaskResult(task: AgentTask, index = task.currentStep) {
  const source = taskDeliverySource(task, index)
  if (!source) return
  const entry = key(task.id, source.id)
  const result = results.get(entry)
  if (!result || result.expires <= Date.now()) return
  try { result.assertAuthority() }
  catch { results.delete(entry); return }
  return result
}

export function approveTaskResult(task: AgentTask, resultId: string, target: DeliveryTarget) {
  const step = task.steps[task.currentStep]
  if (task.status !== 'paused' || !step?.confirmationRequired || step.deliveryKind !== target.kind || localTaskResult(task)?.id !== resultId) return false
  approvals.set(key(task.id, step.id), { resultId, target })
  return true
}

export function consumeTaskResultApproval(task: AgentTask) {
  const step = task.steps[task.currentStep]
  const approvalKey = key(task.id, step.id)
  const approval = approvals.get(approvalKey)
  approvals.delete(approvalKey)
  const result = localTaskResult(task)
  if (!approval || !result || result.id !== approval.resultId || step.deliveryKind !== approval.target.kind) return
  return { target: approval.target, result }
}

export function forgetTaskResults(taskId: string) {
  for (const entry of results.keys()) if (entry.startsWith(taskId + '/')) results.delete(entry)
  for (const entry of approvals.keys()) if (entry.startsWith(taskId + '/')) approvals.delete(entry)
}
