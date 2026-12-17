import type { DeviceLinkClient } from './client'
import { finalTaskPhase, type LinkPayload, type LinkRoute, type TaskPhase } from './protocol'
import type { DeviceLinkRow, DeviceTaskOutcome, LinkOutbox } from './types'

type Task = Extract<LinkPayload, { type: 'task' }>
type Result = Extract<LinkPayload, { type: 'result' }>
type Job = { controller: AbortController; from: string; dispatched: boolean }
type CancelRecord = { from: string; task: string; expires: number }

const rowKey = (id: string) => `rows/${id}`
const outboxKey = (id: string) => `outbox/${id}`
const cancelKey = (from: string, id: string) => `cancelled/${from}/${id}`
const cancelledBeforeDispatch = '已取消。这项请求尚未执行。'
const cancelledAfterDispatch = '已停止安排后续操作。之前发出的操作可能已生效，请核对现场。'
const interruptedAnswer = '设备在处理期间中断。请核对现场，避免重复执行。'

export class LinkTaskLifecycle {
  private readonly serial = new Map<string, Promise<unknown>>()
  private readonly jobs = new Map<string, Job>()
  private readonly instance = crypto.randomUUID()
  private stopped = false
  private readonly client: DeviceLinkClient

  constructor(client: DeviceLinkClient) { this.client = client }

