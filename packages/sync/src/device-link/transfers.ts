import type { DeviceLinkClient } from './client'
import { fileDigest } from './crypto'
import { chunkCount, FILE_CHUNK, type LinkChunk, type LinkRoute } from './protocol'
import type { DeviceLinkRow } from './types'

interface FileState { available: number[]; total: number; closed: boolean }

type TransferJob = { controller: AbortController; done: Promise<void>; committing: boolean; shownProgress?: number }
const terminal = (row: DeviceLinkRow) => ['verified', 'cancelled', 'rejected'].includes(row.transfer ?? '')

export class LinkTransfers {
  private jobs = new Map<string, TransferJob>()
  private cancellations = new Map<string, Promise<void>>()
  private flushPending?: Promise<void>
  private readonly link: DeviceLinkClient

  constructor(link: DeviceLinkClient) { this.link = link }

  pause(id: string) {
    const job = this.jobs.get(id)
    if (job && !job.committing) job.controller.abort()
  }
  stop() { for (const id of this.jobs.keys()) this.pause(id) }
  file(id: string) { return this.link.vault.get<Blob>(`file/${id}`) }

  cancel(id: string): Promise<void> {
    const existing = this.cancellations.get(id)
    if (existing) return existing
    const pending = this.cancelCurrent(id).finally(() => this.cancellations.delete(id))
    this.cancellations.set(id, pending)
    return pending
  }

  private async cancelCurrent(id: string) {
    this.pause(id)
    await this.jobs.get(id)?.done
    await this.link.importNativeFileReceipts()
    const row = await this.link.row(id)
    if (row?.payload.type !== 'file' || terminal(row)) return
    this.link.options.cancelNativeFile?.(row)
    await this.link.importNativeFileReceipts()
    const updated = await this.link.update(id, current => terminal(current) ? current : {
      ...current, transfer: 'cancelled', fileNoticePending: 'cancelled', answer: '文件传输已取消。',
    })
    if (updated?.transfer !== 'cancelled') return
    // Also retract an offer that was queued locally but never sent.
    await this.link.vault.set(`outbox/${id}`, undefined)
    await this.removeParts(row.route, chunkCount(row.payload.size))
    await this.flushNotices()
    void this.link.tick()
  }

  transfer(id: string, outerSignal?: AbortSignal): Promise<void> {
    if (this.jobs.has(id) || this.cancellations.has(id)) return Promise.resolve()
    const controller = new AbortController()
    const signal = outerSignal ? AbortSignal.any([outerSignal, controller.signal]) : controller.signal
    const job: TransferJob = { controller, committing: false, done: Promise.resolve() }
    this.jobs.set(id, job)
    job.done = this.transferCurrent(id, signal, job).finally(() => this.jobs.delete(id))
    return job.done
  }

  private async transferCurrent(id: string, signal: AbortSignal, job: TransferJob) {
    try {
      signal.throwIfAborted()
      await this.link.importNativeFileReceipts()
      const row = await this.link.row(id)
      if (row?.payload.type !== 'file' || terminal(row) || row.route.expires <= Date.now()) return
      const outgoing = row.route.from === this.link.options.config.device
      if (outgoing) await this.link.flush(id)
      const total = chunkCount(row.payload.size)
      const state = await this.link.call<FileState>('file_state', { file: id })
      if (state.closed || state.total !== total || !Array.isArray(state.available)
        || state.available.some(index => !Number.isInteger(index) || index < 0 || index >= total)) throw Error('文件暂存已结束或分片信息有误。')
      if (outgoing) await this.upload(row.route, state, signal, job)
      else await this.download(row.route, row.payload.name, row.payload.size, row.payload.digest, row.payload.mime, state, signal, job)
    } catch (error) {
      await this.link.importNativeFileReceipts()
      await this.link.update(id, row => terminal(row) ? row : {
        ...row, transfer: 'paused', answer: signal.aborted ? '已暂停，可继续传输。' : error instanceof Error ? error.message : '传输中断，可继续传输。',
      })
    }
  }

