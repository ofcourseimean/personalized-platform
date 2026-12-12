export class TaskStepBlocked extends Error {
  readonly phase: 'waiting' | 'uncertain'
  readonly remoteTaskId?: string

  constructor(phase: 'waiting' | 'uncertain', message: string, remoteTaskId?: string) {
    super(message)
    this.phase = phase
    this.remoteTaskId = remoteTaskId
  }
}

/** A failure reported by the destination, distinct from a lost dispatch receipt. */
export class TaskBusinessFailure extends Error {}
export class TaskAccessDenied extends TaskBusinessFailure {}
export class TaskArgumentError extends TaskBusinessFailure {}
export class TaskDuplicateRead extends TaskArgumentError {}
export class TaskDeliveryReviewRequired extends Error {}

export interface DeviceTaskReceipt {
  phase?: unknown
  answer?: unknown
  file?: { transfer?: unknown; savedPath?: unknown }
  action?: unknown
  deliveryDeadline?: number
  taskId?: unknown
}

export function verifyTaskToolOutcome(tool: string, value: unknown) {
  if (tool !== 'device.run' && tool !== 'device.task_status' && tool !== 'device.choose_file') return
  const result = value as DeviceTaskReceipt | null
  const taskId = typeof result?.taskId === 'string' ? result.taskId : undefined
  if (result?.action === 'find_file' && (result.phase === 'submitted' || result.phase === 'completed')
    && result.deliveryDeadline !== undefined && result.deliveryDeadline <= Date.now()
    && !(result.file?.transfer === 'verified' && result.file.savedPath)) {
    throw new TaskStepBlocked('uncertain', '文件接收期限已过，尚未核验保存结果。请查看接收目录后再决定是否重新查找。')
  }
  switch (result?.phase) {
    case 'completed':
      if (result.action === 'find_file' && (result.file?.transfer !== 'verified' || !result.file.savedPath)) {
        throw new TaskStepBlocked('waiting', '文件收取尚未核验，请在「设备联动」查看进度。', taskId)
      }
      if (typeof result.answer === 'string' && result.answer.trim()) return
      throw new TaskStepBlocked('uncertain', '目标设备未返回可核对的结论。')
    case 'submitted':
      throw new TaskStepBlocked('waiting', '目标设备已接手，尚未核验完成。请在「设备联动」查看。', result.action === 'find_file' ? taskId : undefined)
    case 'waiting':
    case 'received':
    case 'running':
    case 'queued':
      throw new TaskStepBlocked('waiting', '目标设备还在处理或等待选择，请在「设备联动」查看。', taskId)
    case 'cancelled':
      throw new TaskBusinessFailure('目标设备已取消此操作。')
    case 'failed':
    case 'expired':
      throw new TaskBusinessFailure('目标设备未完成此操作，请在「设备联动」查看原因。')
    default:
      throw new TaskStepBlocked('uncertain', '目标设备操作的结果尚未确认。请在「设备联动」核对。')
  }
}

export function projectVerifiedDeviceReceipt(value: DeviceTaskReceipt | undefined) {
  if (!value) return undefined
  const { taskId, action, phase, file } = value
  return {
    ...(typeof taskId === 'string' ? { taskId } : {}),
    ...(typeof action === 'string' ? { action } : {}),
    ...(typeof phase === 'string' ? { phase } : {}),
    ...(file?.transfer === 'verified' && typeof file.savedPath === 'string'
      ? { file: { transfer: file.transfer, savedPath: file.savedPath } } : {}),
  }
}
