import { useEffect, useState } from 'react'

const labels = {
  connected: '已连接',
  connecting: '已开启，等待系统连接',
  disabled: '未开启',
  unsupported: '当前版本不支持',
  unknown: '未能检查',
}

export function PhoneAccessSettings({ compact, refreshKey }: { compact?: boolean; refreshKey?: string }) {
  const bridge = window.YiyuMobile
  const [access, setAccess] = useState(() => bridge?.phoneTaskAccess?.())
  const [model, setModel] = useState<boolean>()
  useEffect(() => {
    if (!bridge?.phoneTaskAccess) return
    const refresh = () => {
      if (document.hidden) return
      setAccess(bridge.phoneTaskAccess?.())
      setModel(bridge.phoneModelConfigured?.())
    }
    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('yiyu-link-resume', refresh)
    document.addEventListener('visibilitychange', refresh)
    const timer = window.setInterval(() => {
      if (!document.hidden) setAccess(bridge.phoneTaskAccess?.())
    }, 3000)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('yiyu-link-resume', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [bridge, refreshKey])
  if (!access || !bridge) return null
  if (access === 'unsupported') return <p className="footnote">当前版本可打开应用，不支持操作应用内的控件。</p>
  return (
    <div className="phone-access">
      <strong role="status">{compact ? '应用内操作' : '一隅 · 手机代办'} · {labels[access]}</strong>
      <p className="footnote">
        {access === 'connected' ? '发起端确认后，可在指定应用内搜索、点击、滚动或控制播放。请保持手机解锁。'
          : '打开应用后还要搜索、点击或播放，请在系统无障碍设置中开启「一隅 · 手机代办」。桌面停靠权限只用于桌宠。'}
      </p>
      {model === false && <p className="footnote">还需在一隅设置中沿用电脑的 DeepSeek 配置，或在模型服务中保存本机密钥。</p>}
      <details>
        <summary>授权范围与常见问题</summary>
        <p className="footnote">系统无障碍权限可以读取和操作界面。代办仅在任务期间处理指定应用的可见控件，目标与经过过滤的界面信息会交给配置的模型。可在手机上停止任务或撤销授权。</p>
        <p className="footnote">若系统提示设置受限，请先核实安装包来源，再查看一隅的应用信息。无需开启通知读取或文件访问来控制播放。</p>
        <button type="button" onClick={() => bridge.openLinkAppSettings?.()}>查看应用信息</button>
      </details>
      <button type="button" onClick={() => bridge.openPhoneTaskAccess?.()}>
        {access === 'connected' ? '管理代办授权' : '打开无障碍设置'}
      </button>
    </div>
  )
}
