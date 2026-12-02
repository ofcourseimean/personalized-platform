import { fileDigest, createLinkKey, linkKey, openLink, sealLink, signLinkIdentity, verifyLinkPeer, type DeviceLinkKey } from './crypto'
import { FILE_TTL, LINK_PATH, MESSAGE_TTL, TASK_TTL, deviceId, finalTaskPhase, validPayload, validRoute, type LinkEnvelope, type LinkPayload, type LinkPeer, type LinkRoute, type TaskPhase } from './protocol'
import type { DeviceLinkOptions, DeviceLinkPeer, DeviceLinkRow, DeviceLinkView, DeviceTaskOutcome, LinkOutbox } from './types'
import { LinkTransfers } from './transfers'
import type { LinkVault } from './vault'

const errorText = (error: unknown) => error instanceof Error ? error.message : '联动暂不可用。'
const newRow = (route: LinkRoute, payload: DeviceLinkRow['payload'], phase: TaskPhase): DeviceLinkRow =>
  ({ route, payload, at: Date.now(), phase, ...(payload.type === 'file' ? { transfer: 'offered' } : {}) })
const kind = (payload: LinkPayload) => payload.type === 'file' ? FILE_TTL :
  payload.type === 'task' || payload.type === 'cancel' || payload.type === 'result' ? TASK_TTL : MESSAGE_TTL

