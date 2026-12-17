import { ConfigScopes } from '../../../desktop/src/modules/device-sync/config/ConfigScopes'
import { useConfigScopes } from '../../../desktop/src/modules/device-sync/config/useConfigScopes'
import { useState } from 'react'
import { conflicts, fetchTransport, heads, SyncHttpError } from '@yiyu/sync'
import { getSnapshot, join, resolveVersion, sync } from '../repository'
import type { Action } from './HomePage'
import { CompanionSettings } from '../companion/CompanionSettings'
import { VoiceSettings } from '../companion/VoiceSettings'
import { PhoneAccessSettings } from '../companion/PhoneAccessSettings'
import { HubMigration } from '../components/HubMigration'
import '../native'
import { ConfigHandoffPanel } from '../../../desktop/src/modules/device-sync/config/ConfigHandoffPanel'
import { mobileConfigHandoff } from '../configHandoff'
import { DeviceSelfCheck } from '../../../desktop/src/modules/device-sync/DeviceSelfCheck'
export function SettingsPage({
  snapshot,
  action,
}: {
  snapshot: ReturnType<typeof getSnapshot>
  action: Action
}) {
  const { state, lastSync, syncStatus } = snapshot
  const [invitation, setInvitation] = useState(''),
    [apiKey, setApiKey] = useState(''),
    [message, setMessage] = useState('')
  const [inherit, setInherit] = useConfigScopes()
  const [deviceName, setDeviceName] = useState('我的安卓设备')
  const [joining, setJoining] = useState(false)
  const handoff = state ? mobileConfigHandoff(state.config) : undefined
  const selfCheck = <DeviceSelfCheck key={state ? `${state.config.device}/${state.config.url}` : 'unpaired'}
    state={state} transport={fetchTransport} lastSync={lastSync} status={syncStatus}
    captureError={snapshot.captureError} configAvailable={Boolean(handoff)} />
  return (
    <section className="connection">
      <p className="eyebrow">一隅随行 · {window.YiyuMobile ? '安卓端' : '网页预览'} · DEC130</p>
      <h1>连接与设置</h1>
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      <section className="paper-card">
        <h2>让一隅，随你同行</h2>
        {state ? (
          <>
            <p>已配对 · {state.config.name}</p>
            <button disabled={snapshot.busy} onClick={() => void action(sync)}>{snapshot.busy ? '正在同步…' : '现在同步'}</button>
            {selfCheck}
            <HubMigration current={state.config.url} />
            {joining ? <p role="status">正在完成配对设置…</p> : <ConfigHandoffPanel client={handoff}/>}
            {snapshot.configError && <p className="footnote" role="status">{snapshot.configError}</p>}
            <p className="footnote">
              {syncStatus === 'awaiting-application' ? '已收到修改，等待本机应用' : syncStatus === 'exchanging' || state.more ? `仍在追赶，已收到第 ${state.cursor} 条记录` : lastSync ? `最近同步 ${new Date(lastSync).toLocaleTimeString()}` : '等待同步'} ·{' '}
              {state.pending.length} 项待发送
            </p>
            {conflicts(state)
              .filter((key) =>
                [
                  'todos',
                  'assignments',
                  'courses',
                  'calendar',
                  'diary',
                  'moods',
                  'ideas',
                  'chat',
                ].includes(key.split('/')[0]),
              )
              .map((key) => (
                <details key={key}>
                  <summary>有不同修改 · {key.split('/')[0]}</summary>
                  {heads(state, key).map((version) => (
                    <div key={version.id}>
                      <pre>{JSON.stringify(version.value, null, 2) ?? '删除记录'}</pre>
                      <button
                        onClick={() => {
                          if (confirm('使用这一版本？其他分支不会自动合并，请先核对内容。'))
                            void action(() => resolveVersion(key, version.id))
                        }}
                      >
                        使用这一版
                      </button>
                    </div>
                  ))}
                </details>
              ))}
          </>
        ) : (
          <>
            <label>这台设备的称呼<input aria-label="设备名称" maxLength={60} value={deviceName} onChange={event => setDeviceName(event.target.value)}/></label>
            <label>
              在电脑「设置 → 数据与同步 → 多端同步」点击「邀请另一台设备」，将邀请粘贴到这里
              <textarea
                value={invitation}
                onChange={(event) => setInvitation(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <ConfigScopes pairing scopes={inherit} onChange={setInherit}/>
            <button
              className="primary"
              disabled={joining || !invitation.trim() || !deviceName.trim()}
              onClick={() =>
                void action(async () => {
                  setJoining(true)
                  setMessage('')
                  try {
                    await join(invitation, deviceName.trim())
                    setInvitation('')
                    const connected = getSnapshot().state
                    if (inherit.length && connected) {
                      const config = mobileConfigHandoff(connected.config)
                      setMessage('已配对。请在「沿用已有配置」查看申请进度。')
                      try {
                        if (!config) setMessage('已配对，所选服务配置尚未接收。请在支持配置交接的 Android 安装版申请。')
                        else await config.request(inherit, true)
                      } catch (error) {
                        setMessage(error instanceof SyncHttpError && error.status === 404
                          ? '已配对，所选服务配置尚未接收。请更新中枢，再到「沿用已有配置」点「刷新交接状态」。'
                          : '已配对，所选服务配置尚未接收。请到「沿用已有配置」刷新交接状态或重新申请。')
                      }
                    }
                    void sync()
                  } finally { setJoining(false) }
                })
              }
            >
              连接我的中枢
            </button>
            {selfCheck}
          </>
        )}
        <p className="footnote">
          每台设备有自己的离线资料。邀请含密钥，请勿公开；同步不替代备份。远端使用受信任 HTTPS，无需同一
          Wi-Fi 或安装 VPN；服务器仍需单独准备。
        </p>
      </section>
      <CompanionSettings />
      <VoiceSettings />
      {window.YiyuMobile?.openPhoneTask && <section className="paper-card">
        <h2>手机代办</h2>
        <PhoneAccessSettings refreshKey={message} />
        <button onClick={() => window.YiyuMobile?.openPhoneTask?.('')}>选择应用或打开文件</button>
      </section>}
      <section className="paper-card">
        <h2>这台设备的对话模型</h2>
        <label>
          DeepSeek API Key
          <input
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
          />
        </label>
        <button
          disabled={!window.YiyuMobile}
          onClick={() => {
            const ok = window.YiyuMobile?.saveApiKey(apiKey.trim())
            setApiKey('')
            setMessage(ok ? '本机模型密钥已更新。' : '保存失败，原设置未确认改变。')
          }}
        >
          保存本机密钥
        </button>
        <p className="footnote">
          仅存 Android Keystore
          保护的本机密文；也可在上方申请加密交接。手动保存会改为本机配置，阻止原交接覆盖。保存空值删除手机密钥。聊天和想法工坊复用它，不自动发送其他资料。
        </p>
      </section>
      <details className="paper-card">
        <summary>安卓设备与电脑的能力边界</summary>
        <p>
          手机与平板保留：待办、作业、课表/日程、日记、心情记录与回望、想法工坊和小鱼对话。未选模块不提供入口，PC功能与旧资料不删除。
        </p>
        <p>
          仍未迁移：本地图片／音乐附件与歌词、作品级加密库、版本备份管理、PC专用浏览器与电脑操作、摄像头／永久语音唤醒、心率设备。跨端联动可向已配对设备发起任务，执行能力取决于对端版本和授权。
        </p>
      </details>
    </section>
  )
}
