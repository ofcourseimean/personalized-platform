import { SyncNetworkError } from '../connection'
import { LinkOutboxDelivery } from './outbox'
import { createLinkKey, decodePayload, encodePayload, fileDigest, linkChunkContext, linkEventContext, linkKey, openLink, openLinkChunk, sealLink, sealLinkChunk, signLinkIdentity, verifyLinkPeer, type DeviceLinkKey } from './crypto'
import { FILE_TTL, LINK_PATH, LONG_POLL_WAIT, MESSAGE_TTL, NOTIFY_TTL, REPLY_TTL, TASK_TTL, deviceId, validPayload, validRoute, type LinkAction, type LinkChunk, type LinkEnvelope, type LinkPayload, type LinkPeer, type LinkRoute, type TaskChoice, type TaskPhase } from './protocol'
import type { DeviceLinkOptions, DeviceLinkPeer, DeviceLinkRow, DeviceLinkRowPayload, DeviceLinkView, DeviceTaskOutcome, LinkOutbox } from './types'
import { LinkTransfers } from './transfers'
import type { LinkVault } from './vault'
import { LinkTaskLifecycle } from './task-lifecycle'
import { describeTaskDelivery, linkedTaskFile, waitForLinkedTask, type LinkedTaskWaitOptions } from './task-wait'

const errorText = (error: unknown) => error instanceof Error ? error.message : '联动暂不可用。'
const newRow = (route: LinkRoute, payload: DeviceLinkRowPayload, phase: TaskPhase): DeviceLinkRow =>
  ({ route, payload, at: Date.now(), phase, ...(payload.type === 'file' ? { transfer: 'offered' } : {}) })
const ttlFor = (payload: LinkPayload) => {
  if (payload.type === 'file') return FILE_TTL
  if (payload.type === 'notification') return NOTIFY_TTL
  if (payload.type === 'notify_reply' || payload.type === 'notify_reply_status') return REPLY_TTL
  if (payload.type === 'task' || payload.type === 'cancel' || payload.type === 'result') return TASK_TTL
  return MESSAGE_TTL
}

export class DeviceLinkClient {
  private listeners = new Set<() => void>()
  private nativeFileReceipts = new Set<string>()
  private lastTransferCleanup = 0
  private keys = new Map<string, { publicKey: string; promise: Promise<CryptoKey> }>()
  private readonly tasks = new LinkTaskLifecycle(this)
  private readonly lifecycle = new AbortController()
  private readyPromise?: Promise<void>
  private polling?: Promise<void>
  private readonly outbox = new LinkOutboxDelivery(this, this.tasks, this.lifecycle.signal,
    () => this.ensureReady(), error => this.publish({ error }))
  private realtimeRunning = false
  private backoffTimer?: ReturnType<typeof setTimeout>
  private backoffWake?: () => void
  private stopped = false
  private registeredAt = 0
  private restored = false
  private online = false
  private links?: DeviceLinkKey
  private view: DeviceLinkView
  readonly files: LinkTransfers

  readonly options: DeviceLinkOptions
  readonly vault: LinkVault

  constructor(options: DeviceLinkOptions, vault: LinkVault) {
    this.options = options
    this.vault = vault
    this.view = { me: options.config.device, peers: [], rows: [], ready: false, online: false, error: '' }
    this.files = new LinkTransfers(this)
  }

