import { useEffect, useState } from 'react'
import type { MobileNative } from './native'
import { PhoneAccessSettings } from './companion/PhoneAccessSettings'

type MirrorStatus = {
  permissionGranted: boolean
  enabled: boolean
  quickReply: boolean
  keepAlive: boolean
  serviceRunning?: boolean
  listenerConnected?: boolean
  notificationsVisible?: boolean
  backgroundRestricted?: boolean
  batteryOptimized?: boolean
  lastBackgroundPoll?: number
  lastBackgroundError?: number
  lastDelivery?: { at: number; listenerMs: number; prepareMs: number; requestMs: number; stored: boolean }
  packages: string[]
}
type LaunchableApp = { pkg: string; label: string }

const PRESET_APPS: LaunchableApp[] = [
  { pkg: 'com.tencent.mm', label: '微信' },
  { pkg: 'com.tencent.mobileqq', label: 'QQ' },
]

function readMirrorStatus(bridge?: MobileNative): MirrorStatus | undefined {
  if (!bridge?.linkMirrorStatus) return undefined
  try {
    return JSON.parse(bridge.linkMirrorStatus()) as MirrorStatus
  } catch {
    return undefined
  }
}

export function AndroidLinkSettings() {
  const bridge = window.YiyuMobile
  const [status, setStatus] = useState<MirrorStatus | undefined>(() => readMirrorStatus(bridge))
  const [startFailed, setStartFailed] = useState(false)
  const [downloads, setDownloads] = useState(() => bridge?.linkDownloadAccess?.())
  const [showApps, setShowApps] = useState(false)
  const [apps, setApps] = useState<LaunchableApp[]>([])

  const refresh = () => {
    setStatus(readMirrorStatus(bridge))
    setDownloads(bridge?.linkDownloadAccess?.())
  }

  useEffect(() => {
    const onFocus = () => { if (!document.hidden) refresh() }
    const timer = window.setInterval(onFocus, 2500)
    window.addEventListener('focus', onFocus)
    window.addEventListener('yiyu-link-resume', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('yiyu-link-resume', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [])

  if (!bridge?.linkMirrorStatus || !status) return null

  const timing = status.lastDelivery
  const updateMirror = (patch: Partial<Pick<MirrorStatus, 'enabled' | 'quickReply' | 'packages'>>) => {
    bridge.setLinkMirrorConfig?.(JSON.stringify(patch))
    refresh()
  }

  const togglePackage = (pkg: string) => {
    const next = status.packages.includes(pkg)
      ? status.packages.filter(item => item !== pkg)
      : [...status.packages, pkg]
    updateMirror({ packages: next })
  }

  const toggleKeepAlive = (enabled: boolean) => {
    setStartFailed(bridge.setLinkKeepAlive?.(enabled) !== true)
    refresh()
  }

  const toggleAppPicker = () => {
    if (!showApps && !apps.length && bridge.listLaunchableApps) {
      try {
        setApps(JSON.parse(bridge.listLaunchableApps()) as LaunchableApp[])
      } catch {
        setApps([])
      }
    }
    setShowApps(prev => !prev)
  }

  return (
    <div style={{ display: 'grid', gap: '8px', fontSize: '.86rem' }}>
      <PhoneAccessSettings compact />
      {downloads && downloads !== 'unsupported' && (
        <section style={{ display: 'grid', gap: 6, lineHeight: 1.55 }}>
          <strong>下载文件自动定位 · {downloads === 'granted' ? '已开启' : '未开启'}</strong>
          <span>可选开启「所有文件访问」。快传只查下载目录第一层，“第一个”按最近修改时间选，发送前由你确认。也可以只选单个文件。</span>
          <button type="button" onClick={() => bridge.openLinkDownloadSettings?.()}>
            {downloads === 'granted' ? '管理文件访问权限' : '去系统设置授权'}
          </button>
        </section>
      )}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
        <span>系统通知读取权限：{status.permissionGranted ? '已授权' : '未开启'}</span>
        <button type="button" onClick={() => bridge.openNotificationListenerSettings?.()}>
          {status.permissionGranted ? '管理通知权限' : '去开启通知权限'}
        </button>
      </div>

      <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <input
          type="checkbox"
          checked={status.enabled}
          onChange={e => updateMirror({ enabled: e.target.checked })}
        />
        <span>同步手机通知到电脑和其他端（默认关闭）</span>
      </label>

      {status.enabled && !status.permissionGranted && (
        <small style={{ opacity: 0.8 }}>请先点击「去开启通知权限」允许一隅读取通知，才会开始同步。</small>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
        <span>同步应用：</span>
        {PRESET_APPS.map(app => {
          const active = status.packages.includes(app.pkg)
          return (
            <button
              key={app.pkg}
              type="button"
              aria-pressed={active}
              onClick={() => togglePackage(app.pkg)}
              style={{ opacity: active ? 1 : 0.65 }}
            >
              {active ? '✓ ' : ''}{app.label}
            </button>
          )
        })}
        <button type="button" onClick={toggleAppPicker}>
          {showApps ? '收起应用列表' : '更多应用'}
        </button>
      </div>

      {showApps && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: '4px 8px', maxHeight: '140px', overflow: 'auto', padding: '6px', border: '1px solid var(--line)', borderRadius: '8px' }}>
          {apps.map(app => (
            <label key={app.pkg} style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '.8rem' }}>
              <input
                type="checkbox"
                checked={status.packages.includes(app.pkg)}
                onChange={() => togglePackage(app.pkg)}
              />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{app.label}</span>
            </label>
          ))}
        </div>
      )}

      <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <input
          type="checkbox"
          checked={status.quickReply}
          onChange={e => updateMirror({ quickReply: e.target.checked })}
        />
        <span>允许电脑端直接快捷回复收到的通知</span>
      </label>

      <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <input
          type="checkbox"
          checked={status.keepAlive}
          onChange={e => toggleKeepAlive(e.target.checked)}
        />
        <span>切到后台或息屏后保持在线（常驻通知）</span>
      </label>
      <div style={{ display: 'grid', gap: 6, fontSize: '.82rem', lineHeight: 1.5 }}>
        {status.enabled && status.permissionGranted && status.listenerConnected === false && (
          <span>通知监听尚未连接。若持续未恢复，请检查上方的通知读取权限。</span>
        )}
        {status.enabled && timing && (
          <div>
            最近一次通知请求 · {new Date(timing.at).toLocaleTimeString()} · {timing.stored ? '中枢已确认' : '中枢未确认'}
            <br />
            {timing.listenerMs >= 0 && `系统通知到监听约 ${timing.listenerMs} 毫秒 · `}
            发送准备 {timing.prepareMs} 毫秒 · 请求往返 {timing.requestMs} 毫秒
          </div>
        )}
        {startFailed && <span role="alert">未能更改后台服务，请检查系统设置。</span>}
        {!status.keepAlive && <span>离开一隅后会暂停接收指令。需要连续打开其他应用时，请开启后台在线，并允许一隅发送通知。</span>}
        {status.keepAlive && (
          <>
            {status.serviceRunning === true && <span>后台服务已运行，切到后台后接管连接。</span>}
            {status.serviceRunning === false && (
              <div>后台服务尚未运行。 <button type="button" onClick={() => toggleKeepAlive(true)}>重新启动</button></div>
            )}
            {!!status.lastBackgroundPoll && <span>最近一次后台联通　{new Date(status.lastBackgroundPoll).toLocaleString()}</span>}
            {!!status.lastBackgroundError && <span>上次后台连接失败于 {new Date(status.lastBackgroundError).toLocaleString()}，回到后台后会重试。</span>}
            {status.notificationsVisible === false && <span>常驻通知已被系统隐藏。可在应用设置中允许一隅发送通知。</span>}
            {status.backgroundRestricted ? <span>系统限制了一隅在后台运行。请检查应用的电池设置。</span>
              : status.batteryOptimized && <span>系统正在优化电池用量。若息屏后仍经常断联，可在应用设置中允许后台运行。</span>}
          </>
        )}
        {(status.keepAlive || startFailed) && bridge.openLinkAppSettings && (
          <button type="button" onClick={() => bridge.openLinkAppSettings?.()}>打开一隅的系统设置</button>
        )}
      </div>
    </div>
  )
}