  exclusive<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const pending = this.serial.get(id)
    const result = (pending ? pending.catch(() => undefined).then(operation) : Promise.resolve().then(operation))
      .finally(() => { if (this.serial.get(id) === result) this.serial.delete(id) })
    this.serial.set(id, result)
    return result
  }

  stop() {
    this.stopped = true
    for (const { controller } of this.jobs.values()) controller.abort()
  }

  recheckPeers() {
    const peers = this.client.getSnapshot().peers
    for (const job of this.jobs.values()) {
      if (!peers.some(peer => peer.id === job.from && peer.identity)) job.controller.abort()
    }
  }

  async restore(now: number) {
    const vault = this.client.vault
    for (const record of await vault.entries<CancelRecord>('cancelled/')) {
      if (record.expires <= now) await vault.set(cancelKey(record.from, record.task), undefined)
    }
    for (const row of await vault.entries<DeviceLinkRow>('rows/')) {
      if (row.payload.type !== 'task' || row.route.to !== this.client.getSnapshot().me || row.nativeTask) continue
      if (row.route.expires <= now) {
        if (row.localChoicePaths) await vault.change<DeviceLinkRow>(rowKey(row.route.id), current =>
          current ? { ...current, localChoicePaths: undefined } : current)
        continue
      }
      if (row.phase !== 'running' && (row.phase !== 'waiting' || !row.owner || row.choices?.length)) continue
      await vault.change<DeviceLinkRow>(rowKey(row.route.id), current => current?.phase === row.phase && current.owner === row.owner
        ? { ...current, phase: 'uncertain', answer: interruptedAnswer, interruptionNoticePending: true }
        : current)
    }
  }

  async accept(route: LinkRoute, payload: Task, now: number) {
    await this.exclusive(route.id, async () => {
      const vault = this.client.vault
      if (await this.client.row(route.id)) return
      const cancelled = await vault.get<CancelRecord>(cancelKey(route.from, route.id))
      const phase = cancelled && cancelled.expires > now ? 'cancelled' as const : 'received' as const
      const answer = phase === 'cancelled' ? cancelledBeforeDispatch : ''
      const row: DeviceLinkRow = {
        route: { v: route.v, id: route.id, from: route.from, to: route.to, expires: route.expires },
        payload, at: now, phase, answer,
      }
      await this.commitResult(row, phase, answer)
    })
  }

  async acceptCancellation(route: LinkRoute, task: string) {
    await this.exclusive(task, async () => {
      const vault = this.client.vault
      const row = await this.client.row(task)
      if (row && (row.route.from !== route.from || row.route.to !== route.to || row.payload.type !== 'task')) return
      const tombstone: CancelRecord = { from: route.from, task, expires: route.expires }
      const writes: Record<string, unknown> = { [cancelKey(route.from, task)]: tombstone }
      if (!row) {
        if (this.client.options.cancelNativeTask) this.client.options.cancelNativeTask(task, route.from)
        else {
          const { packet } = await this.client.route(route.from, { type: 'result', task, phase: 'cancelled', answer: cancelledBeforeDispatch })
          writes[outboxKey(packet.id)] = { packet }
        }
        await vault.setAll(writes)
        return
      }
      const job = this.jobs.get(task)
      job?.controller.abort()
      if (row.nativeTask && this.client.options.cancelNativeTask && !finalTaskPhase(row.phase)) {
        this.client.options.cancelNativeTask(task, row.route.from)
        await vault.setAll(writes)
        return
      }
      const dispatched = job?.dispatched ?? (row.phase === 'running' || Boolean(row.owner && row.phase === 'waiting' && !row.choices?.length))
      const uncertain = dispatched || (finalTaskPhase(row.phase) && !['cancelled', 'expired'].includes(row.phase))
      const phase = uncertain ? 'uncertain' : 'cancelled'
      const answer = uncertain ? cancelledAfterDispatch : cancelledBeforeDispatch
      if (finalTaskPhase(row.phase)) {
        const { packet } = await this.client.route(row.route.from, { type: 'result', task, phase, answer })
        await vault.setAll({ ...writes, [outboxKey(packet.id)]: { packet } })
      } else {
        await this.commitResult(row, phase, answer, {}, writes)
      }
    })
    void this.client.flushOutbox()
  }

  async acceptResult(route: LinkRoute, payload: Result) {
    await this.exclusive(payload.task, async () => {
      await this.client.update(payload.task, row => {
        if (row.payload.type !== 'task' || row.route.from !== route.to || row.route.to !== route.from || finalTaskPhase(row.phase)) return row
        if (row.cancelRequested && !['cancelled', 'uncertain'].includes(payload.phase)) return row
        const reportsInput = row.phase === 'waiting' && (row.answer || row.choices?.length)
        if ((payload.phase === 'received' && row.phase === 'running') || (reportsInput && ['received', 'running'].includes(payload.phase))) return row
        return {
          ...row, phase: payload.phase, answer: payload.answer, attachment: payload.attachment,
          choices: payload.choices, cancelRequested: false,
        }
      })
    })
  }

  async cancel(id: string) {
    const continuation = await this.exclusive(id, async () => {
      const row = await this.client.row(id)
      if (row?.payload.type !== 'task' || row.route.from !== this.client.getSnapshot().me || finalTaskPhase(row.phase) || row.cancelRequested) return
      const currentTask = await this.client.outgoingTask(id)
      if (currentTask.route.id !== id) return currentTask.route.id
      const vault = this.client.vault
      const queued = await vault.get<LinkOutbox>(outboxKey(id))
      const writes: Record<string, unknown> = { [outboxKey(id)]: undefined }
      if (row.phase === 'queued' && queued?.taskAttempted === false) {
        writes[rowKey(id)] = { ...row, phase: 'cancelled', answer: cancelledBeforeDispatch }
      } else {
        const next = { ...row, cancelRequested: true, cancelNoticePending: true, choices: undefined, answer: '已申请取消，等待目标设备核对最后一步。' }
        try {
          const { packet } = await this.client.route(row.route.to, { type: 'cancel', task: id })
          writes[outboxKey(packet.id)] = { packet }
          next.cancelNoticePending = false
        } catch { /* Retain the cancellation locally and retry after the peer identity becomes available. */ }
        writes[rowKey(id)] = next
      }
      await vault.setAll(writes)
      await this.client.refresh()
    })
    if (continuation) {
      await this.cancel(continuation)
      return
    }
    void this.client.flushOutbox()
  }

  async publishPendingNotices() {
    let changed = false
    for (const row of this.client.getSnapshot().rows) {
      if ((!row.cancelNoticePending && !row.interruptionNoticePending) || row.route.expires <= Date.now()) continue
      const id = row.route.id
      await this.exclusive(id, async () => {
        const current = await this.client.row(id)
        if (current?.payload.type !== 'task') return
        const cancellation = current.cancelNoticePending && current.cancelRequested
        const interrupted = current.interruptionNoticePending && current.phase === 'uncertain'
        if (!cancellation && !interrupted) return
        const peer = cancellation ? current.route.to : current.route.from
        if (!this.client.getSnapshot().peers.some(item => item.id === peer && item.identity)) return
        const payload: LinkPayload = cancellation ? { type: 'cancel', task: id }
          : { type: 'result', task: id, phase: 'uncertain', answer: current.answer ?? interruptedAnswer }
        const { packet } = await this.client.route(peer, payload)
        await this.client.vault.setAll({
          [rowKey(id)]: { ...current, cancelNoticePending: false, interruptionNoticePending: false },
          [outboxKey(packet.id)]: { packet },
        })
        changed = true
      })
    }
    return changed
  }

  resumeReceived() {
    const auto = this.client.options.autoExecuteTask
    if (!auto || this.stopped) return
    const { rows, me } = this.client.getSnapshot()
    for (const row of rows) {
      if (row.route.to !== me || row.payload.type !== 'task' || row.phase !== 'received' || row.autoDeferred || this.jobs.has(row.route.id)
        || row.route.expires <= Date.now()) continue
      const { id, from, expires } = row.route
      void this.run(id, (task, signal, progress, path) => auto(task, from, id, signal, progress, expires, path), true)
        .catch(() => undefined)
    }
  }

  async run(id: string, action: (
    task: Task, signal: AbortSignal, progress: (outcome: DeviceTaskOutcome) => Promise<void>, selectedFilePath?: string,
  ) => Promise<DeviceTaskOutcome | undefined>, automatic = false) {
    if (this.stopped || this.jobs.has(id)) return
    const job = await this.exclusive(id, async () => {
      const row = await this.client.row(id)
      if (this.stopped || this.jobs.has(id) || row?.payload.type !== 'task' || row.route.to !== this.client.getSnapshot().me
        || row.route.expires <= Date.now() || (row.phase !== 'received' && (automatic || row.phase !== 'waiting' || !row.autoDeferred))
        || !this.client.getSnapshot().peers.some(peer => peer.id === row.route.from && peer.identity)) return
      const current: Job = { controller: new AbortController(), from: row.route.from, dispatched: false }
      this.jobs.set(id, current)
      try {
        await this.commitResult({ ...row, owner: this.instance }, 'running', '')
        return { current, task: row.payload }
      } catch (error) { this.jobs.delete(id); throw error }
    })
    if (!job) {
      if (!automatic) throw Error('任务已处理、已撤销或已过期。')
      return
    }
    const { controller } = job.current
    const { signal } = controller
    const progress = async (outcome: DeviceTaskOutcome) => {
      if (outcome.phase === 'waiting') await this.report(id, outcome.phase, outcome.answer, outcome)
    }
    try {
      void this.client.flushOutbox()
      signal.throwIfAborted()
      this.client.local()
      let selectedFilePath: string | undefined
      if (job.task.continuation) {
        selectedFilePath = await this.claimFileChoice(id, job.current.from, job.task.continuation)
        if (!selectedFilePath) {
          await this.report(id, 'failed', '找不到这次文件选择，或选择已过期。请重新查找。')
          return
        }
      }
      signal.throwIfAborted()
      job.current.dispatched = true
      const result = await action(job.task, signal, progress, selectedFilePath)
      signal.throwIfAborted()
      // A file permission hint still requires a local choice. Release the automatic
      // job's ownership so the original request can be confirmed or declined later.
      const fileHint = automatic && job.task.action === 'request_file' && result?.phase === 'waiting'
      if (result && !fileHint) await this.report(id, result.phase, result.answer, result)
      else await this.exclusive(id, async () => {
        const row = await this.client.row(id)
        const hint = job.task.action === 'request_file'
          ? result?.answer || '请在接收设备的快传中核对文件并确认回传。'
          : '当前设备需要另行处理这项请求。'
        if (row?.phase === 'running') await this.commitResult({ ...row, autoDeferred: true, owner: undefined }, 'waiting', hint)
      })
    } catch (error) {
      const answer = signal.aborted ? (job.current.dispatched ? cancelledAfterDispatch : cancelledBeforeDispatch)
        : (error instanceof Error ? error.message : '任务结果待核对。')
      try {
        if (!(await this.client.row(id))?.nativeTask) await this.report(id, 'uncertain', answer)
      }
      catch {
        await this.exclusive(id, () => this.client.update(id, current =>
          finalTaskPhase(current.phase) || current.nativeTask ? current
            : { ...current, phase: 'uncertain', answer, interruptionNoticePending: true }))
      }
    } finally {
      this.jobs.delete(id)
    }
  }

  private async claimFileChoice(id: string, from: string, selection: NonNullable<Task['continuation']>) {
    let path: string | undefined
    await this.exclusive(selection.task, () =>
      this.client.vault.change<DeviceLinkRow>(rowKey(selection.task), row => {
        if (row?.payload.type !== 'task' || row.payload.action !== 'find_file' || row.payload.continuation
          || row.route.from !== from || row.route.to !== this.client.getSnapshot().me || row.route.expires <= Date.now()
          || row.phase !== 'waiting' || row.continuedBy || !row.choices?.some(choice => choice.id === selection.choice)) return row
        path = row.localChoicePaths?.[selection.choice]
        return path ? { ...row, continuedBy: id, localChoicePaths: undefined } : row
      }))
    return path
  }

  async report(id: string, phase: TaskPhase, answer: string, outcome: Partial<DeviceTaskOutcome> = {}) {
    await this.exclusive(id, async () => {
      const row = await this.client.row(id)
      if (row?.payload.type !== 'task' || row.route.to !== this.client.getSnapshot().me || finalTaskPhase(row.phase)) return
      await this.commitResult(row, phase, answer, outcome)
    })
    void this.client.flushOutbox()
  }

  private async commitResult(row: DeviceLinkRow, phase: TaskPhase, answer: string, outcome: Partial<DeviceTaskOutcome> = {}, extra: Record<string, unknown> = {}) {
    const trimmed = answer.slice(0, 4000)
    const choices = outcome.choices?.length ? outcome.choices.slice(0, 12) : undefined
    const attachment = outcome.attachment
    const next = {
      ...row, phase: outcome.nativeReported && phase === 'waiting' && !trimmed ? row.phase : phase,
      answer: trimmed, choices, attachment, localChoicePaths: outcome.localChoicePaths, nativeTask: row.nativeTask || outcome.nativeReported,
    }
    const writes = { ...extra, [rowKey(row.route.id)]: next }
    if (!outcome.nativeReported) {
      const { packet } = await this.client.route(row.route.from, {
        type: 'result', task: row.route.id, phase, answer: trimmed, attachment, choices,
      })
      writes[outboxKey(packet.id)] = { packet }
    }
    await this.client.vault.setAll(writes)
    await this.client.refresh()
  }
}
