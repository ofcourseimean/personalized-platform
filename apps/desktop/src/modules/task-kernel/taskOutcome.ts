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

const dispatchOnly = new Set(['system.open', 'input.click', 'input.type_text', 'input.hotkey'])
const outcomeFlags = ['success', 'ok', 'created', 'updated', 'saved', 'verified'] as const

export function verifyTaskToolOutcome(tool: string, value: unknown, mayChangeState = false) {
  if (tool === 'device.run' || tool === 'device.task_status' || tool === 'device.choose_file') {
    return verifyDeviceOutcome(value as DeviceTaskReceipt | undefined)
  }
  const receipt = value as Record<string, unknown> | undefined
  if (dispatchOnly.has(tool)) {
    throw new TaskStepBlocked('uncertain', value == null ? '没有收到系统完成回执，请核对现场。' : '系统已接手，实际界面结果仍需核对。')
  }
  if (tool === 'process.run' || tool === 'shell.run') {
    if (receipt?.success !== true || receipt.exitCode !== 0) {
      throw new TaskStepBlocked('uncertain', '没有取得程序成功退出的回执。程序可能已改变现场，请先核对。')
    }
  }
  if (tool === 'screen.capture' && (receipt?.outputVerified !== true || typeof receipt.path !== 'string' || !receipt.path.trim())) {
    throw new TaskStepBlocked('uncertain', '没有取得已核验的截图文件回执。')
  }
  if (tool === 'file.copy' && (!Number.isSafeInteger(receipt?.bytes) || Number(receipt?.bytes) < 0)) {
    throw new TaskStepBlocked('uncertain', '没有取得文件复制完成的字节数，请先核对目标文件。')
  }
  if (tool === 'file.search' && (receipt?.complete !== true || !Array.isArray(receipt.entries))
    || tool === 'file.count' && (receipt?.complete !== true || !Number.isSafeInteger(receipt.count) || Number(receipt.count) < 0)
    || tool === 'file.list' && (!Array.isArray(value) || value.length >= 200)) {
    throw new TaskBusinessFailure('文件查询仅覆盖部分范围，无法确认完整结果。')
  }
  if (value == null || outcomeFlags.some(flag => receipt?.[flag] === false) || receipt?.timedOut === true
    || mayChangeState && ['pending', 'submitted', 'unknown', 'failed'].includes(String(receipt?.status))) {
    if (mayChangeState) throw new TaskStepBlocked('uncertain', '工具未确认操作完成，请先核对现场。')
    throw new TaskBusinessFailure('工具未返回可核验的结果。')
  }
}

function verifyDeviceOutcome(result?: DeviceTaskReceipt) {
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
      throw new TaskBusinessFailure('目标设备未完成此操作，请在「设备联动」查看原因。')
    case 'expired':
      throw new TaskStepBlocked('uncertain', '跨端任务回执已过期，无法判断是否执行。请先核对目标设备。')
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
