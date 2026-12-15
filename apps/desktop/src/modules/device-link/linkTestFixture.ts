import { afterEach, expect } from 'vitest'
import { DeviceLinkClient, createKey, type LinkCryptoProvider, type LinkVault, type SyncConfig, type Transport } from '@yiyu/sync'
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

export const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()?.() })

export async function setup(overrides?: {
  onATask?: NonNullable<ConstructorParameters<typeof DeviceLinkClient>[0]["autoExecuteTask"]>
  autoReceiveOnB?: boolean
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
    autoExecuteTask: overrides?.onATask,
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
    autoReceiveFile: overrides?.autoReceiveOnB ? () => true : undefined,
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