  private async upload(route: LinkRoute, state: FileState, signal: AbortSignal, job: TransferJob) {
    const source = await this.link.vault.get<Blob>(`source/${route.id}`)
    if (!source) throw Error('此设备上的发送文件已不可用，请重新选取。')
    const available = new Set(state.available)
    await this.progress(route.id, 'uploading', available.size, state.total)
    for (let index = 0; index < state.total; index++) {
      signal.throwIfAborted()
      if (available.has(index)) continue
      const bytes = new Uint8Array(await source.slice(index * FILE_CHUNK, (index + 1) * FILE_CHUNK).arrayBuffer())
      const part = await this.link.sealChunk(route.to, route, index, bytes)
      signal.throwIfAborted()
      const result = await this.link.call<{ stored: boolean }>('file_put', { file: route.id, index, part })
      if (!result.stored) throw Error('中枢未确认已保存分片。')
      available.add(index)
      await this.progress(route.id, 'uploading', available.size, state.total)
    }
    signal.throwIfAborted()
    job.committing = true
    const row = await this.link.update(route.id, current => terminal(current) ? current : {
      ...current, transfer: 'uploaded', progress: 100, fileNoticePending: 'uploaded', answer: undefined,
    })
    if (row?.transfer !== 'uploaded') return
    await this.link.vault.set(`source/${route.id}`, undefined)
    await this.flushNotices()
  }

  private async download(route: LinkRoute, name: string, size: number, digest: string, mime: string, state: FileState, signal: AbortSignal, job: TransferJob) {
    const parts: Uint8Array<ArrayBuffer>[] = []
    await this.progress(route.id, 'downloading', 0, state.total)
    const available = new Set(state.available)
    for (let index = 0; index < state.total; index++) {
      signal.throwIfAborted()
      const field = `part/${route.id}/${index}`
      let part = await this.link.vault.get<LinkChunk>(field)
      if (!part && available.has(index)) {
        const response = await this.link.call<{ part: LinkChunk | null }>('file_get', { file: route.id, index })
        part = response.part ?? undefined
      }
      if (!part) throw Error('对方仍有分片未上传，可以稍后续传。')
      const length = Math.min(size - index * FILE_CHUNK, FILE_CHUNK)
      let bytes: Uint8Array<ArrayBuffer>
      try {
        bytes = await this.link.openChunk(route.from, route, index, length, part)
        if (bytes.byteLength !== length) throw Error()
      } catch {
        signal.throwIfAborted()
        await this.reject(route, state.total)
        return
      }
      signal.throwIfAborted()
      await this.link.vault.set(field, part)
      parts.push(bytes)
      await this.progress(route.id, 'downloading', parts.length, state.total)
    }
    signal.throwIfAborted()
    const blob = new Blob(parts, { type: mime })
    const verified = blob.size === size && await fileDigest(blob) === digest
    signal.throwIfAborted()
    if (!verified) {
      await this.reject(route, state.total)
      return
    }
    let savedPath: string | undefined
    const currentRow = await this.link.row(route.id)
    signal.throwIfAborted()
    if (!currentRow || terminal(currentRow) || route.expires <= Date.now()) return
    job.committing = true
    if (this.link.options.saveReceivedFile) {
      try { savedPath = await this.link.options.saveReceivedFile(name, blob, currentRow) }
      catch { savedPath = undefined }
    }
    // A completed local copy wins over a cancellation received during publication.
    if (!savedPath) {
      const latest = await this.link.row(route.id)
      if (!latest || latest.transfer === 'cancelled' || latest.transfer === 'rejected') return
      await this.link.vault.set(`file/${route.id}`, blob)
    }
    const nativeReceipt = Boolean(savedPath && this.link.options.readNativeFileReceipts)
    const updated = await this.link.update(route.id, row => ({
      ...row, transfer: 'verified', progress: 100, savedPath: savedPath ?? row.savedPath, answer: undefined,
      fileNoticePending: nativeReceipt ? undefined : 'verified',
    }))
    await this.removeParts(route, state.total)
    if (updated) this.notifyVerified(updated)
    await this.flushNotices()
  }

  private async reject(route: LinkRoute, count: number) {
    await this.link.update(route.id, row => terminal(row) ? row : {
      ...row, answer: '文件完整性校验失败，请让发送设备重新发送。', transfer: 'rejected', fileNoticePending: 'rejected',
    })
    await this.removeParts(route, count)
    await this.flushNotices()
  }

  flushNotices(): Promise<void> {
    if (this.flushPending) return this.flushPending
    this.flushPending = this.deliverNotices().finally(() => { this.flushPending = undefined })
    return this.flushPending
  }

