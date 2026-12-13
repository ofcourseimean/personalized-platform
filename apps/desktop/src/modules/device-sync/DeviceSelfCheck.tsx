import { useState } from 'react'
import { checkDevice, type DeviceCheck, type SyncProgress, type SyncState, type Transport } from '@yiyu/sync'
import './deviceSelfCheck.css'

const guidance = {
  unpaired: '尚未配对。请在已有电脑的「设置 → 数据与同步 → 多端同步」生成邀请。',
  offline: '设备当前离线。恢复网络后，再运行自检。',
  unreachable: '未能连接中枢。请检查网络、中枢服务和 HTTPS 证书后再试。',
  unauthorized: '中枢拒绝当前设备凭证，撤销状态未知。请让管理设备核对设备列表。',
  revoked: '此设备已被撤销。请先保留本机修改，再联系管理设备重新配对。',
  unknown: '暂时无法确认中枢状态。请核对中枢版本和反向代理设置，再运行自检。',
  mismatch: '中枢身份或同步历史不符。请让管理员核对迁址和恢复记录。',
  full: '中枢空间不足。请让管理员检查磁盘和中枢容量报告。',
}

export function DeviceSelfCheck({ state, transport, lastSync, status, captureError, configAvailable, paused }: {
  state: SyncState | null
  transport: Transport
  lastSync?: string
  status?: SyncProgress['status']
  captureError?: string
  configAvailable: boolean
  paused?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<DeviceCheck>()
  const lastSuccess = lastSync || state?.lastCaughtUp
  return <section className="device-self-check" aria-label="设备自检" aria-busy={busy}>
    <button type="button" data-settings-anchor="设备自检" disabled={busy} onClick={async () => {
      setBusy(true)
      setResult(undefined)
      try { setResult(await checkDevice(state, transport, navigator.onLine)) }
      finally { setBusy(false) }
    }}>{busy ? '正在自检…' : '设备自检'}</button>
    {result && <div className="device-self-check-result" role="status">
      <p>{result.status === 'verified' ? '中枢可达，当前设备凭证有效。' : guidance[result.status]}</p>
      {state && <>
        <p>{lastSuccess ? `最近一次同步完成于 ${new Date(lastSuccess).toLocaleString('zh-CN')}` : '最近一次同步完成时间未知'} · {state.pending.length} 项待发送</p>
        {paused && <p>当前本机资料库与配对时不同。请在连接管理中核对恢复途径。</p>}
        {captureError ? <p>{captureError}</p> : status === 'awaiting-application' || state.application
          ? <p>已收到修改，等待本机应用。结束当前编辑后可点「现在同步」。</p>
          : (state.more || status === 'exchanging') && <p>仍在追赶同步历史，已收到第 {state.cursor} 条记录。</p>}
      </>}
      {result.status === 'verified' && <>
        {result.history === 'mismatch' && <p>{guidance.mismatch}</p>}
        {result.history === 'unknown' && <p>本机游标对应的历史版本尚未核验。</p>}
        {result.remaining ? <p>自检时中枢还有 {result.remaining} 条历史待接收。</p>
          : result.more && <p>自检时中枢仍有历史待接收。</p>}
        <p>{result.full === undefined ? '中枢容量未知。' : result.full ? guidance.full : '中枢同步配额尚有余量。'}</p>
        <p>{!result.link ? '设备联动支持情况未知。' : !result.link.registered ? '中枢支持联动。请打开设备联动，让此设备完成登记。'
          : result.link.peers ? `最近有 ${result.link.peers} 台其他设备与中枢联动。`
            : '此设备已登记联动。请在另一台设备打开设备联动并检查网络。'}</p>
        <p>{!configAvailable ? '此客户端无法接收配置交接。' : result.config === undefined ? '中枢的配置交接支持情况未知。'
          : result.config ? '中枢支持配置交接。请在「沿用已有配置」查看申请状态。' : '中枢暂不支持配置交接，请更新中枢。'}</p>
      </>}
    </div>}
  </section>
}
