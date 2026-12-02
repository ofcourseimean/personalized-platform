import { useEffect, useState, useSyncExternalStore } from 'react'
import { DeviceLinkClient, deviceLinkIntent, openLinkVault, type DeviceLinkView, type DeviceTaskOutcome, type LinkAction, type LinkPlatform, type SyncConfig, type Transport } from '@yiyu/sync'

export type DeviceExecutor = {
  platform: LinkPlatform
  actions: readonly LinkAction[]
  run(action: LinkAction, goal: string): Promise<DeviceTaskOutcome>
  save?(name: string, blob: Blob): Promise<void>
}
const empty: DeviceLinkView = { me: '', ready: false, rows: [], peers: [], error: '' }
const idleSubscribe = () => () => undefined
const idleSnapshot = () => empty
let activeLink: DeviceLinkClient | undefined

export function useLinkView(client?: DeviceLinkClient) {
  return useSyncExternalStore(client?.subscribe ?? idleSubscribe, client?.getSnapshot ?? idleSnapshot)
}

export function useDeviceLink(config: SyncConfig | undefined, transport: Transport, executor: DeviceExecutor) {
  const { url, space, key, device, token, name } = config ?? {}
  const [instance, setInstance] = useState<{ client?: DeviceLinkClient; error?: string }>({})
  useEffect(() => {
    if (!url || !space || !key || !device || !token || name === undefined) return
    let disposed = false
    let client: DeviceLinkClient | undefined
    const poll = () => { if (!document.hidden) void client?.tick() }
    const wake = () => poll()
    const interval = window.setInterval(poll, 7_000)
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', wake)
    void openLinkVault(`${space}/${device}`).then(vault => {
      if (disposed) return
      client = new DeviceLinkClient({ config: { url, space, key, device, token, name }, transport, platform: executor.platform, actions: executor.actions }, vault)
      activeLink = client
      setInstance({ client })
      void client.tick()
    }).catch(() => { if (!disposed) setInstance({ error: '本机设备联动存储无法打开。' }) })
    return () => {
      disposed = true
      client?.stop()
      if (activeLink === client) activeLink = undefined
      window.clearInterval(interval)
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [url, space, key, device, token, name, transport, executor])
  const current = instance.client?.options.config
  return { client: current?.device === device && current?.url === url && current?.token === token ? instance.client : undefined, error: instance.error }
}

export const openDeviceLinkDesk = () => window.dispatchEvent(new Event('yiyu:device-link-desk'))

export async function tryDeviceLinkTurn(message: string) {
  const client = activeLink
  if (!client) return
  const intent = deviceLinkIntent(message, client.getSnapshot().peers)
  if (!intent) return
  if ('error' in intent) return intent.error
  const { peers, text, action } = intent
  if (action && !peers[0].identity?.actions.includes(action)) return `${peers[0].name}没有启用这个任务。可从设备联动查看它支持的操作。`
  try {
    for (const peer of peers) {
      await client.send(peer.id, action ? { type: 'task', action, goal: text } : { type: 'message', text })
    }
    return `已排队发往${peers.map(peer => peer.name).join('、')}。可在「设备联动」查看回执。`
  } catch (error) { return error instanceof Error ? error.message : '联动请求没有保存。' }
}
