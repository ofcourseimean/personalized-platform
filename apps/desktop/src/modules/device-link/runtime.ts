import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  DeviceLinkClient,
  LONG_POLL_WAIT,
  openLinkVault,
  type AutoExecuteTask,
  type DeviceLinkOptions,
  type DeviceLinkRow,
  type DeviceLinkView,
  type DeviceTaskOutcome,
  type LinkAction,
  type LinkCryptoProvider,
  type LinkEnvelope,
  type LinkPayload,
  type LinkPlatform,
  type NativeFileReceipt,
  type SyncConfig,
  type Transport,
} from '@yiyu/sync'

export type DeviceExecutor = {
  platform: LinkPlatform
  actions: readonly LinkAction[]
  crypto?: LinkCryptoProvider
  run(action: LinkAction, goal: string, meta?: { from: string; taskId: string; confirmedBySender?: boolean; signal?: AbortSignal }): Promise<DeviceTaskOutcome>
  autoExecute?: AutoExecuteTask
  cancelNativeTask?(id: string, from: string): void
  autoReceiveFile?(row: DeviceLinkRow): boolean
  save?(name: string, blob: Blob, row: DeviceLinkRow): Promise<string | undefined>
  readNativeFileReceipts?(config: Pick<SyncConfig, 'space' | 'device'>): readonly NativeFileReceipt[]
  retainNativeFileOffer?(envelope: LinkEnvelope): void
  cancelNativeFile?(row: DeviceLinkRow): void
  openSaved?(path: string, revealInFolder?: boolean): Promise<void>
  replyNotification?(request: Extract<LinkPayload, { type: 'notify_reply' }>, from: string): Promise<{ ok: boolean; note: string }>
  onIncomingEvent?: DeviceLinkOptions['onIncomingEvent']
}

const empty: DeviceLinkView = { me: '', ready: false, online: false, rows: [], peers: [], error: '' }
const idleSubscribe = () => () => undefined
const idleSnapshot = () => empty
let activeLink: DeviceLinkClient | undefined

export function useLinkView(client?: DeviceLinkClient) {
  return useSyncExternalStore(client?.subscribe ?? idleSubscribe, client?.getSnapshot ?? idleSnapshot)
}

export function getActiveDeviceLink(): DeviceLinkClient | undefined {
  return activeLink
}

export function getRecentMirroredNotifications(limit = 20): DeviceLinkRow[] {
  if (!activeLink) return []
  const snapshot = activeLink.getSnapshot()
  return snapshot.rows
    .filter(row => row.payload.type === 'notification' && row.route.to === snapshot.me)
    .slice(0, Math.max(1, Math.min(limit, 50)))
}

export function useDeviceLink(config: SyncConfig | undefined, transport: Transport, executor: DeviceExecutor) {
  const { url, space, key, device, token, name } = config ?? {}
  const [instance, setInstance] = useState<{ client?: DeviceLinkClient; error?: string }>({})
  useEffect(() => {
    if (!url || !space || !key || !device || !token || name === undefined) return
    let disposed = false
    let client: DeviceLinkClient | undefined
    const android = executor.platform === 'android'
    let paused = false
    const wake = () => {
      const hidden = android && (paused || document.hidden)
      client?.pauseReceiving(hidden)
      if (!hidden) void client?.tick()
    }
    const suspend = () => { paused = true; wake() }
    const resume = () => { paused = false; wake() }
    if (android) {
      window.addEventListener('yiyu-link-pause', suspend)
      window.addEventListener('yiyu-link-resume', resume)
    }
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', wake)
    void openLinkVault(`${space}/${device}`).then(vault => {
      if (disposed) return
      client = new DeviceLinkClient(
        {
          config: { url, space, key, device, token, name },
          transport,
          platform: executor.platform,
          actions: executor.actions,
          crypto: executor.crypto,
          autoReceiveFile: executor.autoReceiveFile,
          saveReceivedFile: executor.save,
          readNativeFileReceipts: executor.readNativeFileReceipts && (() => executor.readNativeFileReceipts!({ space, device })),
          retainNativeFileOffer: executor.retainNativeFileOffer,
          cancelNativeFile: executor.cancelNativeFile,
          autoExecuteTask: executor.autoExecute,
          cancelNativeTask: executor.cancelNativeTask,
          replyNotification: executor.replyNotification,
          onIncomingEvent: executor.onIncomingEvent,
        },
        vault,
      )
      activeLink = client
      setInstance({ client })
      if (android) client.pauseReceiving(paused || document.hidden)
      client.startRealtime(LONG_POLL_WAIT)
    }).catch(() => { if (!disposed) setInstance({ error: '本机设备联动存储无法打开。' }) })
    return () => {
      disposed = true
      client?.stop()
      if (activeLink === client) activeLink = undefined
      window.removeEventListener('online', wake)
      window.removeEventListener('yiyu-link-pause', suspend)
      window.removeEventListener('yiyu-link-resume', resume)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [url, space, key, device, token, name, transport, executor])
  const current = instance.client?.options.config
  return { client: current?.device === device && current?.url === url && current?.token === token ? instance.client : undefined, error: instance.error }
}

export const openDeviceLinkDesk = () => window.dispatchEvent(new Event('yiyu:device-link-desk'))

export function formatDeviceLinkToolSummary(res: { device: string; action: string; answer: string; file?: { name: string; savedPath?: string } }) {
  return `${res.device}：${res.answer}${res.file?.savedPath ? `（已保存：${res.file.savedPath}）` : ''}`
}