  private async deliverNotices() {
    for (const row of this.link.getSnapshot().rows.filter(row => row.fileNoticePending)) {
      const state = row.fileNoticePending!
      if (row.route.expires <= Date.now()) {
        await this.link.update(row.route.id, current => ({ ...current, fileNoticePending: undefined }))
        continue
      }
      const file = row.route.id
      const peer = row.route.to === this.link.options.config.device ? row.route.from : row.route.to
      const text = state === 'verified' ? (row.savedPath ? '接收设备已自动落盘保存。' : '接收设备已校验完整文件。')
        : state === 'uploaded' ? '文件已上传完成。' : row.answer ?? ''
      try {
        if (state !== 'uploaded') await this.link.call('file_close', { file }).catch(error => {
          if (!/404|文件当前不可访问/.test(String(error))) throw error
        })
        await this.link.control(peer, { type: 'file_status', file, state, text })
        await this.link.update(file, current => current.fileNoticePending === state ? { ...current, fileNoticePending: undefined } : current)
      } catch { /* The original local outcome remains durable for the next synchronization. */ }
    }
    void this.link.flushOutbox()
  }

  private notifyVerified(row: DeviceLinkRow, receipt?: { receivedBy: string }) {
    try {
      this.link.options.onIncomingEvent?.(row, receipt)
    } catch { /* A presentation error must not block receipt delivery or cleanup. */ }
  }

  async acceptOutcome(row: DeviceLinkRow, from: string, state: 'verified' | 'cancelled' | 'rejected', text: string) {
    const { route } = row
    const { device } = this.link.options.config
    const outgoing = route.from === device && route.to === from
    const senderCancelled = state === 'cancelled' && route.to === device && route.from === from
    if (row.payload.type !== 'file' || row.transfer === 'verified' || (!outgoing && !senderCancelled)) return
    if (state !== 'verified') {
      this.pause(route.id)
      this.link.options.cancelNativeFile?.(row)
    }
    // Android and the foreground client can acknowledge the same file in separate envelopes.
    let delivered = false
    const updated = await this.link.update(route.id, current => {
      if (current.transfer === 'verified') return current
      delivered = state === 'verified'
      return { ...current, transfer: state, answer: text, fileNoticePending: undefined }
    })
    if (!updated) return
    if (delivered) {
      const peer = this.link.getSnapshot().peers.find(p => p.id === from)?.identity
      this.notifyVerified(updated, { receivedBy: peer?.name.trim() || '对方设备' })
    }
    await this.discardTemporary(updated)
  }

  async discardTemporary(row: DeviceLinkRow) {
    if (this.jobs.has(row.route.id) || row.payload.type !== 'file') return
    await this.removeParts(row.route, chunkCount(row.payload.size))
    if (row.savedPath || row.transfer !== 'verified') await this.link.vault.set(`file/${row.route.id}`, undefined)
    if (row.route.from === this.link.options.config.device && (row.transfer === 'cancelled' || row.route.expires <= Date.now())) {
      await this.link.vault.set(`outbox/${row.route.id}`, undefined)
    }
  }

  async recoverVerifiedCache(row: DeviceLinkRow) {
    if (row.payload.type !== 'file' || row.route.to !== this.link.options.config.device || terminal(row)) return
    const blob = await this.file(row.route.id)
    if (!blob || blob.size !== row.payload.size || await fileDigest(blob) !== row.payload.digest) return
    await this.link.update(row.route.id, current => terminal(current) ? current : {
      ...current, transfer: 'verified', progress: 100, fileNoticePending: 'verified', answer: undefined,
    })
  }

  private async removeParts(route: LinkRoute, count: number) {
    await this.link.vault.setAll(Object.fromEntries([
      [`source/${route.id}`, undefined],
      ...Array.from({ length: count }, (_, index) => [`part/${route.id}/${index}`, undefined]),
    ]))
  }

  private async progress(id: string, transfer: 'uploading' | 'downloading', done: number, total: number) {
    const progress = total ? Math.round(done / total * 100) : 100
    const job = this.jobs.get(id)
    if (job && job.shownProgress !== undefined && progress < 100 && progress - job.shownProgress < 5) return
    if (job) job.shownProgress = progress
    await this.link.update(id, row => terminal(row) ? row : { ...row, transfer, progress, answer: undefined })
  }
}
