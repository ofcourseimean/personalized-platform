// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { DeviceLinkClient, createKey, deviceLinkIntent, FILE_CHUNK, type DeviceLinkPeer, type LinkVault, type SyncConfig, type Transport } from '@yiyu/sync'
// @ts-expect-error Hub relay is also directly exercised in Node without a TypeScript build.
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
async function setup() {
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
  const options = (name: string, pairing: typeof owner, transport: Transport) => ({
    options: { config: { ...pairing, url, key, name } satisfies SyncConfig, transport, platform: 'windows' as const, actions: ['open_app', 'open_url', 'request_file'] as const },
    vault: vault(),
  })
  const a = options('书房电脑', owner, transport)
  const c = options('另一台电脑', other, transport)
  let interrupt = false
  const b = options('随身手机', mobile, async (...args) => {
    const body = args[3] as { operation: string; index?: number }
    if (interrupt && body.operation === 'file_get' && body.index === 1) throw Error('test offline')
    return transport(...args)
  })
  const A = new DeviceLinkClient(a.options, a.vault), B = new DeviceLinkClient(b.options, b.vault), C = new DeviceLinkClient(c.options, c.vault)
  await Promise.all([A.tick(), B.tick(), C.tick()])
  await Promise.all([A.tick(), B.tick(), C.tick()])
  for (const link of [A, B, C]) expect(link.getSnapshot().error).toBe('')
  return { A, B, C, b, store, owner, mobile, interrupt: (value: boolean) => { interrupt = value } }
}

describe('paired device links', () => {
  it('queues messages, returns read and task receipts, and does not execute a cancelled or duplicate task', async () => {
    const { A, B, C, b, store, owner, mobile } = await setup()
    const to = b.options.config.device
    const id = await A.send(to, { type: 'message', text: '仅有收件设备能读到我' })
    await A.tick()
    expect(await C.row(id)).toBeUndefined()
    const backup = store.db.prepare('SELECT payload FROM link_events WHERE id=?').get(id).payload
    expect(backup).not.toContain('仅有收件设备')
    const envelope = JSON.parse(backup)
    await expect(C.call('send', { envelope })).rejects.toThrow()
    await expect(C.call('file_state', { file: id })).rejects.toThrow()
    await B.tick()
    expect((await B.row(id))?.payload).toEqual({ type: 'message', text: '仅有收件设备能读到我' })
    await B.markRead(id)
    await B.tick()
    await A.tick()
    expect((await A.row(id))?.read).toBe(true)

    const task = await A.send(to, { type: 'task', action: 'open_app', goal: '记事本' })
    await A.tick()
    await B.tick()
    await A.tick()
    expect((await A.row(task))?.phase).toBe('received')
    let runs = 0
    const runner = async () => { runs++; return { phase: 'submitted' as const, answer: '已交给系统' } }
    const outcomes = await Promise.allSettled([B.execute(task, runner), B.execute(task, runner)])
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(runs).toBe(1)
    await B.tick()
    await A.tick()
    expect((await A.row(task))?.phase).toBe('submitted')

    const cancelled = await A.send(to, { type: 'task', action: 'open_app', goal: '画图' })
    await A.cancel(cancelled)
    await A.tick()
    await B.tick()
    expect((await B.row(cancelled))?.phase).toBe('cancelled')
    await expect(B.execute(cancelled, runner)).rejects.toThrow()
    expect(runs).toBe(1)

    store.revoke(store.authenticate(owner.token), mobile.device)
    await A.tick()
    expect(A.getSnapshot().peers.some(peer => peer.id === to)).toBe(false)
    await expect(B.call('poll', { ack: [] })).rejects.toThrow()
  })

  it('resumes actual ciphertext chunks across restarts and verifies the exact file', async () => {
    const { A, B, C, b, store, interrupt } = await setup()
    const id = await A.offer(b.options.config.device, new File([new Uint8Array(FILE_CHUNK + 900).fill(42)], '原稿.pdf', { type: 'application/pdf' }))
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
    const retry = new DeviceLinkClient(b.options, b.vault)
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
    expect(store.db.prepare('SELECT closed FROM link_files WHERE id=?').get(id).closed).toBe(1)
  })

  it('addresses named devices without routing ordinary chat or ambiguous device names', () => {
    const peer = { id: crypto.randomUUID(), name: '书房电脑', identity: {} } as DeviceLinkPeer
    expect(deviceLinkIntent('小鱼，让书房电脑打开记事本', [peer])).toEqual({ peers: [peer], text: '记事本', action: 'open_app' })
    expect(deviceLinkIntent('发给书房电脑：到家了', [peer])).toEqual({ peers: [peer], text: '到家了' })
    expect(deviceLinkIntent('今天有用到书房电脑', [peer])).toBeUndefined()
    expect(deviceLinkIntent('让书房电脑打开记事本', [peer, { ...peer, id: crypto.randomUUID() }])).toHaveProperty('error')
  })
})
