import { fetchTransport, FILE_CHUNK, type DeviceTaskOutcome, type SyncConfig } from '@yiyu/sync'
import { DeviceLinkDesk } from '../../desktop/src/modules/device-link/DeviceLinkDesk'
import { useDeviceLink, type DeviceExecutor } from '../../desktop/src/modules/device-link/runtime'
import type { MobileNative } from './native'

type NativeResult = { id: string; status: DeviceTaskOutcome['phase']; note: string }
function waitForNative(id: string, start: () => void, timeout = 12_000) {
  return new Promise<NativeResult>((resolve, reject) => {
    const finish = () => { window.removeEventListener('yiyu-device-link', receive); window.clearTimeout(timer) }
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<NativeResult>).detail
      if (detail?.id !== id) return
      finish()
      resolve(detail)
    }
    const timer = window.setTimeout(() => { finish(); reject(Error('系统暂未返回结果，请在这台设备上核对。')) }, timeout)
    window.addEventListener('yiyu-device-link', receive)
    try { start() } catch (error) { finish(); reject(error) }
  })
}

function makeExecutor(bridge?: MobileNative): DeviceExecutor {
  return {
    platform: bridge?.linkRun ? 'android' : 'preview',
    actions: bridge?.linkRun
      ? ['open_app', 'open_url', 'request_file', ...(bridge.linkCapabilities?.() === 'assist' ? ['assist' as const] : [])]
      : ['request_file'],
    async run(action, goal) {
      if (!bridge?.linkRun) return { phase: 'failed', answer: '请在手机或平板的一隅应用内执行。' }
      const id = crypto.randomUUID()
      const result = await waitForNative(id, () => bridge.linkRun?.(id, action, goal))
      return { phase: result.status, answer: result.note }
    },
    save: bridge?.linkStage && bridge.linkSave ? async (name, blob) => {
      const id = crypto.randomUUID()
      try {
        for (let offset = 0; offset < Math.max(1, blob.size); offset += FILE_CHUNK) {
          const bytes = new Uint8Array(await blob.slice(offset, offset + FILE_CHUNK).arrayBuffer())
          let binary = ''
          for (let index = 0; index < bytes.length; index += 16_384) binary += String.fromCharCode(...bytes.subarray(index, index + 16_384))
          if (!bridge.linkStage?.(id, name, btoa(binary))) throw Error('本机文件准备失败。')
        }
        const result = await waitForNative(id, () => bridge.linkSave?.(id), 5 * 60_000)
        if (result.status !== 'completed') throw Error(result.note)
      } finally { bridge.linkDiscard?.(id) }
    } : undefined,
  }
}

const executor = makeExecutor(window.YiyuMobile)
export function MobileDeviceLink({ config, onConnect }: { config?: SyncConfig; onConnect(): void }) {
  const connection = useDeviceLink(config, fetchTransport, executor)
  return <DeviceLinkDesk {...connection} connected={Boolean(config)} executor={executor} onConnect={onConnect}/>
}
