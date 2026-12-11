import { createLinkKey, decodePayload, encodePayload, fileDigest, linkChunkContext, linkEventContext, linkKey, openLink, openLinkChunk, sealLink, sealLinkChunk, signLinkIdentity, verifyLinkPeer, type DeviceLinkKey } from './crypto'
import { FILE_TTL, LINK_PATH, LONG_POLL_WAIT, MESSAGE_TTL, NOTIFY_TTL, REPLY_TTL, TASK_TTL, deviceId, finalTaskPhase, validPayload, validRoute, type LinkAction, type LinkChunk, type LinkEnvelope, type LinkPayload, type LinkPeer, type LinkRoute, type TaskChoice, type TaskPhase } from './protocol'
import type { DeviceLinkOptions, DeviceLinkPeer, DeviceLinkRow, DeviceLinkRowPayload, DeviceLinkView, DeviceTaskOutcome, LinkOutbox } from './types'
import { LinkTransfers } from './transfers'
import type { LinkVault } from './vault'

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
  private keys = new Map<string, { publicKey: string; promise: Promise<CryptoKey> }>()
  private instance = crypto.randomUUID()
  private readyPromise?: Promise<void>
  private polling?: Promise<void>
  private flushing?: Promise<void>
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

  async send(to: string, payload: DeviceLinkRowPayload, id?: string) {
    if (!validPayload(payload)) throw Error('请填写有效的联动内容。')
    const { route, packet } = await this.route(to, payload, id)
    await this.vault.setAll({
      [`rows/${route.id}`]: newRow(route, payload, 'queued'),
      [`outbox/${route.id}`]: { packet, ...(payload.type === 'file' ? { fileSize: payload.size } : {}) },
    })
    await this.refresh()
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

  async flush(id: string) {
    const item = await this.vault.get<LinkOutbox>(`outbox/${id}`)
    if (!item) return
    if (item.packet.expires <= Date.now()) {
      await this.update(id, row => row.phase === 'queued' ? { ...row, phase: 'expired' } : row)
    } else {
      const result = await this.call<{ stored: boolean }>('send', { envelope: item.packet, fileSize: item.fileSize })
      if (!result.stored) throw Error('云中枢未确认已收件。')
      await this.update(id, row => row.phase === 'queued' ? { ...row, phase: 'waiting' } : row)
    }
    await this.vault.set(`outbox/${id}`, undefined)
  }

  flushOutbox(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (this.flushing) return this.flushing
    this.flushing = (async () => {
      await this.ensureReady()
      let deliveryError = ''
      for (const item of (await this.vault.entries<LinkOutbox>('outbox/')).slice(0, 32)) {
        if (this.stopped) break
        try { await this.flush(item.packet.id) }
        catch (error) { deliveryError = errorText(error) }
      }
      await this.refresh()
      if (deliveryError) this.publish({ error: deliveryError })
    })().catch(error => {
      this.publish({ error: errorText(error) })
    }).finally(() => { this.flushing = undefined })
    return this.flushing
  }

  private async poll(ack: string[] = [], wait = 0) {
    const body = wait > 0 ? { ack, wait } : { ack }
    const response = await this.call<{ space: string; peers: LinkPeer[]; events: LinkEnvelope[] }>('poll', body, wait > 0 ? wait + 10_000 : undefined)
    if (response?.space !== this.options.config.space || !Array.isArray(response.peers) || response.peers.length > 80
      || !Array.isArray(response.events) || response.events.length > 16) throw Error('联动中枢协议不匹配。')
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
    const receipts: string[] = []
    for (const envelope of response.events) {
      if (!validRoute(envelope) || envelope.to !== this.view.me || envelope.expires <= Date.now()) continue
      if (await this.vault.get(`receipt/${envelope.id}`)) { receipts.push(envelope.id); continue }
      let payload: LinkPayload
      try { payload = await this.openEnvelope(envelope.from, envelope) }
      catch { receipts.push(envelope.id); continue }
      await this.receive(envelope, payload)
      await this.vault.set(`receipt/${envelope.id}`, envelope.expires)
      receipts.push(envelope.id)
    }
    return receipts
  }

  private async receive(route: LinkRoute, payload: LinkPayload) {
    if (payload.type === 'snippet' || payload.type === 'message' || payload.type === 'notification' || payload.type === 'task' || payload.type === 'file') {
      const field = `rows/${route.id}`
      let created = false
      const row = await this.vault.change<DeviceLinkRow>(field, previous => {
        if (previous) return previous
        created = true
        return newRow({ v: 1, id: route.id, from: route.from, to: route.to, expires: route.expires }, payload, 'received')
      })
      if (created && row) {
        if (payload.type === 'notification' || payload.type === 'snippet') this.options.onIncomingEvent?.(row)
        if (payload.type === 'file' && payload.size === 0 && this.options.autoReceiveFile?.(row)) {
          void this.files.transfer(route.id)
        }
        if (payload.type === 'task') {
          await this.control(route.from, { type: 'result', task: route.id, phase: 'received', answer: '' })
          void this.flushOutbox()
          if (this.options.autoExecuteTask) void this.runAutoTask(route.id)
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
    if (payload.type === 'cancel') {
      const row = await this.update(payload.task, current => current.payload.type === 'task' && current.route.from === route.from && ['received', 'waiting'].includes(current.phase)
        ? { ...current, phase: 'cancelled', answer: '发起设备已取消。' } : current)
      if (row?.route.from === route.from && row.phase === 'cancelled') {
        await this.control(route.from, { type: 'result', task: payload.task, phase: 'cancelled', answer: row.answer ?? '' })
        void this.flushOutbox()
      }
      return
    }
    if (payload.type === 'result') {
      await this.update(payload.task, row => row.payload.type === 'task' && row.route.to === route.from && !finalTaskPhase(row.phase)
        && (payload.phase !== 'received' || ['queued', 'waiting', 'received'].includes(row.phase))
        ? { ...row, phase: payload.phase, answer: payload.answer, attachment: payload.attachment, choices: payload.choices } : row)
      return
    }
    if (payload.type === 'read' && payload.replyTo) {
      await this.update(payload.replyTo, row => row.payload.type === 'message' && row.route.to === route.from ? { ...row, read: true } : row)
      return
    }
    if (payload.type === 'file_status') {
      if (payload.state === 'uploaded') {
        const row = await this.row(payload.file)
        if (row?.payload.type === 'file' && row.route.from === route.from && row.route.to === this.view.me
          && !['verified', 'cancelled', 'rejected', 'downloading'].includes(row.transfer ?? '')
          && this.options.autoReceiveFile?.(row)) {
          void this.files.transfer(payload.file)
        }
        return
      }
      await this.update(payload.file, row => row.payload.type === 'file'
        && [row.route.to, row.route.from].includes(route.from) && row.transfer !== 'verified'
        && (row.route.to === route.from || payload.state === 'cancelled')
        ? { ...row, transfer: payload.state, answer: payload.text } : row)
    }
  }

  private async runAutoTask(id: string) {
    if (!this.options.autoExecuteTask || this.stopped) return
    let claimed = false
    const row = await this.update(id, current => {
      if (current.route.to !== this.view.me || current.route.expires <= Date.now() || current.payload.type !== 'task'
        || !['received', 'waiting'].includes(current.phase) || !this.view.peers.some(peer => peer.id === current.route.from && peer.identity)) return current
      claimed = true
      return { ...current, phase: 'running', owner: this.instance }
    })
    if (!claimed || row?.payload.type !== 'task') return
    try {
      await this.control(row.route.from, { type: 'result', task: id, phase: 'running', answer: '' })
      void this.flushOutbox()
      const outcome = await this.options.autoExecuteTask(row.payload, row.route.from, id)
      if (!outcome) {
        await this.update(id, current => current.phase === 'running' ? { ...current, phase: 'received' } : current)
        return
      }
      await this.report(id, outcome.phase, outcome.answer, outcome.attachment, outcome.choices)
    } catch (error) {
      await this.report(id, 'failed', errorText(error).slice(0, 4000))
    }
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
    for (const row of await this.vault.entries<DeviceLinkRow>('rows/')) {
      if (row.payload.type === 'notification' && row.route.expires + 86_400_000 < now) {
        await this.vault.set(`rows/${row.route.id}`, undefined)
        continue
      }
      if (row.route.to === this.view.me && row.phase === 'running' && row.owner !== this.instance) {
        await this.vault.change<DeviceLinkRow>(`rows/${row.route.id}`, current => current?.phase === 'running' ? {
          ...current, phase: 'uncertain', answer: '设备在处理时退出。请核对结果，避免重复执行。',
        } : current)
      }
      if (row.transfer === 'uploading' || row.transfer === 'downloading') {
        await this.vault.change<DeviceLinkRow>(`rows/${row.route.id}`, current => current ? { ...current, transfer: 'paused' } : current)
      }
    }
    await this.refresh()
    this.restored = true
  }

  private async syncOnce(waitMs: number) {
    await this.ensureReady()
    await this.flushOutbox()
    let ack = await this.poll([], waitMs)
    for (let batch = 0; ack.length && batch < 4; batch++) ack = await this.poll(ack, 0)
    await this.flushOutbox()
    await this.refresh()
  }

  async clearNotifications() {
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

  async cancel(id: string) {
    const row = await this.row(id)
    if (row?.payload.type !== 'task' || row.route.from !== this.view.me || finalTaskPhase(row.phase)) return
    await this.flush(id)
    await this.control(row.route.to, { type: 'cancel', task: id })
    await this.update(id, current => ({ ...current, answer: '已申请取消，等待目标设备回执。' }))
    void this.flushOutbox()
  }

  async execute(id: string, run: (payload: Extract<LinkPayload, { type: 'task' }>) => Promise<DeviceTaskOutcome>) {
    this.local()
    await this.tick()
    if (!this.online) throw Error('请先恢复云中枢连接，再确认任务。')
    let claimed = false
    const row = await this.update(id, current => {
      if (current.route.to !== this.view.me || current.route.expires <= Date.now() || current.payload.type !== 'task'
        || !['received', 'waiting'].includes(current.phase) || !this.view.peers.some(peer => peer.id === current.route.from && peer.identity)) return current
      claimed = true
      return { ...current, phase: 'running', owner: this.instance }
    })
    if (!claimed || row?.payload.type !== 'task') throw Error('任务已处理、已撤销或已过期。')
    let result: DeviceTaskOutcome
    try {
      await this.control(row.route.from, { type: 'result', task: id, phase: 'running', answer: '' })
      void this.flushOutbox()
      this.local()
      result = await run(row.payload)
    } catch (error) { result = { phase: 'uncertain', answer: errorText(error).slice(0, 4000) } }
    await this.report(id, result.phase, result.answer, result.attachment, result.choices)
  }

  async report(id: string, phase: TaskPhase, answer: string, attachment?: string, choices?: TaskChoice[]) {
    const row = await this.row(id)
    if (row?.payload.type !== 'task' || row.route.to !== this.view.me || finalTaskPhase(row.phase)) return
    const result: LinkPayload = { type: 'result', task: id, phase, answer: answer.slice(0, 4000), attachment, ...(choices?.length ? { choices: choices.slice(0, 12) } : {}) }
    await this.control(row.route.from, result)
    await this.update(id, current => finalTaskPhase(current.phase) ? current : { ...current, phase, answer: result.answer, attachment, choices: result.choices })
    void this.flushOutbox()
  }

  async sendTaskAndWait(
    to: string,
    task: { action: LinkAction; goal: string; confirmedBySender?: boolean },
    opts: { signal?: AbortSignal; timeoutMs?: number; onUpdate?: (row: DeviceLinkRow) => void } = {},
  ): Promise<{ task: DeviceLinkRow; file?: DeviceLinkRow }> {
    const id = await this.send(to, { type: 'task', action: task.action, goal: task.goal, ...(task.confirmedBySender ? { confirmedBySender: true } : {}) })
    await this.flushOutbox()
    const timeoutMs = opts.timeoutMs ?? 90_000
    const settled = await new Promise<DeviceLinkRow>((resolve, reject) => {
      let done = false
      const finish = (row?: DeviceLinkRow, err?: Error) => {
        if (done) return
        done = true
        clearTimeout(timer)
        unsub()
        opts.signal?.removeEventListener('abort', onAbort)
        if (err) reject(err)
        else resolve(row!)
      }
      const check = () => {
        const current = this.view.rows.find(item => item.route.id === id)
        if (!current) return
        opts.onUpdate?.(current)
        if (finalTaskPhase(current.phase) || (current.phase === 'waiting' && (current.choices?.length || current.answer))) {
          finish(current)
        }
      }
      const onAbort = () => { void this.cancel(id); finish(undefined, Error('跨设备任务已取消。')) }
      const timer = setTimeout(() => finish(undefined, Error('目标设备暂未响应，可能已离线或正在忙；稍后可在跨端面板查看。')), timeoutMs)
      const unsub = this.subscribe(check)
      if (opts.signal?.aborted) { onAbort(); return }
      opts.signal?.addEventListener('abort', onAbort, { once: true })
      check()
    })
    let fileRow: DeviceLinkRow | undefined
    if (settled.attachment) {
      const fileId = settled.attachment
      fileRow = await new Promise<DeviceLinkRow | undefined>(resolve => {
        const checkFile = () => {
          const item = this.view.rows.find(row => row.route.id === fileId)
          if (item && ['verified', 'cancelled', 'rejected'].includes(item.transfer ?? '')) {
            clearTimeout(timer); unsub(); resolve(item)
          }
        }
        const timer = setTimeout(() => { unsub(); resolve(this.view.rows.find(row => row.route.id === fileId)) }, 30_000)
        const unsub = this.subscribe(checkFile)
        checkFile()
      })
    }
    return { task: settled, file: fileRow }
  }

  async offer(to: string, file: File, task?: string) {
    const id = crypto.randomUUID()
    const payload: Extract<LinkPayload, { type: 'file' }> = { type: 'file', name: file.name, mime: file.type, size: file.size, digest: '0'.repeat(64), task }
    if (!validPayload(payload)) throw Error('请使用有效文件名，单个文件最多 64 MiB。')
    payload.digest = await fileDigest(file)
    await this.vault.set(`source/${id}`, file)
    try { await this.send(to, payload, id) }
    catch (error) { await this.vault.set(`source/${id}`, undefined); throw error }
    return id
  }
}