export class DeviceLinkClient {
  private listeners = new Set<() => void>()
  private keys = new Map<string, { publicKey: string; promise: Promise<CryptoKey> }>()
  private instance = crypto.randomUUID()
  private pending?: Promise<void>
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
    this.view = { me: options.config.device, peers: [], rows: [], ready: false, error: '' }
    this.files = new LinkTransfers(this)
  }

  getSnapshot = () => this.view
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  stop() { this.stopped = true; this.files.stop() }
  local() { if (this.stopped) throw Error('当前设备联动已断开。') }
  private publish(change: Partial<DeviceLinkView>) {
    if (this.stopped) return
    this.view = { ...this.view, ...change }
    for (const listener of this.listeners) listener()
  }
  call<T>(operation: string, body: object = {}): Promise<T> {
    this.local()
    const { config, transport } = this.options
    return transport(config.url, LINK_PATH, config.token, { v: 1, operation, ...body }) as Promise<T>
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
  async key(id: string) {
    this.local()
    const peer = this.view.peers.find(p => p.id === id)?.identity
    if (!peer || !this.links) throw Error('目标设备还没有可验证的联动身份。')
    const existing = this.keys.get(id)
    if (existing?.publicKey === peer.publicKey) return existing.promise
    const promise = linkKey(this.links, peer, this.options.config)
    this.keys.set(id, { publicKey: peer.publicKey, promise })
    return promise
  }
  private async register() {
    const { config, platform, actions } = this.options
    if (!this.links) {
      this.links = await this.vault.get<DeviceLinkKey>('identity')
      if (!this.links) {
        const candidate = await createLinkKey()
        this.links = await this.vault.change<DeviceLinkKey>('identity', current => current ?? candidate)
      }
    }
    if (!this.links) throw Error('无法保存本机联动密钥。')
    const identity = await signLinkIdentity({ v: 1, space: config.space, device: config.device, publicKey: this.links.publicKey, name: config.name.trim().slice(0, 60) || '我的设备', platform, actions: [...actions] }, config)
    const result = await this.call<{ space: string }>('register', { identity })
    if (result.space !== config.space) throw Error('联动中枢身份不匹配。')
    this.registeredAt = Date.now()
  }
  async route(to: string, payload: LinkPayload, id = crypto.randomUUID() as string) {
    const route: LinkRoute = { v: 1, id, from: this.view.me, to, expires: Date.now() + kind(payload) }
    const packet = await sealLink(route, payload, await this.key(to))
    return { route, packet }
  }
  async send(to: string, payload: DeviceLinkRow['payload'], id?: string) {
    if (!validPayload(payload)) throw Error('请填写有效的联动内容。')
    const { route, packet } = await this.route(to, payload, id)
    await this.vault.setAll({
      [`rows/${route.id}`]: newRow(route, payload, 'queued'),
      [`outbox/${route.id}`]: { packet, ...(payload.type === 'file' ? { fileSize: payload.size } : {}) },
    })
    await this.refresh()
    void this.tick()
    return route.id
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
  private async poll(ack: string[] = []) {
    const response = await this.call<{ space: string; peers: LinkPeer[]; events: LinkEnvelope[] }>('poll', { ack })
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
    this.publish({ peers, ready: true })
    const receipts: string[] = []
    for (const envelope of response.events) {
      if (!validRoute(envelope) || envelope.to !== this.view.me || envelope.expires <= Date.now()) continue
      if (await this.vault.get(`receipt/${envelope.id}`)) { receipts.push(envelope.id); continue }
      let payload: LinkPayload
      try { payload = await openLink(envelope, await this.key(envelope.from)) }
      catch { receipts.push(envelope.id); continue }
      await this.receive(envelope, payload)
      await this.vault.set(`receipt/${envelope.id}`, envelope.expires)
      receipts.push(envelope.id)
    }
    return receipts
  }
  private async receive(route: LinkRoute, payload: LinkPayload) {
    if (payload.type === 'message' || payload.type === 'task' || payload.type === 'file') {
      const field = `rows/${route.id}`
      const row = await this.vault.change<DeviceLinkRow>(field, previous => previous ?? newRow({ v: 1, id: route.id, from: route.from, to: route.to, expires: route.expires }, payload, 'received'))
      if (payload.type === 'task' && row?.phase === 'received') await this.control(route.from, { type: 'result', task: route.id, phase: 'received', answer: '' })
      return
    }
    if (payload.type === 'cancel') {
      const row = await this.update(payload.task, current => current.payload.type === 'task' && current.route.from === route.from && ['received', 'waiting'].includes(current.phase)
        ? { ...current, phase: 'cancelled', answer: '发起设备已取消。' } : current)
      if (row?.route.from === route.from && row.phase === 'cancelled') await this.control(route.from, { type: 'result', task: payload.task, phase: 'cancelled', answer: row.answer ?? '' })
      return
    }
    if (payload.type === 'result') {
      await this.update(payload.task, row => row.payload.type === 'task' && row.route.to === route.from && !finalTaskPhase(row.phase)
        && (payload.phase !== 'received' || ['queued', 'waiting', 'received'].includes(row.phase))
        ? { ...row, phase: payload.phase, answer: payload.answer, attachment: payload.attachment } : row)
      return
    }
    if (payload.type === 'read' && payload.replyTo) {
      await this.update(payload.replyTo, row => row.payload.type === 'message' && row.route.to === route.from ? { ...row, read: true } : row)
      return
    }
    if (payload.type === 'file_status') await this.update(payload.file, row => row.payload.type === 'file'
      && [row.route.to, row.route.from].includes(route.from) && row.transfer !== 'verified'
      && (row.route.to === route.from || payload.state === 'cancelled')
      ? { ...row, transfer: payload.state, answer: payload.text } : row)
  }
  tick() {
    if (this.pending || this.stopped) return this.pending ?? Promise.resolve()
    this.pending = this.sync().catch(error => { this.online = false; this.publish({ error: errorText(error) }) }).finally(() => { this.pending = undefined })
    return this.pending
  }
  private async restore() {
    const cached = await this.vault.get<DeviceLinkPeer[]>('peers')
    if (cached?.length) this.publish({ peers: cached, ready: true })
    for (const row of await this.vault.entries<DeviceLinkRow>('rows/')) {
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
  private async sync() {
    if (!this.restored) await this.restore()
    if (!this.registeredAt || Date.now() - this.registeredAt > 60_000) await this.register()
    let ack = await this.poll()
    this.online = true
    for (let batch = 0; ack.length && batch < 4; batch++) ack = await this.poll(ack)
    let deliveryError = ''
    for (const item of (await this.vault.entries<LinkOutbox>('outbox/')).slice(0, 32)) {
      try { await this.flush(item.packet.id) }
      catch (error) { deliveryError = errorText(error) }
    }
    await this.refresh()
    this.publish({ error: deliveryError })
  }
  async markRead(id: string) {
    const row = await this.row(id)
    if (row?.payload.type !== 'message' || row.route.to !== this.view.me || row.read) return
    await this.control(row.route.from, { type: 'read', replyTo: id, text: '' })
    await this.update(id, current => ({ ...current, read: true }))
    void this.tick()
  }
  async cancel(id: string) {
    const row = await this.row(id)
    if (row?.payload.type !== 'task' || row.route.from !== this.view.me || finalTaskPhase(row.phase)) return
    // Publish the original request before the cancellation. Otherwise a reconnect can reverse their delivery order.
    await this.flush(id)
    await this.control(row.route.to, { type: 'cancel', task: id })
    await this.update(id, current => ({ ...current, answer: '已申请取消，等待目标设备回执。' }))
    void this.tick()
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
      void this.tick()
      this.local()
      result = await run(row.payload)
    } catch (error) { result = { phase: 'uncertain', answer: errorText(error).slice(0, 4000) } }
    await this.report(id, result.phase, result.answer)
  }
  async report(id: string, phase: TaskPhase, answer: string, attachment?: string) {
    const row = await this.row(id)
    if (row?.payload.type !== 'task' || row.route.to !== this.view.me || finalTaskPhase(row.phase)) return
    const result: LinkPayload = { type: 'result', task: id, phase, answer: answer.slice(0, 4000), attachment }
    await this.control(row.route.from, result)
    await this.update(id, current => finalTaskPhase(current.phase) ? current : { ...current, phase, answer: result.answer, attachment })
    void this.tick()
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
