import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DAY = 86_400_000
const CHUNK = 256 * 1024
const FILE_MAX = 64 * 1024 * 1024
const RESERVE_MAX = 256 * 1024 * 1024
const id = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value)
const b64 = (value, max) => typeof value === 'string' && value.length >= 24 && value.length <= max && /^[A-Za-z0-9+/]+={0,2}$/.test(value)
const iv = value => typeof value === 'string' && /^[A-Za-z0-9+/]{16}$/.test(value)
const fail = (status, message) => { throw Object.assign(Error(message), { status }) }
const actions = new Set(['open_app', 'open_url', 'assist', 'request_file', 'find_file', 'browser_query', 'notify_reply', 'open_file'])

export class DeviceLinkRelay {
  constructor(store) {
    this.store = store
    this.db = store.db
    this.blobs = store.linkDirectory
    this.waiters = new Map()
    this.db.exec(`CREATE TABLE IF NOT EXISTS link_identity(device TEXT PRIMARY KEY, payload TEXT NOT NULL, seen INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS link_events(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, expiry INTEGER NOT NULL, payload TEXT NOT NULL, ack INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS link_poll ON link_events(recipient,ack,seq);
      CREATE INDEX IF NOT EXISTS link_expire ON link_events(expiry);
      CREATE TABLE IF NOT EXISTS link_files(id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, size INTEGER NOT NULL, chunks INTEGER NOT NULL, expiry INTEGER NOT NULL, closed INTEGER NOT NULL DEFAULT 0);`)
  }

  run(device, request, now = Date.now(), httpStream = null) {
    if (request?.v !== 1 || typeof request.operation !== 'string') fail(400, '联动协议版本无效')
    if (!this.active(device.id)) fail(401, '设备凭证已撤销')
    switch (request.operation) {
      case 'register': return this.register(device, request.identity, now)
      case 'poll': return this.poll(device, request.ack, now, request.wait, httpStream)
      case 'send': return this.send(device, request.envelope, request.fileSize, now)
      case 'file_state': return this.state(device, request.file, now)
      case 'file_put': return this.put(device, request.file, request.index, request.part, now)
      case 'file_get': return this.get(device, request.file, request.index, now)
      case 'file_close': return this.closeFile(device, request.file, now)
      default: fail(400, '不支持的联动操作')
    }
  }

  active(value) { return id(value) && Boolean(this.db.prepare('SELECT 1 FROM devices WHERE id=? AND revoked=0').get(value)) }

  check(device, now = Date.now()) {
    const registered = Boolean(this.db.prepare('SELECT 1 FROM link_identity WHERE device=?').get(device.id))
    const peers = this.db.prepare(`SELECT count(*) AS n FROM link_identity i JOIN devices d ON d.id=i.device
      WHERE d.revoked=0 AND i.device<>? AND i.seen>=?`).get(device.id, now - 90_000).n
    return { registered, peers }
  }

  wake(deviceId) {
    for (const finish of this.waiters.get(deviceId) ?? []) finish()
  }

  wakeAll() {
    for (const deviceId of this.waiters.keys()) this.wake(deviceId)
  }

  close() { this.wakeAll() }

  register(device, signed, now) {
    const value = signed?.value
    if (!value || value.v !== 1 || value.space !== this.store.space || value.device !== device.id || !/^[A-Za-z0-9+/]{87}=$/.test(value.publicKey)
      || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 60
      || !['windows', 'android', 'preview'].includes(value.platform) || !Array.isArray(value.actions) || value.actions.length > actions.size
      || !value.actions.every(action => actions.has(action)) || new Set(value.actions).size !== value.actions.length
      || Object.keys(value).sort().join(',') !== 'actions,device,name,platform,publicKey,space,v'
      || Object.keys(signed).sort().join(',') !== 'mac,value' || !/^[A-Za-z0-9+/]{43}=$/.test(signed.mac)) fail(400, '联动身份无效')
    const previous = this.db.prepare('SELECT payload FROM link_identity WHERE device=?').get(device.id)
    if (previous && JSON.parse(previous.payload).value.publicKey !== value.publicKey) fail(409, '设备身份已登记；如果本机密钥丢失，请重新配对')
    this.db.prepare('INSERT INTO link_identity VALUES(?,?,?) ON CONFLICT(device) DO UPDATE SET payload=excluded.payload, seen=excluded.seen').run(device.id, JSON.stringify(signed), now)
    this.wakeAll()
    return { space: this.store.space }
  }

