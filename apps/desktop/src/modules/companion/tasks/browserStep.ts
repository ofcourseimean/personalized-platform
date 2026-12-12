import { emitTo } from '@tauri-apps/api/event'
import type { AgentTaskStep } from '../../../domain/models'
import { sendRemoteCompanionTurn } from '../remoteCompanionTurn'
import { TaskStepBlocked } from '../../task-kernel/taskOutcome'

/** Reuse the isolated read-only runner locally. Never serialize the answer into
 * task history, audit details, the replan prompt or a later step's arguments. */
export async function runBrowserStep(step: AgentTaskStep, signal: AbortSignal, assertAllowed: () => void) {
  if (!step.text?.trim()) throw new Error('缺少网页查询目标。')
  assertAllowed()
  const receipt = await sendRemoteCompanionTurn(step.text, {
    action: 'browser_query', signal, assertAllowed,
    requestPermission: async () => false, requestPrivacyReview: async () => false,
  })
  signal.throwIfAborted()
  assertAllowed()
  if (receipt.phase === 'uncertain') throw new TaskStepBlocked('uncertain', '网页操作结果还未核对。请检查现场后结束此任务。')
  if (receipt.phase !== 'completed') throw new Error('未能核验网页结果。请检查站点授权和登录状态，再继续。')
  await emitTo('companion-chat', 'companion:transient-message', {
    role: 'companion', content: receipt.answer,
  }).catch(() => undefined)
  return { verified: true }
}
