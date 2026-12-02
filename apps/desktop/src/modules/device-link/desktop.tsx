import { invoke } from '@tauri-apps/api/core'
import { useLibraryStore } from '../../state/useLibraryStore'
import { createComputerService } from '../../infrastructure/computerService'
import { isDeviceSyncActive, transport, useDeviceSync } from '../device-sync/runtime'
import { DeviceLinkDesk } from './DeviceLinkDesk'
import { useDeviceLink, type DeviceExecutor } from './runtime'

const native = '__TAURI_INTERNALS__' in window
const executor: DeviceExecutor = {
  platform: native ? 'windows' : 'preview',
  actions: native ? ['open_app', 'open_url', 'assist', 'request_file'] : ['request_file'],
  async run(action, goal) {
    try {
      if (action === 'open_app') await invoke('device_link_open_app', { name: goal })
      else if (action === 'open_url') await invoke('open_reply_link', { url: goal })
      else if (action === 'assist') {
        await createComputerService(useLibraryStore.getState().data.companion.computer).execute({ action: 'takeover_prepare', params: { goal } }, true)
        return { phase: 'waiting', answer: '已打开目标电脑上的代办面板。请在本机选择操作窗口，完成并核对后发回结果。' }
      } else return { phase: 'failed', answer: '此设备暂不支持此任务。' }
      return { phase: 'submitted', answer: 'Windows 已接收打开请求。' }
    } catch (error) { return { phase: 'failed', answer: error instanceof Error ? error.message : String(error) } }
  },
}

export function DesktopDeviceLink() {
  const config = useDeviceSync(state => state.state?.config)
  const libraryPath = useLibraryStore(state => state.health?.libraryPath)
  const active = config && (config.libraryScope === libraryPath || !libraryPath) && isDeviceSyncActive(config)
  const connection = useDeviceLink(active ? config : undefined, transport, executor)
  return <DeviceLinkDesk {...connection} connected={Boolean(active)} executor={executor} onConnect={() => useLibraryStore.getState().openAgentDestination({ destination: 'settings', section: 'sync' })}/>
}