  getSnapshot = () => this.view
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }

  stop() {
    this.stopped = true
    this.lifecycle.abort()
    this.tasks.stop()
    this.realtimeRunning = false
    if (this.backoffTimer) { clearTimeout(this.backoffTimer); this.backoffTimer = undefined }
    this.backoffWake?.()
    this.files.stop()
  }

  local() { if (this.stopped) throw Error('当前设备联动已断开。') }

  private publish(change: Partial<DeviceLinkView>) {
    if (this.stopped) return
    this.view = { ...this.view, ...change }
    for (const listener of this.listeners) listener()
  }

  call<T>(operation: string, body: object = {}, timeoutMs?: number): Promise<T> {
    this.local()
    const { config, transport } = this.options
    return transport(config.url, LINK_PATH, config.token, { v: 1, operation, ...body }, timeoutMs ? { timeoutMs } : undefined) as Promise<T>
  }

  row(id: string) { return this.vault.get<DeviceLinkRow>(`rows/${id}`) }

  async refresh() {
    const rows = await this.vault.entries<DeviceLinkRow>('rows/')
    this.publish({ rows: rows.sort((a, b) => b.at - a.at) })
  }

  async update(id: string, change: (row: DeviceLinkRow) => DeviceLinkRow) {
    const value = await this.vault.change<DeviceLinkRow>(`rows/${id}`, row => row && change(row))
    await this.refresh()
    return value
  }

  private peerIdentity(id: string) {
    this.local()
    const peer = this.view.peers.find(p => p.id === id)?.identity
    if (!peer) throw Error('目标设备还没有可验证的联动身份。')
    return peer
  }

  async key(id: string) {
    const peer = this.peerIdentity(id)
    if (!this.links) throw Error('目标设备还没有可验证的联动身份。')
    const existing = this.keys.get(id)
    if (existing?.publicKey === peer.publicKey) return existing.promise
    const promise = linkKey(this.links, peer, this.options.config)
    this.keys.set(id, { publicKey: peer.publicKey, promise })
    return promise
  }

  private async sealPayload(to: string, route: LinkRoute, payload: LinkPayload): Promise<LinkEnvelope> {
    if (!validRoute(route) || !validPayload(payload)) throw Error('这条联动请求的内容不受支持。')
    if (this.options.crypto) {
      const peer = this.peerIdentity(to)
      const chunk = await this.options.crypto.seal(peer.device, peer.publicKey, linkEventContext(route), encodePayload(payload))
      return { ...route, ...chunk }
    }
    return sealLink(route, payload, await this.key(to))
  }

  private async openEnvelope(from: string, envelope: LinkEnvelope): Promise<LinkPayload> {
    if (!validRoute(envelope)) throw Error('联动路由无效。')
    if (this.options.crypto) {
      const peer = this.peerIdentity(from)
      return decodePayload(await this.options.crypto.open(peer.device, peer.publicKey, linkEventContext(envelope), envelope, 24_000))
    }
    return openLink(envelope, await this.key(from))
  }

  async sealChunk(to: string, route: LinkRoute, index: number, value: Uint8Array<ArrayBuffer>): Promise<LinkChunk> {
    if (this.options.crypto) {
      const peer = this.peerIdentity(to)
      return this.options.crypto.seal(peer.device, peer.publicKey, linkChunkContext(route, index), value)
    }
    return sealLinkChunk(route, index, value, await this.key(to))
  }

  async openChunk(from: string, route: LinkRoute, index: number, size: number, value: LinkChunk): Promise<Uint8Array<ArrayBuffer>> {
    if (this.options.crypto) {
      const peer = this.peerIdentity(from)
      return this.options.crypto.open(peer.device, peer.publicKey, linkChunkContext(route, index), value, size)
    }
    return openLinkChunk(route, index, size, value, await this.key(from))
  }

  private async ensureReady() {
    if (this.readyPromise) return this.readyPromise
    this.readyPromise = (async () => {
      if (!this.restored) await this.restore()
      if (!this.registeredAt || Date.now() - this.registeredAt > 60_000) await this.register()
    })().finally(() => { this.readyPromise = undefined })
    return this.readyPromise
  }

  private async register() {
    const { config, platform, actions, crypto: nativeCrypto } = this.options
    let publicKey = ''
    if (nativeCrypto) {
      publicKey = await nativeCrypto.getPublicKey()
    } else {
      if (!this.links) {
        this.links = await this.vault.get<DeviceLinkKey>('identity')
        if (!this.links) {
          const candidate = await createLinkKey()
          this.links = await this.vault.change<DeviceLinkKey>('identity', current => current ?? candidate)
        }
      }
      if (!this.links) throw Error('无法保存本机联动密钥。')
      publicKey = this.links.publicKey
    }
    const identity = await signLinkIdentity(
      { v: 1, space: config.space, device: config.device, publicKey, name: config.name.trim().slice(0, 60) || '我的设备', platform, actions: [...actions] },
      config,
    )
    const result = await this.call<{ space: string }>('register', { identity })
    if (result.space !== config.space) throw Error('联动中枢身份不匹配。')
    this.registeredAt = Date.now()
  }

  async route(to: string, payload: LinkPayload, id = crypto.randomUUID() as string) {
    const route: LinkRoute = { v: 1, id, from: this.view.me, to, expires: Date.now() + ttlFor(payload) }
    const packet = await this.sealPayload(to, route, payload)
    return { route, packet }
  }

  async send(to: string, payload: DeviceLinkRowPayload, id?: string, signal?: AbortSignal) {
    return this.enqueue(to, payload, id, signal)
  }

  private async enqueue(to: string, payload: DeviceLinkRowPayload, id?: string, signal?: AbortSignal, source?: File, assertAllowed?: () => void) {
    if (!validPayload(payload)) throw Error('请填写有效的联动内容。')
    signal?.throwIfAborted()
    assertAllowed?.()
    const { route, packet } = await this.route(to, payload, id)
    signal?.throwIfAborted()
    assertAllowed?.()
    const outbox: LinkOutbox = {
      packet,
      ...(payload.type === 'file' ? { fileSize: payload.size } : {}),
      ...(payload.type === 'task' ? { taskAttempted: false } : {}),
    }
    await this.vault.setAll({
      [`rows/${route.id}`]: newRow(route, payload, 'queued'),
      [`outbox/${route.id}`]: outbox,
      ...(source ? { [`source/${route.id}`]: source } : {}),
    })
    await this.refresh()
    if (signal?.aborted && payload.type === 'task') {
      await this.cancel(route.id)
      signal.throwIfAborted()
    }
    void this.flushOutbox()
    return route.id
  }

  sendSnippet(to: string, text: string) {
    return this.send(to, { type: 'snippet', text: text.trim() })
  }

  sendNotification(to: string, item: Omit<Extract<LinkPayload, { type: 'notification' }>, 'type'>) {
    return this.send(to, { type: 'notification', ...item })
  }

  async sendNotifyReply(notificationRowId: string, text: string) {
    const trimmed = text.trim()
    if (!trimmed) throw Error('请输入回复内容。')
    const row = await this.row(notificationRowId)
    if (row?.payload.type !== 'notification' || row.route.to !== this.view.me) throw Error('未找到对应的同步通知。')
    if (!row.payload.canReply) throw Error('这条通知不支持快捷回复。')
    await this.control(row.route.from, { type: 'notify_reply', notificationId: notificationRowId, key: row.payload.key, text: trimmed })
    await this.update(notificationRowId, current => ({ ...current, replyStatus: { ok: true, note: '正在发往手机回复…', at: Date.now(), pending: true } }))
    await this.flushOutbox()
  }

  async control(to: string, payload: LinkPayload) {
    const { route, packet } = await this.route(to, payload)
    await this.vault.set(`outbox/${route.id}`, { packet })
  }

  flush(id: string) { return this.outbox.flush(id) }
  flushOutbox() { return this.outbox.flushOutbox() }

  private async poll(ack: string[] = [], wait = 0) {
    const body = wait > 0 ? { ack, wait } : { ack }
    const request = () => this.call<{ space: string; peers: LinkPeer[]; events: LinkEnvelope[] }>('poll', body, wait > 0 ? wait + 10_000 : undefined)
    let retried = false
    const response = await request().catch(error => {
      // A stale idle connection should not cost the first notification a
      // backoff interval. Never retry an acknowledgement, send or HTTP error.
      if (!(error instanceof SyncNetworkError) || !this.online || !wait || ack.length || this.stopped) throw error
      retried = true
      return request()
    })
    const receivedAt = performance.now()
    if (response?.space !== this.options.config.space || !Array.isArray(response.peers) || response.peers.length > 80
      || !Array.isArray(response.events) || response.events.length > 16) throw Error('联动中枢协议不匹配。')
    this.local()
    const peers = await Promise.all(response.peers.filter(peer => deviceId(peer?.id) && typeof peer.name === 'string').map(async peer => {
      const base = { id: peer.id, name: peer.name.slice(0, 100), seen: Number.isFinite(peer.seen) ? peer.seen : 0 }
      try {
        const identity = await verifyLinkPeer(peer, this.options.config)
        const pin = await this.vault.change<string>(`peer/${peer.id}`, old => old ?? identity.publicKey)
        return pin === identity.publicKey ? { ...base, name: identity.name, identity } : base
      } catch { return base }
    }))
    await this.vault.set('peers', peers)
    this.online = true
    this.publish({ peers, ready: true, online: true, error: '' })
    this.tasks.recheckPeers()
    const receipts: string[] = []
    for (const envelope of response.events) {
      this.local()
      if (!validRoute(envelope) || envelope.to !== this.view.me || envelope.expires <= Date.now()) continue
      if (await this.vault.get(`receipt/${envelope.id}`)) { receipts.push(envelope.id); continue }
      let payload: LinkPayload
      try { payload = await this.openEnvelope(envelope.from, envelope) }
      catch { receipts.push(envelope.id); continue }
      if (payload.type === 'file') this.options.retainNativeFileOffer?.(envelope)
      await this.receive(envelope, payload, receivedAt, retried)
      await this.vault.set(`receipt/${envelope.id}`, envelope.expires)
      receipts.push(envelope.id)
    }
    return receipts
  }

  private async receive(route: LinkRoute, payload: LinkPayload, receivedAt: number, retried: boolean) {
    if (payload.type === 'task') return this.tasks.accept(route, payload, Date.now())
    if (payload.type === 'cancel') return this.tasks.acceptCancellation(route, payload.task)
    if (payload.type === 'result') return this.tasks.acceptResult(route, payload)
    if (payload.type === 'snippet' || payload.type === 'message' || payload.type === 'notification' || payload.type === 'file') {
      const field = `rows/${route.id}`
      let created = false
      const row = await this.vault.change<DeviceLinkRow>(field, previous => {
        if (previous) return previous
        created = true
        return newRow({ v: 1, id: route.id, from: route.from, to: route.to, expires: route.expires }, payload, 'received')
      })
      if (created && row) {
        if (payload.type === 'notification') {
          const at = Date.now()
          this.publish({ notificationTiming: {
            at, elapsedMs: at - payload.at, processingMs: Math.round(performance.now() - receivedAt), retried,
          } })
        }
        if (payload.type === 'notification' || payload.type === 'snippet') this.options.onIncomingEvent?.(row)
        if (payload.type === 'file') {
          const field = this.fileUploadMarker(route.from, route.id)
          const marker = await this.vault.get<{ key: string; expires: number; state?: 'cancelled' | 'uploaded' }>(field)
          if (marker) await this.vault.set(field, undefined)
          const activeMarker = marker && marker.expires > Date.now() ? marker : undefined
          if (activeMarker?.state === 'cancelled') {
            this.options.cancelNativeFile?.(row)
            await this.update(route.id, current => ({ ...current, transfer: 'cancelled', answer: '发送方已取消文件传输。' }))
          } else if ((payload.size === 0 || activeMarker) && this.options.autoReceiveFile?.(row)) {
            void this.files.transfer(route.id)
          }
        }

      }
      return
    }
    if (payload.type === 'notify_reply') {
      const outcome = this.options.replyNotification
        ? await this.options.replyNotification(payload, route.from).catch(error => ({ ok: false, note: errorText(error) }))
        : { ok: false, note: '目标设备未启用通知快捷回复。' }
      await this.control(route.from, { type: 'notify_reply_status', notificationId: payload.notificationId, ok: outcome.ok, note: outcome.note.slice(0, 300) })
      void this.flushOutbox()
      return
    }
    if (payload.type === 'notify_reply_status') {
      await this.update(payload.notificationId, row => row.payload.type === 'notification' && row.route.from === route.from
        ? { ...row, replyStatus: { ok: payload.ok, note: payload.note, at: Date.now(), pending: false } } : row)
      return
    }
    if (payload.type === 'read' && payload.replyTo) {
      await this.update(payload.replyTo, row => row.payload.type === 'message' && row.route.to === route.from ? { ...row, read: true } : row)
      return
    }
    if (payload.type === 'file_status') {
      const row = await this.row(payload.file)
      if (!row && (payload.state === 'uploaded' || payload.state === 'cancelled')) {
        const key = this.fileUploadMarker(route.from, payload.file)
        const state = payload.state
        await this.vault.change<{ key: string; expires: number; state: string }>(key, previous =>
          previous?.state === 'cancelled' ? previous : { key, expires: route.expires, state },
        )
      }
      if (payload.state === 'uploaded') {
        if (row?.payload.type === 'file' && row.route.from === route.from && row.route.to === this.view.me
          && !['verified', 'cancelled', 'rejected', 'downloading'].includes(row.transfer ?? '')
          && this.options.autoReceiveFile?.(row)) {
          void this.files.transfer(payload.file)
        }
        return
      }
      if (row?.payload.type !== 'file' || row.transfer === 'verified' || ![row.route.to, row.route.from].includes(route.from)
        || (row.route.to !== route.from && payload.state !== 'cancelled')) return
      if (payload.state === 'cancelled' || payload.state === 'rejected') {
        this.files.pause(payload.file)
        this.options.cancelNativeFile?.(row)
      }
      const updated = await this.update(payload.file, current => current.transfer === 'verified' ? current :
        { ...current, transfer: payload.state, answer: payload.text, fileNoticePending: undefined })
      if (updated) await this.files.discardTemporary(updated)
    }
  }

  private fileUploadMarker(from: string, file: string) { return `file-upload/${from}/${file}` }

  async importNativeFileReceipts() {
    if (!this.options.readNativeFileReceipts || this.stopped) return
    const receipts = this.options.readNativeFileReceipts()
    let changed = false
    for (const receipt of receipts) {
      const { route, payload, savedPath, at } = receipt
      if (!validRoute(route) || route.to !== this.view.me || !validPayload(payload) || payload.type !== 'file'
        || typeof savedPath !== 'string' || !savedPath || savedPath.length > 2048 || !Number.isSafeInteger(at)
        || this.nativeFileReceipts.has(route.id)) continue
      await this.vault.change<DeviceLinkRow>(`rows/${route.id}`, row => {
        if (row && (row.route.from !== route.from || row.route.to !== route.to || row.route.expires !== route.expires
          || row.payload.type !== 'file' || row.payload.digest !== payload.digest || row.payload.size !== payload.size
          || row.payload.name !== payload.name || row.payload.mime !== payload.mime || row.payload.task !== payload.task)) return row
        const verified = { ...(row ?? newRow(route, payload, 'received')), at: row?.at ?? at, transfer: 'verified' as const, progress: 100, savedPath, answer: undefined, fileNoticePending: undefined }
        changed ||= row?.transfer !== 'verified' || row.savedPath !== savedPath
        return verified
      })
      const saved = await this.row(route.id)
      if (saved?.savedPath === savedPath) await this.files.discardTemporary(saved)
      this.nativeFileReceipts.add(route.id)
    }
    if (changed) await this.refresh()
  }

  tick() {
    if (this.stopped) return Promise.resolve()
    this.backoffWake?.()
    if (this.polling) return this.flushOutbox()
    this.polling = this.syncOnce(0)
      .catch(error => { this.online = false; this.publish({ online: false, error: errorText(error) }) })
      .finally(() => { this.polling = undefined })
    return this.polling
  }

  startRealtime(waitMs = LONG_POLL_WAIT) {
    if (this.realtimeRunning || this.stopped) return
    this.realtimeRunning = true
    void (async () => {
      let backoff = 2_000
      while (this.realtimeRunning && !this.stopped) {
        try {
          await this.syncOnce(waitMs)
          backoff = 2_000
        } catch (error) {
          this.online = false
          this.publish({ online: false, error: errorText(error) })
          if (this.stopped || !this.realtimeRunning) break
          await new Promise<void>(resolve => {
            this.backoffWake = () => { clearTimeout(this.backoffTimer); this.backoffTimer = undefined; this.backoffWake = undefined; resolve() }
            this.backoffTimer = setTimeout(() => { this.backoffWake?.() }, backoff)
          })
          backoff = Math.min(backoff * 2, 15_000)
        }
      }
    })()
  }

  private async restore() {
    const cached = await this.vault.get<DeviceLinkPeer[]>('peers')
    if (cached?.length) this.publish({ peers: cached, ready: true })
    const now = Date.now()
    await this.tasks.restore(now)
    await this.importNativeFileReceipts()
    for (const row of await this.vault.entries<DeviceLinkRow>('rows/')) {
      if (row.payload.type === 'notification' && row.route.expires + 86_400_000 < now) {
        await this.vault.set(`rows/${row.route.id}`, undefined)
        continue
      }
      if (row.transfer === 'uploading' || row.transfer === 'downloading') {
        await this.vault.change<DeviceLinkRow>(`rows/${row.route.id}`, current => current ? { ...current, transfer: 'paused' } : current)
      }
      if (row.transfer === 'paused' || row.transfer === 'downloading') await this.files.recoverVerifiedCache(row)
    }
    await this.refresh()
    await this.cleanupTransfers(now)
    this.restored = true
  }

  private async syncOnce(waitMs: number) {
    await this.importNativeFileReceipts()
    await this.ensureReady()
    // Realtime receives must not queue behind outgoing uploads or retries.
    // flushOutbox owns its errors and serializes sends. Explicit tick() still
    // waits for both directions before returning its snapshot.
    if (waitMs > 0) void this.flushOutbox()
    else await this.flushOutbox()
    let ack = await this.poll([], waitMs)
    const received = ack.length > 0
    if (waitMs > 0 && received) await this.refresh()
    await this.importNativeFileReceipts()
    for (let batch = 0; ack.length && batch < 4; batch++) ack = await this.poll(ack, 0)
    const noticesChanged = await this.tasks.publishPendingNotices()
    await this.files.flushNotices()
    await this.cleanupTransfers(Date.now())
    if (waitMs > 0) void this.flushOutbox()
    else await this.flushOutbox()
    // Empty long polls update peer presence only. Re-reading and sorting the
    // full message history here leaves the relay with no active receiver.
    if (!waitMs || received || noticesChanged) await this.refresh()
    if (!ack.length) this.tasks.resumeReceived()
  }

  private async cleanupTransfers(now: number) {
    if (now - this.lastTransferCleanup < 10 * 60_000) return
    this.lastTransferCleanup = now
    for (const row of this.view.rows) {
      if (row.payload.type === 'file' && (row.route.expires <= now || row.transfer === 'cancelled' || row.transfer === 'rejected')) {
        await this.files.discardTemporary(row)
      }
    }
    const expired = (await this.vault.entries<{ key: string; expires: number }>('file-upload/'))
      .filter(marker => marker.expires <= now).map(marker => [marker.key, undefined])
    const receipts = await this.vault.entriesWithKeys?.<number>('receipt/') ?? []
    expired.push(...receipts.filter(([, expires]) => expires <= now).map(([key]) => [key, undefined]))
    if (expired.length) await this.vault.setAll(Object.fromEntries(expired))
  }

  async clearNotifications() {
    this.publish({ notificationTiming: undefined })
    for (const row of await this.vault.entries<DeviceLinkRow>('rows/')) {
      if (row.payload.type === 'notification') await this.vault.set(`rows/${row.route.id}`, undefined)
    }
    await this.refresh()
  }

  async markRead(id: string) {
    const row = await this.row(id)
    if (row?.payload.type !== 'message' || row.route.to !== this.view.me || row.read) return
    await this.control(row.route.from, { type: 'read', replyTo: id, text: '' })
    await this.update(id, current => ({ ...current, read: true }))
    void this.flushOutbox()
  }

  cancel(id: string) { return this.tasks.cancel(id) }

  async execute(id: string, run: (payload: Extract<LinkPayload, { type: 'task' }>, signal: AbortSignal) => Promise<DeviceTaskOutcome>) {
    this.local()
    await this.tick()
    if (!this.online) throw Error('请先恢复云中枢连接，再确认任务。')
    await this.tasks.run(id, run)
  }

  report(id: string, phase: TaskPhase, answer: string, attachment?: string, choices?: TaskChoice[]) {
    return this.tasks.report(id, phase, answer, { attachment, choices })
  }

  async sendTaskAndWait(
    to: string,
    task: { action: LinkAction; goal: string; confirmedBySender?: boolean },
    opts: LinkedTaskWaitOptions = {},
  ): Promise<{ task: DeviceLinkRow; file?: DeviceLinkRow }> {
    const id = await this.send(to, { type: 'task', action: task.action, goal: task.goal, ...(task.confirmedBySender ? { confirmedBySender: true } : {}) }, undefined, opts.signal)
    return this.waitForTask(id, opts)
  }

  async waitForTask(id: string, opts: LinkedTaskWaitOptions = {}) {
    return waitForLinkedTask(this, id, opts, this.lifecycle.signal)
  }

  async outgoingTask(id: string) {
    const row = await this.row(id)
    if (row?.payload.type !== 'task' || row.route.from !== this.view.me) throw Error('找不到本机发起的这项跨设备任务。')
    if (row.continuedBy && !row.payload.continuation) {
      const next = await this.row(row.continuedBy)
      if (next?.payload.type === 'task' && next.payload.action === 'find_file' && next.payload.continuation?.task === id
        && next.route.from === row.route.from && next.route.to === row.route.to) return next
    }
    return row
  }

  async taskProgress(id: string) {
    const task = await this.outgoingTask(id)
    const file = linkedTaskFile(this, task)
    return { task: describeTaskDelivery(this, task, file), file }
  }

  async chooseTaskFile(id: string, choice: string, signal?: AbortSignal) {
    return this.tasks.exclusive(id, async () => {
      const row = await this.row(id)
      if (row?.payload.type !== 'task' || row.payload.action !== 'find_file' || row.route.from !== this.view.me
        || row.phase !== 'waiting' || row.cancelRequested || row.continuedBy || row.route.expires <= Date.now()
        || !row.choices?.some(item => item.id === choice) || !deviceId(choice)) {
        throw Error('这次文件选择已处理或过期，请重新查找。')
      }
      // Older receivers interpret path: as an exact absolute path. Keep this token non-absolute.
      const next = await this.send(row.route.to, {
        type: 'task', action: 'find_file', goal: `path:已选文件/${choice}`, continuation: { task: id, choice },
      }, undefined, signal)
      await this.update(id, current => ({ ...current, continuedBy: next }))
      return next
    })
  }

  async offer(to: string, file: File, task?: string, options?: { id: string; signal: AbortSignal; assertAllowed(): void }) {
    const id = options?.id ?? crypto.randomUUID()
    const payload: Extract<LinkPayload, { type: 'file' }> = { type: 'file', name: file.name, mime: file.type, size: file.size, digest: '0'.repeat(64), task }
    if (!validPayload(payload)) throw Error('请使用有效文件名，单个文件最多 64 MiB。')
    payload.digest = await fileDigest(file)
    await this.tasks.exclusive(id, async () => {
      if (await this.row(id)) throw Error('该文件传输已经建立，请继续核对原回执。')
      await this.enqueue(to, payload, id, options?.signal, file, options?.assertAllowed)
    })
    return id
  }
}
