import type { DeviceLinkClient } from './client'
import { finalTaskPhase } from './protocol'
import type { DeviceLinkRow } from './types'

export type LinkedTaskWaitOptions = {
  signal?: AbortSignal
  timeoutMs?: number
  onUpdate?: (row: DeviceLinkRow) => void
}

function observe<T>(
  client: DeviceLinkClient,
  read: () => T | undefined,
  fallback: () => T,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let done = false
    const finish = (result: () => void) => {
      if (done) return
      done = true
      clearTimeout(timer)
      unsubscribe()
      signal.removeEventListener('abort', abort)
      result()
    }
    const check = () => {
      try {
        const result = read()
        if (result !== undefined) finish(() => resolve(result))
      } catch (error) { finish(() => reject(error)) }
    }
    const abort = () => finish(() => reject(signal.reason))
    const timer = setTimeout(() => finish(() => resolve(fallback())), timeoutMs)
    const unsubscribe = client.subscribe(check)
    if (signal.aborted) { abort(); return }
    signal.addEventListener('abort', abort, { once: true })
    check()
  })
}

export function linkedTaskFile(client: DeviceLinkClient, task: DeviceLinkRow) {
  return client.getSnapshot().rows.find(row => row.route.id === task.attachment && row.route.to === task.route.from
    && row.route.from === task.route.to && row.payload.type === 'file' && row.payload.task === task.route.id)
}

export function describeTaskDelivery(client: DeviceLinkClient, task: DeviceLinkRow, file: DeviceLinkRow | undefined): DeviceLinkRow {
  if (!task.attachment || !['submitted', 'completed'].includes(task.phase)) return task
  const received = file?.transfer === 'verified'
  if (received && (file.savedPath || !client.options.saveReceivedFile)) {
    return { ...task, phase: 'completed', answer: file.savedPath ? '文件已校验并保存到本机。' : '文件已接收并通过完整性校验。' }
  }
  if (file?.transfer === 'cancelled') return { ...task, phase: 'cancelled', answer: '文件传输已取消。' }
  if (file?.transfer === 'rejected') return { ...task, phase: 'failed', answer: '文件完整性校验失败，接收设备未保存。' }
  return {
    ...task, phase: 'submitted',
    answer: received ? '已校验收到文件。请在「设备联动」保存。' : '已找到文件，接收设备尚未确认保存。请在「设备联动」查看。',
  }
}

export async function waitForLinkedTask(client: DeviceLinkClient, id: string, opts: LinkedTaskWaitOptions, lifecycle: AbortSignal) {
  let current = await client.outgoingTask(id)
  const signal = opts.signal ? AbortSignal.any([opts.signal, lifecycle]) : lifecycle
  const live = () => client.getSnapshot().rows.find(row => row.route.id === current.route.id) ?? current
  const cancel = () => { void client.cancel(id).catch(() => undefined) }
  if (opts.signal?.aborted) cancel()
  opts.signal?.addEventListener('abort', cancel, { once: true })
  try {
    const timeoutMs = opts.timeoutMs ?? 90_000
    const task = await observe(client, () => {
      current = live()
      opts.onUpdate?.(current)
      const needsInput = current.phase === 'waiting' && (current.answer || current.choices?.length)
      if (finalTaskPhase(current.phase) || (needsInput && !current.cancelRequested)) return current
      if (current.route.expires <= Date.now()) return { ...current, phase: 'expired' as const, answer: '这项跨设备请求已过期。请核对目标设备是否执行。' }
    }, () => ({
      ...live(), phase: 'waiting' as const,
      answer: '仍在等待目标设备回执。任务保留在「设备联动」，可以稍后查看进度。',
    }), timeoutMs, signal)
    if (!task.attachment || !['submitted', 'completed'].includes(task.phase)) return { task }

    const file = await observe(client, () => {
      const row = linkedTaskFile(client, task)
      return row?.transfer && ['verified', 'cancelled', 'rejected'].includes(row.transfer)
        ? { row }
        : undefined
    }, () => ({ row: linkedTaskFile(client, task) }), 30_000, signal)
    return { task: describeTaskDelivery(client, task, file.row), file: file.row }
  } finally {
    opts.signal?.removeEventListener('abort', cancel)
  }
}
