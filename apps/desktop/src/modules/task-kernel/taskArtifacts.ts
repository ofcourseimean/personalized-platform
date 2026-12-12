import type { AgentTaskArtifact, AgentTaskStep } from '../../domain/models'
import type { DeviceTaskReceipt } from './taskOutcome'

export function taskArtifactFromResult(step: AgentTaskStep, result: unknown): AgentTaskArtifact | undefined {
  if (!result || typeof result !== 'object') return
  let path = 'path' in result && typeof result.path === 'string' ? result.path : undefined
  let verified = (step.action === 'screen.record_stop' || step.toolName === 'screen.capture')
    && 'outputVerified' in result && result.outputVerified === true
  if (step.toolName === 'device.run' || step.toolName === 'device.task_status') {
    const receipt = result as DeviceTaskReceipt
    if (receipt.phase === 'completed' && receipt.file?.transfer === 'verified' && typeof receipt.file.savedPath === 'string') {
      path = receipt.file.savedPath
      verified = true
    }
  }
  if (!path?.trim()) return
  const video = step.action === 'screen.record_stop'
  const label = video && 'label' in result && typeof result.label === 'string' ? result.label : step.title
  return {
    id: `task-artifact-${crypto.randomUUID()}`,
    type: video ? 'video' : /\.(?:mp3|wav|m4a)$/iu.test(path) ? 'audio' : 'file',
    path, label, createdAt: new Date().toISOString(),
    ...(verified ? { stepId: step.id } : {}),
  }
}
