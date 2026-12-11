// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  decode,
  DeviceLinkClient,
  createKey,
  encode,
  FILE_CHUNK,
  type DeviceLinkRow,
  type LinkCryptoProvider,
  type LinkVault,
  type SyncConfig,
  type Transport,
} from '@yiyu/sync'
// @ts-expect-error Hub relay is directly exercised in Node without a TypeScript build.
import { HubStore } from '../../../../sync-hub/src/store.mjs'
// @ts-expect-error Hub relay ships as native ES modules.
import { DeviceLinkRelay } from '../../../../sync-hub/src/device-link.mjs'

function vault(): LinkVault {
  const data = new Map<string, unknown>()
  return {
    get: async <T>(key: string) => data.get(key) as T | undefined,
    set: async (key, value) => { data.set(key, value) },
    setAll: async values => { for (const [key, value] of Object.entries(values)) data.set(key, value) },
    change: async <T>(key: string, fn: (old: T | undefined) => T | undefined) => {
      const value = fn(data.get(key) as T | undefined)
      data.set(key, value)
      return value
    },
    entries: async <T>(prefix: string) => [...data.entries()].filter(([key, value]) => key.startsWith(prefix) && value !== undefined).map(([, value]) => value as T),
  }
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()?.() })

async function setup(overrides?: {
  onBTask?: NonNullable<ConstructorParameters<typeof DeviceLinkClient>[0]['autoExecuteTask']>
  onBReply?: NonNullable<ConstructorParameters<typeof DeviceLinkClient>[0]['replyNotification']>
  onASave?: NonNullable<ConstructorParameters<typeof DeviceLinkClient>[0]['saveReceivedFile']>
  bCrypto?: LinkCryptoProvider
}) {
  const store = new HubStore(':memory:')
  const hub = new DeviceLinkRelay(store)
  cleanups.push(async () => store.close())
  const url = 'http://127.0.0.1:17839'
  const transport: Transport = async (_url, path, credential, body) => {
    const device = store.authenticate(credential)
    if (path !== '/v1/link' || !device) throw Error('authentication')
    return hub.run(device, JSON.parse(JSON.stringify(body)))
  }
  const key = createKey()
  const owner = store.enroll(store.initialize(), '书房电脑')
  const admin = store.authenticate(owner.token)
  const mobile = store.enroll(store.invite(admin).invite, '随身手机')
  const other = store.enroll(store.invite(admin).invite, '另一台电脑')

  let interrupt = false
  const aOpts = {
    config: { ...owner, url, key, name: '书房电脑' } satisfies SyncConfig,
    transport,
    platform: 'windows' as const,
    actions: ['open_app', 'open_url', 'find_file', 'browser_query', 'assist', 'request_file'] as const,
    autoReceiveFile: () => true,
    saveReceivedFile: overrides?.onASave,
  }
  const bOpts = {
    config: { ...mobile, url, key, name: '随身手机' } satisfies SyncConfig,
    transport: (async (...args) => {
      const body = args[3] as { operation: string; index?: number }
      if (interrupt && body.operation === 'file_get' && body.index === 1) throw Error('test offline')
      return transport(...args)
    }) as Transport,
    platform: 'android' as const,
    actions: ['open_app', 'open_url', 'assist', 'notify_reply', 'request_file'] as const,
    crypto: overrides?.bCrypto,
    autoExecuteTask: overrides?.onBTask,
    replyNotification: overrides?.onBReply,
  }
  const cOpts = {
    config: { ...other, url, key, name: '另一台电脑' } satisfies SyncConfig,
    transport,
    platform: 'windows' as const,
    actions: ['open_app', 'open_url', 'request_file'] as const,
  }

  const A = new DeviceLinkClient(aOpts, vault())
  const B = new DeviceLinkClient(bOpts, vault())
  const C = new DeviceLinkClient(cOpts, vault())
  cleanups.push(async () => { A.stop(); B.stop(); C.stop() })
  await Promise.all([A.tick(), B.tick(), C.tick()])
  await Promise.all([A.tick(), B.tick(), C.tick()])
  for (const link of [A, B, C]) expect(link.getSnapshot().error).toBe('')
  return { A, B, C, store, owner, mobile, key, interrupt: (value: boolean) => { interrupt = value } }
}

