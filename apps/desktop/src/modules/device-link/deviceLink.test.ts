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
  type NativeFileReceipt,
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
  onBSave?: NonNullable<ConstructorParameters<typeof DeviceLinkClient>[0]['saveReceivedFile']>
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
  let aOffline = false
  const aOpts = {
    config: { ...owner, url, key, name: '书房电脑' } satisfies SyncConfig,
    transport: (async (...args) => {
      if (aOffline) throw Error('test offline')
      return transport(...args)
    }) as Transport,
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
    saveReceivedFile: overrides?.onBSave,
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
  return { A, B, C, store, owner, mobile, key, interrupt: (value: boolean) => { interrupt = value }, aOffline: (value: boolean) => { aOffline = value } }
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

  it('restores a native landing receipt while offline and ignores a replayed file offer', async () => {
    const { A, B } = await setup()
    const id = await A.offer(B.options.config.device, new File(['fictional'], '讲义.pdf', { type: 'application/pdf' }))
    await A.files.transfer(id)
    await A.tick()
    const offered = await A.row(id)
    if (offered?.payload.type !== 'file') throw Error('missing fixture file')
    const receipt: NativeFileReceipt = {
      route: offered.route, payload: offered.payload, savedPath: 'content://media/external/downloads/1', at: Date.now(),
    }
    const saveReceivedFile = vi.fn(async () => 'duplicate-save')
    const transport = vi.fn<typeof B.options.transport>(async () => { throw Error('test offline') })
    const local = new DeviceLinkClient({
      ...B.options,
      transport,
      saveReceivedFile,
      autoReceiveFile: () => true,
      readNativeFileReceipts: () => [
        { ...receipt, route: { ...receipt.route, to: A.options.config.device } },
        receipt,
        receipt,
      ],
    }, B.vault)
    B.stop()
    cleanups.push(async () => local.stop())
    await local.tick()
    expect((await local.row(id))?.transfer).toBe('verified')
    expect(local.getSnapshot().rows.filter(row => row.savedPath === receipt.savedPath)).toHaveLength(1)
    await local.files.transfer(id)
    expect(saveReceivedFile).not.toHaveBeenCalled()

    const online = new DeviceLinkClient({
      ...B.options, saveReceivedFile, autoReceiveFile: () => true, readNativeFileReceipts: () => [receipt],
    }, B.vault)
    local.stop()
    cleanups.push(async () => online.stop())
    await online.tick()
    expect((await online.row(id))?.savedPath).toBe(receipt.savedPath)
    expect(saveReceivedFile).not.toHaveBeenCalled()
  })

  it('automatically receives a file when upload status is delivered before the offer', async () => {
    const { A, B } = await setup()
    const id = await A.offer(B.options.config.device, new File(['ordered after status'], '通知.txt'))
    await A.files.transfer(id)
    await A.tick()
    B.stop()
    const reordered = new DeviceLinkClient({
      ...B.options,
      autoReceiveFile: () => true,
      transport: async (...args) => {
        const response = await B.options.transport(...args)
        const result = response as { events?: readonly unknown[] }
        return Array.isArray(result.events) ? { ...result, events: [...result.events].reverse() } : response
      },
    }, B.vault)
    cleanups.push(async () => reordered.stop())
    await reordered.tick()
    await vi.waitFor(async () => {
      expect((await reordered.row(id))?.transfer).toBe('verified')
      expect(await (await reordered.files.file(id))?.text()).toBe('ordered after status')
    })
  })

  it('preserves a completed disk write when cancellation arrives during publication', async () => {
    let started!: () => void
    let release!: () => void
    const writing = new Promise<void>(resolve => { started = resolve })
    const hold = new Promise<void>(resolve => { release = resolve })
    const { A, B, mobile } = await setup({
      onBSave: async () => { started(); await hold; return 'content://media/external/downloads/7' },
    })
    const id = await A.offer(mobile.device, new File(['bytes'], '报告.pdf'))
    await A.files.transfer(id); await A.tick(); await B.tick()
    const transfer = B.files.transfer(id)
    await writing
    const cancel = B.files.cancel(id)
    release()
    await Promise.all([transfer, cancel])
    expect(await B.row(id)).toMatchObject({ transfer: 'verified', savedPath: 'content://media/external/downloads/7' })
    await B.tick(); await A.tick()
    expect((await A.row(id))?.transfer).toBe('verified')
  })

  it('durably retracts an offline offer and clears expired transient files', async () => {
    const { A, mobile, aOffline } = await setup()
    aOffline(true)
    const id = await A.offer(mobile.device, new File(['private'], '待发.txt'))
    await A.files.cancel(id)
    expect((await A.row(id))?.transfer).toBe('cancelled')
    expect(await A.vault.get(`outbox/${id}`)).toBeUndefined()
    expect(await A.vault.get(`source/${id}`)).toBeUndefined()
    const expired = await A.offer(mobile.device, new File(['stale'], '过期.txt'))
    await A.update(expired, row => ({ ...row, route: { ...row.route, expires: Date.now() - 1000 } }))
    await A.vault.set(`part/${expired}/0`, { body: 'ciphertext', iv: 'unused' })
    A.stop()
    const restart = new DeviceLinkClient(A.options, A.vault)
    cleanups.push(async () => restart.stop())
    await restart.tick()
    expect(await restart.vault.get(`source/${expired}`)).toBeUndefined()
    expect(await restart.vault.get(`part/${expired}/0`)).toBeUndefined()
  })

  it('prevents duplicate execution of cancelled tasks', async () => {
    const { A, B, mobile } = await setup()
    const cancelled = await A.send(mobile.device, { type: 'task', action: 'open_app', goal: '画图' })
    await A.flushOutbox()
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

  it('retracts an unsent request and does not transmit it after reconnecting', async () => {
    const run = vi.fn(async () => ({ phase: 'submitted' as const, answer: '打开请求已发出' }))
    const { A, B, store, mobile, aOffline } = await setup({ onBTask: run })
    aOffline(true)
    // Hold the original send in local storage with a cancelled caller before the outbox hands it off.
    const controller = new AbortController()
    controller.abort()
    await expect(A.sendTaskAndWait(mobile.device, { action: 'open_app', goal: '画图' }, { signal: controller.signal })).rejects.toThrow()
    const id = await A.send(mobile.device, { type: 'task', action: 'open_app', goal: '画图' })
    await A.cancel(id)
    aOffline(false)
    await A.tick()
    await B.tick()
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM link_events WHERE id=?').get(id).n).toBe(0)
    expect(await B.row(id)).toBeUndefined()
    expect(run).not.toHaveBeenCalled()
  })

  it('aborts a running task, blocks late completion, and ignores another device’s cancellation', async () => {
    let release!: (value: { phase: 'completed'; answer: string }) => void
    const deferred = new Promise<{ phase: 'completed'; answer: string }>(resolve => { release = resolve })
    const run = vi.fn(async (_task, _from, _id, signal: AbortSignal) => {
      expect(signal.aborted).toBe(false)
      return deferred
    })
    const { A, B, C, mobile } = await setup({ onBTask: run })
    const id = await A.send(mobile.device, { type: 'task', action: 'open_app', goal: '画图' })
    await A.tick()
    await B.tick()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    const signal = run.mock.calls[0][3]

    await C.control(mobile.device, { type: 'cancel', task: id })
    await C.flushOutbox()
    await B.tick()
    expect(signal.aborted).toBe(false)

    await A.cancel(id)
    await A.flushOutbox()
    await B.tick()
    expect(signal.aborted).toBe(true)
    release({ phase: 'completed', answer: '迟到的结果' })
    await B.flushOutbox()
    await A.tick()
    expect((await A.row(id))?.phase).toBe('uncertain')
    expect((await B.row(id))?.phase).toBe('uncertain')
    expect((await A.row(id))?.answer).not.toContain('迟到')
  })

  it('keeps a durable task after the caller times out and can fetch the eventual receipt', async () => {
    const { A, B, mobile } = await setup()
    const first = await A.sendTaskAndWait(mobile.device, { action: 'open_app', goal: '画图' }, { timeoutMs: 10 })
    expect(first.task.phase).toBe('waiting')
    expect(first.task.answer).toContain('等待')

    const id = first.task.route.id
    await A.flushOutbox()
    await B.tick()
    await B.execute(id, async () => ({ phase: 'submitted', answer: '已请求系统打开应用。' }))
    await B.flushOutbox()
    await A.tick()
    expect((await A.taskProgress(id)).task.phase).toBe('submitted')
    expect((await A.waitForTask(id, { timeoutMs: 10 })).task.answer).toBe('已请求系统打开应用。')
  })

  it('reports interrupted work after reconnecting without executing the task again', async () => {
    let release!: (value: undefined) => void
    const pending = new Promise<undefined>(resolve => { release = resolve })
    const run = vi.fn(() => pending)
    const { A, B, mobile } = await setup({ onBTask: run })
    const id = await A.send(mobile.device, { type: 'task', action: 'open_app', goal: '画图' })
    await A.tick()
    await B.tick()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    B.stop()
    const restarted = new DeviceLinkClient(B.options, B.vault)
    cleanups.push(async () => restarted.stop())
    await restarted.tick()
    await A.tick()
    release(undefined)
    expect((await A.row(id))?.phase).toBe('uncertain')
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('continues a file selection once and keeps the absolute path on the receiving device', async () => {
    const firstChoice = crypto.randomUUID()
    const secondChoice = crypto.randomUUID()
    const selectedPath = 'D:\\another-course\\讲义.pdf'
    const run = vi.fn<NonNullable<ConstructorParameters<typeof DeviceLinkClient>[0]['autoExecuteTask']>>(
      async (task, _from, _id, _signal, _progress, _expires, path) => {
        if (task.continuation) return { phase: 'submitted', answer: path === selectedPath ? '已发送指定文件。' : '找不到指定文件。' }
        return { phase: 'waiting', answer: '请选择一份讲义。', choices: [
          { id: firstChoice, label: '讲义.pdf', detail: 'some-course' },
          { id: secondChoice, label: '讲义.pdf', detail: 'another-course' },
        ], localChoicePaths: { [firstChoice]: 'D:\\some-course\\讲义.pdf', [secondChoice]: selectedPath } }
      },
    )
    const { A, B, C, mobile } = await setup({ onBTask: run })
    A.startRealtime(50)
    B.startRealtime(50)
    C.startRealtime(50)
    const { task } = await A.sendTaskAndWait(mobile.device, { action: 'find_file', goal: '讲义' }, { timeoutMs: 2000 })
    const id = task.route.id
    expect(task.phase).toBe('waiting')
    expect(task.localChoicePaths).toBeUndefined()
    expect((await B.row(id))?.localChoicePaths?.[secondChoice]).toBe(selectedPath)

    const wrongDevice = await C.send(mobile.device, {
      type: 'task', action: 'find_file', goal: '讲义', continuation: { task: id, choice: secondChoice },
    })
    expect((await C.waitForTask(wrongDevice, { timeoutMs: 2000 })).task.phase).toBe('failed')
    expect(run).toHaveBeenCalledTimes(1)

    const child = await A.chooseTaskFile(id, secondChoice)
    expect((await A.waitForTask(child, { timeoutMs: 2000 })).task.answer).toBe('已发送指定文件。')
    expect(run.mock.calls[1][6]).toBe(selectedPath)
    expect((await B.row(id))?.localChoicePaths).toBeUndefined()
    await expect(A.chooseTaskFile(id, firstChoice)).rejects.toThrow('已处理')
    expect(run).toHaveBeenCalledTimes(2)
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

it('delivers a chat file selection through the encrypted hub when the phone polls later', async () => {
  const { A, B, C } = await setup()
  const { createSeedLibrary } = await import('../../domain/seed')
  const data = createSeedLibrary()
  const grant = { capability: 'file_read', mode: 'allow', targetKind: 'directory', target: 'D:/家教' }
  const computer = { ...data.companion.computer, enabled: true, grants: [grant] }
  const files = ['数学-3.docx', '数学-3-原卷逐题解答.pdf'].map(name => ({
    name, path: 'D:/家教/' + name, size: 3, isDirectory: false,
  }))
  const invoke = vi.fn(async (command: string, args: { path: string }) => {
    if (command === 'computer_execute') return { entries: files, complete: true }
    if (command === 'device_link_read_file_chunk' && args.path === files[0].path)
      return { size: 3, dataB64: btoa('abc') }
    throw Error('unexpected file access')
  })
  vi.doMock('./runtime', () => ({ getActiveDeviceLink: () => A }))
  vi.doMock('../../state/useLibraryStore', () => ({
    useLibraryStore: { getState: () => ({ data: { ...data, companion: { ...data.companion, computer } } }) },
  }))
  vi.doMock('@tauri-apps/api/core', () => ({ invoke }))
  try {
    const { prepareTransferTurn } = await import('../companion/agent/transferTurn')
    const turn = (text: string) => prepareTransferTurn(text, 'test', { requestPermission: async () => true })?.()
    expect(await turn('把家教文件夹里的数学-3发到我手机上')).toContain('1. 数学-3.docx')
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(await turn('第一个')).toContain('加密上传')
    const id = A.getSnapshot().rows.find(row => row.payload.type === 'file')!.route.id
    expect(await C.row(id)).toBeUndefined()
    await B.tick()
    await B.files.transfer(id)
    expect(await (await B.files.file(id))?.text()).toBe('abc')
    expect((await B.row(id))?.transfer).toBe('verified')
  } finally {
    vi.doUnmock('./runtime')
    vi.doUnmock('../../state/useLibraryStore')
    vi.doUnmock('@tauri-apps/api/core')
  }
})