  poll(device, ack, now, wait = 0, httpStream = null) {
    if (!Number.isInteger(wait) || wait < 0 || wait > 25_000) fail(400, '联动等待时间无效')
    if (!Array.isArray(ack) || ack.length > 32 || !ack.every(id)) fail(400, '联动回执批次无效')
    this.db.prepare('UPDATE link_identity SET seen=? WHERE device=?').run(now, device.id)
    const mark = this.db.prepare('UPDATE link_events SET ack=1 WHERE recipient=? AND id=?')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const item of ack) mark.run(device.id, item)
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
    const result = this.pollResult(device.id, now)
    if (result.events.length || !wait) return result

    return new Promise(resolve => {
      const waiters = this.waiters.get(device.id) ?? new Set()
      const socket = httpStream?.socket
      const finish = () => {
        clearTimeout(timer)
        httpStream?.off('close', finish)
        socket?.off('close', finish)
        waiters.delete(finish)
        if (!waiters.size) this.waiters.delete(device.id)
        resolve()
      }
      const timer = setTimeout(finish, wait)
      this.waiters.set(device.id, waiters)
      waiters.add(finish)
      httpStream?.once('close', finish)
      socket?.once('close', finish)
      if (httpStream?.destroyed || socket?.destroyed) finish()
    }).then(() => {
      if (!this.active(device.id)) fail(401, '设备凭证已撤销')
      const seen = Date.now()
      this.db.prepare('UPDATE link_identity SET seen=? WHERE device=?').run(seen, device.id)
      return this.pollResult(device.id, seen)
    })
  }

  pollResult(deviceId, now) {
    const events = this.db.prepare(`SELECT e.payload FROM link_events e JOIN devices d ON e.sender=d.id
      WHERE e.recipient=? AND e.ack=0 AND e.expiry>? AND d.revoked=0 ORDER BY e.seq LIMIT 16`).all(deviceId, now)
    const peers = this.db.prepare('SELECT d.id,d.name,i.payload,i.seen FROM devices d LEFT JOIN link_identity i ON d.id=i.device WHERE d.revoked=0 AND d.id<>? ORDER BY d.name LIMIT 80').all(deviceId)
    return { space: this.store.space, events: events.map(row => JSON.parse(row.payload)),
      peers: peers.map(row => ({ id: row.id, name: row.name, seen: row.seen ?? 0, signed: row.payload ? JSON.parse(row.payload) : null })) }
  }

  send(device, envelope, size, now) {
    if (!envelope || envelope.v !== 1 || !id(envelope.id) || envelope.from !== device.id || envelope.to === device.id || !this.active(envelope.to)
      || !iv(envelope.iv) || !b64(envelope.body, 32_100) || !Number.isSafeInteger(envelope.expires) || envelope.expires <= now || envelope.expires > now + 7 * DAY + 60_000
      || Object.keys(envelope).sort().join(',') !== 'body,expires,from,id,iv,to,v') fail(400, '联动消息或目标无效')
    const isFile = size !== undefined
    if (isFile && (!Number.isSafeInteger(size) || size < 0 || size > FILE_MAX || envelope.expires > now + 3 * DAY + 60_000)) fail(400, '文件超出限制')
    if (!this.db.prepare('SELECT 1 FROM link_identity WHERE device=?').get(device.id) || !this.db.prepare('SELECT 1 FROM link_identity WHERE device=?').get(envelope.to)) fail(409, '目标尚未启用联动')
    const payload = JSON.stringify(envelope)
    const old = this.db.prepare('SELECT payload FROM link_events WHERE id=?').get(envelope.id)
    if (old) {
      const file = this.db.prepare('SELECT size FROM link_files WHERE id=?').get(envelope.id)
      if (old.payload !== payload || (isFile ? file?.size !== size : !!file)) fail(409, '联动标识冲突')
      return { stored: true }
    }
    if (this.db.prepare('SELECT count(*) AS n FROM link_events WHERE expiry>?').get(now).n >= 4096) fail(507, '联动消息达到暂存上限')
    if (this.db.prepare('SELECT count(*) AS n FROM link_events WHERE recipient=? AND expiry>? AND ack=0').get(envelope.to, now).n >= 500) fail(507, '目标收件箱暂存已满')
    if (isFile && (this.db.prepare('SELECT coalesce(sum(size),0) AS n FROM link_files WHERE expiry>? AND closed=0').get(now).n + size > RESERVE_MAX
      || this.db.prepare('SELECT count(*) AS n FROM link_files WHERE sender=? AND expiry>? AND closed=0').get(device.id, now).n >= 32)) fail(507, '临时文件达到数量或容量上限')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT INTO link_events(id,sender,recipient,expiry,payload) VALUES(?,?,?,?,?)').run(envelope.id, device.id, envelope.to, envelope.expires, payload)
      if (isFile) this.db.prepare('INSERT INTO link_files(id,sender,recipient,size,chunks,expiry) VALUES(?,?,?,?,?,?)').run(envelope.id, device.id, envelope.to, size, Math.ceil(size / CHUNK), envelope.expires)
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
    this.wake(envelope.to)
    return { stored: true }
  }

  file(device, file, now, direction) {
    const row = id(file) ? this.db.prepare('SELECT * FROM link_files WHERE id=? AND expiry>?').get(file, now) : undefined
    if (!row || ![row.sender, row.recipient].includes(device.id) || !this.active(row.sender) || !this.active(row.recipient)
      || (direction && row[direction] !== device.id)) fail(404, '文件当前不可访问')
    return row
  }

  state(device, file, now) {
    const row = this.file(device, file, now)
    const directory = join(this.blobs, row.id)
    const available = !row.closed && existsSync(directory) ? readdirSync(directory).filter(name => /^\d+\.part$/.test(name)).map(name => Number(name.slice(0, -5))).sort((a, b) => a - b) : []
    return { available, closed: !!row.closed, total: row.chunks }
  }

  partPath(row, index) {
    if (!Number.isInteger(index) || index < 0 || index >= row.chunks) fail(400, '文件分片编号无效')
    return join(this.blobs, row.id, `${index}.part`)
  }

  put(device, file, index, part, now) {
    const row = this.file(device, file, now, 'sender')
    if (row.closed) fail(409, '文件已结束暂存')
    const destination = this.partPath(row, index)
    const length = Math.min(row.size - index * CHUNK, CHUNK) + 16
    if (!iv(part?.iv) || !b64(part?.body, Math.ceil(length / 3) * 4) || Buffer.from(part.body, 'base64').length !== length || Object.keys(part).sort().join(',') !== 'body,iv') fail(400, '文件分片长度或格式无效')
    if (existsSync(destination)) return { stored: true, duplicate: true }
    mkdirSync(join(this.blobs, row.id), { recursive: true, mode: 0o700 })
    const temporary = `${destination}.writing`
    try { writeFileSync(temporary, JSON.stringify(part), { mode: 0o600 }); renameSync(temporary, destination) }
    finally { rmSync(temporary, { force: true }) }
    return { stored: true }
  }

  get(device, file, index, now) {
    const row = this.file(device, file, now, 'recipient')
    if (row.closed) fail(409, '文件已结束暂存')
    const path = this.partPath(row, index)
    if (!existsSync(path)) return { part: null }
    return { part: JSON.parse(readFileSync(path, 'utf8')) }
  }

  closeFile(device, file, now) {
    const row = this.file(device, file, now)
    this.db.prepare('UPDATE link_files SET closed=1 WHERE id=?').run(row.id)
    rmSync(join(this.blobs, row.id), { force: true, recursive: true })
    return { closed: true }
  }

  prune(now = Date.now()) {
    if (this.waiters.size && this.db.prepare('SELECT 1 FROM devices WHERE revoked=1 LIMIT 1').get()) this.wakeAll()
    const candidates = this.db.prepare(`SELECT f.id FROM link_files f LEFT JOIN devices a ON f.sender=a.id LEFT JOIN devices b ON f.recipient=b.id
      WHERE f.expiry<=? OR a.revoked=1 OR b.revoked=1`).all(now)
    for (const row of candidates) {
      rmSync(join(this.blobs, row.id), { force: true, recursive: true })
      this.db.prepare('DELETE FROM link_files WHERE id=?').run(row.id)
    }
    this.db.prepare('DELETE FROM link_events WHERE expiry<=? OR sender IN (SELECT id FROM devices WHERE revoked=1) OR recipient IN (SELECT id FROM devices WHERE revoked=1)').run(now)
  }
}