describe('paired device links (DEC123)', () => {
  it('supports snippets, mirrored notifications with quick-reply, and legacy revocation checks', async () => {
    const { A, B, C, store, owner, mobile } = await setup({
      onBReply: async (req) => ({ ok: true, note: `已通过通知回复：${req.text}` }),
    })
    const aId = owner.device
    const bId = mobile.device

    // Snippet quick-transfer
    const snippetId = await A.sendSnippet(bId, 'https://example.com/notes')
    await A.tick()
    expect(await C.row(snippetId)).toBeUndefined()
    await B.tick()
    expect((await B.row(snippetId))?.payload).toEqual({ type: 'snippet', text: 'https://example.com/notes' })

    // Mirrored notification from phone (B) -> desktop (A), plus RemoteInput quick-reply A -> B -> A
    const notifyId = await B.sendNotification(aId, {
      app: '微信',
      pkg: 'com.tencent.mm',
      title: '张三',
      text: '下午两点开会',
      at: Date.now(),
      key: '0|com.tencent.mm|101|null|1000',
      canReply: true,
    })
    await B.tick()
    await A.tick()
    const mirrored = await A.row(notifyId)
    expect(mirrored?.payload.type).toBe('notification')
    const rawStored = store.db.prepare('SELECT payload FROM link_events WHERE id=?').get(notifyId).payload
    expect(rawStored).not.toContain('下午两点开会')

    await A.sendNotifyReply(notifyId, '收到，准时到')
    await A.tick()
    await B.tick()
    await B.flushOutbox()
    await A.tick()
    expect((await A.row(notifyId))?.replyStatus?.ok).toBe(true)
    expect((await A.row(notifyId))?.replyStatus?.note).toContain('收到，准时到')

    // Revocation still blocks polling and removes peer
    store.revoke(store.authenticate(owner.token), mobile.device)
    await A.tick()
    expect(A.getSnapshot().peers.some(peer => peer.id === bId)).toBe(false)
    await expect(B.call('poll', { ack: [] })).rejects.toThrow()
  })

  it('auto-executes remote tasks, returns choices/attachments, and auto-saves files to disk', async () => {
    const saved: Array<{ name: string; bytes: Uint8Array }> = []
    const { A, B, mobile } = await setup({
      onASave: async (name, blob) => {
        saved.push({ name, bytes: new Uint8Array(await blob.arrayBuffer()) })
        return `C:\\Users\\test\\Downloads\\一隅接收\\${name}`
      },
      onBTask: async (task, from, taskId) => {
        if (task.action === 'find_file') {
          if (task.goal === 'ambiguous') {
            return {
              phase: 'waiting',
              answer: '找到多个同名文件，请选择：',
              choices: [
                { id: '1', label: '周报-1.pdf', detail: 'D:\\docs' },
                { id: '2', label: '周报-2.pdf', detail: 'D:\\archive' },
              ],
            }
          }
          const fid = await B.offer(from, new File([new Uint8Array([1, 2, 3, 4])], '讲义.pdf', { type: 'application/pdf' }), taskId)
          await B.files.transfer(fid)
          return { phase: 'completed', answer: '已找到并自动传回《讲义.pdf》。', attachment: fid }
        }
        return { phase: 'submitted', answer: `已启动：${task.goal}` }
      },
    })

    // Start realtime polling on A and B
    A.startRealtime(200)
    B.startRealtime(200)

    const choiceResult = await A.sendTaskAndWait(mobile.device, { action: 'find_file', goal: 'ambiguous' }, { timeoutMs: 5000 })
    expect(choiceResult.task.phase).toBe('waiting')
    expect(choiceResult.task.choices).toHaveLength(2)

    const fileResult = await A.sendTaskAndWait(mobile.device, { action: 'find_file', goal: '讲义.pdf' }, { timeoutMs: 5000 })
    expect(fileResult.task.phase).toBe('completed')
    expect(fileResult.file?.transfer).toBe('verified')
    expect(fileResult.file?.savedPath).toBe('C:\\Users\\test\\Downloads\\一隅接收\\讲义.pdf')
    expect(saved).toEqual([{ name: '讲义.pdf', bytes: new Uint8Array([1, 2, 3, 4]) }])
  })

  it('resumes actual ciphertext chunks across restarts and verifies the exact file', async () => {
    const { A, B, C, mobile, interrupt } = await setup()
    const id = await A.offer(mobile.device, new File([new Uint8Array(FILE_CHUNK + 900).fill(42)], '原稿.pdf', { type: 'application/pdf' }))
    await A.files.transfer(id)
    await A.tick()
    await B.tick()
    expect((await A.row(id))?.transfer).toBe('uploaded')
    expect((await B.row(id))?.transfer).toBe('offered')
    await expect(C.call('file_get', { file: id, index: 0 })).rejects.toThrow()
    await expect(A.call('file_get', { file: id, index: 0 })).rejects.toThrow()
    await expect(B.call('file_put', { file: id, index: 0, part: {} })).rejects.toThrow()
    interrupt(true)
    await B.files.transfer(id)
    expect((await B.row(id))?.transfer).toBe('paused')
    expect((await B.row(id))?.progress).toBe(50)
    const retry = new DeviceLinkClient(B.options, B.vault)
    B.stop()
    await retry.tick()
    interrupt(false)
    await retry.files.transfer(id)
    expect((await retry.row(id))?.transfer).toBe('verified')
    const blob = await retry.files.file(id)
    expect(blob?.type).toBe('application/pdf')
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(new Uint8Array(FILE_CHUNK + 900).fill(42))
    await retry.tick()
    await A.tick()
    expect((await A.row(id))?.transfer).toBe('verified')
  })

  it('prevents duplicate execution of cancelled tasks', async () => {
    const { A, B, mobile } = await setup()
    const cancelled = await A.send(mobile.device, { type: 'task', action: 'open_app', goal: '画图' })
    await A.cancel(cancelled)
    await A.tick()
    await B.tick()
    expect((await B.row(cancelled))?.phase).toBe('cancelled')
    let runs = 0
    await expect(B.execute(cancelled, async () => { runs++; return { phase: 'submitted', answer: 'ok' } })).rejects.toThrow()
    expect(runs).toBe(0)
    const rows: DeviceLinkRow[] = B.getSnapshot().rows as DeviceLinkRow[]
    expect(rows.some(r => r.route.id === cancelled)).toBe(true)
  })

  it('supports external LinkCryptoProvider for registration, sealed messages, and file chunks', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
    const publicKey = encode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
    const keys = { privateKey: pair.privateKey, publicKey }
    let ctx!: Awaited<ReturnType<typeof setup>>
    ctx = await setup({
      bCrypto: {
        getPublicKey: () => keys.publicKey,
        async seal(peerId, peerPublicKey, aad, data) {
          const pub = await crypto.subtle.importKey('raw', decode(peerPublicKey), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
          const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, keys.privateKey, 256)
          const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
          const aes = await crypto.subtle.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt: decode(ctx.key), info: new TextEncoder().encode(JSON.stringify(['yiyu-link-v1', ctx.owner.space, [ctx.mobile.device, peerId].sort()])) },
            hkdf,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt'],
          )
          const iv = crypto.getRandomValues(new Uint8Array(12))
          const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, aes, data))
          return { iv: encode(iv), body: encode(body) }
        },
        async open(peerId, peerPublicKey, aad, packet) {
          const pub = await crypto.subtle.importKey('raw', decode(peerPublicKey), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
          const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, keys.privateKey, 256)
          const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
          const aes = await crypto.subtle.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt: decode(ctx.key), info: new TextEncoder().encode(JSON.stringify(['yiyu-link-v1', ctx.owner.space, [ctx.mobile.device, peerId].sort()])) },
            hkdf,
            { name: 'AES-GCM', length: 256 },
            false,
            ['decrypt'],
          )
          return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(packet.iv), additionalData: aad }, aes, decode(packet.body)))
        },
      },
    })
    const snippetId = await ctx.B.sendSnippet(ctx.owner.device, '来自原生密钥适配器')
    await ctx.B.tick()
    await ctx.A.tick()
    const row = await ctx.A.row(snippetId)
    expect(row?.payload.type === 'snippet' && row.payload.text).toBe('来自原生密钥适配器')

    const fileId = await ctx.B.offer(ctx.owner.device, new File([new Uint8Array([9, 8, 7, 6])], '原生传回.bin', { type: 'application/octet-stream' }))
    await ctx.B.files.transfer(fileId)
    await ctx.B.tick()
    await ctx.A.tick()
    await vi.waitFor(async () => expect((await ctx.A.row(fileId))?.transfer).toBe('verified'))
    expect(new Uint8Array(await (await ctx.A.files.file(fileId))!.arrayBuffer())).toEqual(new Uint8Array([9, 8, 7, 6]))
  })
})
