import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useLibraryStore } from '../../state/useLibraryStore'
import { isDeviceSyncActive, transport, useDeviceSync } from '../device-sync/runtime'
import { DeviceLinkDesk } from './DeviceLinkDesk'
import { desktopExecutor } from './desktopExecutor'
import { useDeviceLink, useLinkView, type DeviceExecutor } from './runtime'
import { loadDeviceLinkSettings, saveDeviceLinkSettings, type DeviceLinkLocalSettings } from './settings'

const native = '__TAURI_INTERNALS__' in window

async function notifyDesktop(linkSource: string, title: string, body: string) {
  if (!native) return
  try {
    const policy = useLibraryStore.getState().data.companion.computer
    if (!policy.enabled) return
    await invoke('computer_execute', {
      request: { action: 'notify', params: { linkSource, title, body: body.slice(0, 200) } },
      policy,
      confirmed: true,
    })
  } catch {
    // An unavailable overlay must not interrupt background delivery.
  }
}

const executor: DeviceExecutor = {
  ...desktopExecutor,
  onIncomingEvent(row) {
    const settings = loadDeviceLinkSettings()
    if (!settings.desktopNotifyOnMessage) return
    if (row.payload.type === 'notification') {
      void notifyDesktop(row.payload.app.trim() || '手机', row.payload.title.trim() || '新消息', row.payload.text)
    } else if (row.payload.type === 'file' && row.savedPath) {
      void notifyDesktop('跨端快传', '文件已保存', row.payload.name)
    }
  },
}

function DesktopLinkSettings({ client }: Pick<ReturnType<typeof useDeviceLink>, 'client'>) {
  const { notificationTiming: timing } = useLinkView(client)
  const [settings, setSettings] = useState<DeviceLinkLocalSettings>(() => loadDeviceLinkSettings())
  const [defaultDir, setDefaultDir] = useState('')

  useEffect(() => {
    if (!native) return
    void invoke<string>('device_link_default_receive_dir').then(setDefaultDir).catch(() => undefined)
  }, [])

  const update = (patch: Partial<DeviceLinkLocalSettings>) => {
    const next = saveDeviceLinkSettings(patch)
    setSettings(next)
    if (native && patch.keepOnlineInTray !== undefined) {
      void invoke('device_link_set_background', { enabled: next.keepOnlineInTray }).catch(() => undefined)
    }
  }

  return (
    <>
      <label>
        <span>允许已配对设备查文件、查网页和开应用。受信任工作站会搜索本机固定盘，唯一精确匹配的文件将自动加密回传，其他匹配需在发起端选择。</span>
        <input type="checkbox" checked={settings.allowRemoteControl} onChange={e => update({ allowRemoteControl: e.target.checked })} />
      </label>
      <label>
        <span>允许发起端确认后自动执行电脑代办</span>
        <input type="checkbox" checked={settings.allowRemoteAssist} onChange={e => update({ allowRemoteAssist: e.target.checked })} />
      </label>
      <label>
        <span>关闭主窗口时退到系统托盘保持跨端在线</span>
        <input type="checkbox" checked={settings.keepOnlineInTray} onChange={e => update({ keepOnlineInTray: e.target.checked })} />
      </label>
      <label>
        <span>收到微信、QQ 消息或自动保存文件时，在屏幕顶部居中提醒</span>
        <input type="checkbox" checked={settings.desktopNotifyOnMessage} onChange={e => update({ desktopNotifyOnMessage: e.target.checked })} />
      </label>
      {timing && (
        <small>
          最近收件 {new Date(timing.at).toLocaleTimeString()} · 电脑校验与入库 {timing.processingMs} 毫秒
          {timing.retried && ' · 本次收件曾重连'}
          <br />
          {timing.elapsedMs >= timing.processingMs
            ? `从手机监听到电脑收件约 ${timing.elapsedMs} 毫秒，受两端时钟偏差影响。`
            : '两端时钟有偏差，无法估算传输耗时。'}
        </small>
      )}
      <label>
        <span>收到文件后自动下载并保存到固定目录</span>
        <input type="checkbox" checked={settings.autoDownloadFiles} onChange={e => update({ autoDownloadFiles: e.target.checked })} />
      </label>
      <div>
        <span>固定接收目录（留空则使用默认目录：{defaultDir || '下载\\一隅接收'}）</span>
        <input
          type="text"
          placeholder={defaultDir || '默认：下载\\一隅接收'}
          value={settings.receiveDir}
          onChange={e => update({ receiveDir: e.target.value })}
        />
      </div>
    </>
  )
}

export function DesktopDeviceLink() {
  const config = useDeviceSync(state => state.state?.config)
  const libraryPath = useLibraryStore(state => state.health?.libraryPath)
  const active = config && (config.libraryScope === libraryPath || !libraryPath) && isDeviceSyncActive(config)
  const connection = useDeviceLink(active ? config : undefined, transport, executor)

  useEffect(() => {
    if (!native) return
    const settings = loadDeviceLinkSettings()
    void invoke('device_link_set_background', { enabled: Boolean(active) && settings.keepOnlineInTray }).catch(() => undefined)
  }, [active])

  return (
    <DeviceLinkDesk
      {...connection}
      connected={Boolean(active)}
      executor={executor}
      settingsExtra={<DesktopLinkSettings client={connection.client} />}
      onConnect={() => useLibraryStore.getState().openAgentDestination({ destination: 'settings', section: 'sync' })}
    />
  )
}
