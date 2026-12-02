import type { DeviceLinkClient } from './client'
import { fileDigest, openLinkChunk, sealLinkChunk } from './crypto'
import { chunkCount, FILE_CHUNK, type LinkChunk, type LinkRoute } from './protocol'

interface FileState { available: number[]; total: number; closed: boolean }

export class LinkTransfers {
  private jobs = new Map<string, AbortController>()

  private readonly link: DeviceLinkClient

  constructor(link: DeviceLinkClient) { this.link = link }

  pause(id: string) { this.jobs.get(id)?.abort() }
  stop() { for (const controller of this.jobs.values()) controller.abort() }
  file(id: string) { return this.link.vault.get<Blob>(`file/${id}`) }

  async cancel(id: string) {
    this.pause(id)
    const row = await this.link.row(id)
    if (row?.payload.type !== 'file' || row.transfer === 'verified') return
    await this.link.call('file_close', { file: id })
    const peer = row.route.to === this.link.options.config.device ? row.route.from : row.route.to
    await this.link.control(peer, { type: 'file_status', file: id, state: 'cancelled', text: '文件传输已取消。' })
    await this.removeParts(row.route, chunkCount(row.payload.size))
    await this.link.update(id, current => ({ ...current, transfer: 'cancelled' }))
    void this.link.tick()
  }

  async transfer(id: string) {
    if (this.jobs.has(id)) return
    const controller = new AbortController()
    this.jobs.set(id, controller)
    const { signal } = controller
    try {
      const row = await this.link.row(id)
      if (row?.payload.type !== 'file' || ['verified', 'cancelled', 'rejected'].includes(row.transfer ?? '') || row.route.expires <= Date.now()) return
      const outgoing = row.route.from === this.link.options.config.device
      if (outgoing) await this.link.flush(id)
      const total = chunkCount(row.payload.size)
      const state = await this.link.call<FileState>('file_state', { file: id })
      if (state.closed || state.total !== total || !Array.isArray(state.available)
        || state.available.some(index => !Number.isInteger(index) || index < 0 || index >= total)) throw Error('文件暂存已结束或分片信息有误。')
      const key = await this.link.key(outgoing ? row.route.to : row.route.from)
      if (outgoing) {
        await this.upload(row.route, key, state, signal)
      } else {
        await this.download(row.route, row.payload.size, row.payload.digest, row.payload.mime, key, state, signal)
      }
    } catch (error) {
      await this.link.update(id, row => ['cancelled', 'verified', 'rejected'].includes(row.transfer ?? '') ? row : {
        ...row, transfer: 'paused', answer: signal.aborted ? '已暂停，可继续传输。' : error instanceof Error ? error.message : '传输中断，可继续传输。',
      })
    } finally { this.jobs.delete(id) }
  }

  private async upload(route: LinkRoute, key: CryptoKey, state: FileState, signal: AbortSignal) {
    const source = await this.link.vault.get<Blob>(`source/${route.id}`)
    if (!source) throw Error('此设备上的发送文件已不可用，请重新选取。')
    const available = new Set(state.available)
    await this.progress(route.id, 'uploading', available.size, state.total)
    for (let index = 0; index < state.total; index++) {
      signal.throwIfAborted()
      if (available.has(index)) continue
      const bytes = new Uint8Array(await source.slice(index * FILE_CHUNK, (index + 1) * FILE_CHUNK).arrayBuffer())
      const part = await sealLinkChunk(route, index, bytes, key)
      signal.throwIfAborted()
      const result = await this.link.call<{ stored: boolean }>('file_put', { file: route.id, index, part })
      if (!result.stored) throw Error('中枢未确认已保存分片。')
      available.add(index)
      await this.progress(route.id, 'uploading', available.size, state.total)
    }
    await this.progress(route.id, 'uploaded', state.total, state.total)
    await this.link.vault.set(`source/${route.id}`, undefined)
  }

  private async download(route: LinkRoute, size: number, digest: string, mime: string, key: CryptoKey, state: FileState, signal: AbortSignal) {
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
        bytes = await openLinkChunk(route, index, length, part, key)
        if (bytes.byteLength !== length) throw Error()
      } catch {
        await this.reject(route, state.total)
        return
      }
      await this.link.vault.set(field, part)
      parts.push(bytes)
      await this.progress(route.id, 'downloading', parts.length, state.total)
    }
    signal.throwIfAborted()
    const blob = new Blob(parts, { type: mime })
    if (blob.size !== size || await fileDigest(blob) !== digest) {
      await this.reject(route, state.total)
      return
    }
    signal.throwIfAborted()
    await this.link.vault.set(`file/${route.id}`, blob)
    await this.link.control(route.from, { type: 'file_status', file: route.id, state: 'verified', text: '接收设备已校验完整文件。' })
    await this.progress(route.id, 'verified', state.total, state.total)
    await this.removeParts(route, state.total)
    await this.link.call('file_close', { file: route.id }).catch(() => undefined)
    void this.link.tick()
  }
  private async reject(route: LinkRoute, count: number) {
    const answer = '文件完整性校验失败，请让发送设备重新发送。'
    await this.link.control(route.from, { type: 'file_status', file: route.id, state: 'rejected', text: answer })
    await this.link.update(route.id, row => ({ ...row, answer, transfer: 'rejected' }))
    await this.removeParts(route, count)
    await this.link.call('file_close', { file: route.id }).catch(() => undefined)
    void this.link.tick()
  }
  private async removeParts(route: LinkRoute, count: number) {
    await this.link.vault.set(`source/${route.id}`, undefined)
    for (let index = 0; index < count; index++) await this.link.vault.set(`part/${route.id}/${index}`, undefined)
  }
  private async progress(id: string, transfer: 'uploading' | 'uploaded' | 'downloading' | 'verified', done: number, total: number) {
    await this.link.update(id, row => ['cancelled', 'verified', 'rejected'].includes(row.transfer ?? '') ? row : {
      ...row, transfer, progress: total ? Math.round(done / total * 100) : 100, answer: undefined,
    })
  }
}
