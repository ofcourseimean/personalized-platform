import { awaitingFile } from './requestedFile'
import { recentlyActive } from './presence'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRightLeft, ArrowUpToLine, CircleDot, FolderUp, MonitorSmartphone, Send, Settings2, Trash2, X } from 'lucide-react'
import { FILE_LIMIT, linkFolderArchive, type DeviceLinkClient } from '@yiyu/sync'
import { useLinkView, type DeviceExecutor } from './runtime'
import { DeviceLinkEntry } from './DeviceLinkEntry'
import './deviceLink.css'

type Tab = 'messages' | 'transfer'
type AppFilter = 'all' | 'wechat' | 'qq' | 'other'

const minutes = (date: number) => new Date(date).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function appBucket(pkg: string, app: string): AppFilter {
  const p = pkg.toLowerCase()
  const a = app.toLowerCase()
  if (p.includes('tencent.mm') || a.includes('微信') || a.includes('wechat')) return 'wechat'
  if (p.includes('tencent.mobileqq') || p.includes('tencent.tim') || a === 'qq' || a.includes('qq')) return 'qq'
  return 'other'
}

export function DeviceLinkDesk({
  client,
  executor,
  connected,
  onConnect,
  error,
  settingsExtra,
}: {
  client?: DeviceLinkClient
  executor: DeviceExecutor
  connected: boolean
  onConnect(): void
  error?: string
  settingsExtra?: ReactNode
}) {
  const pane = useRef<HTMLDialogElement>(null)
  const view = useLinkView(client)
  const [tab, setTab] = useState<Tab>('messages')
  const [appFilter, setAppFilter] = useState<AppFilter>('all')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [peer, setPeer] = useState('')
  const [draft, setDraft] = useState('')
  const [dragging, setDragging] = useState(false)
  const [notice, setNotice] = useState('')
  const [sending, setSending] = useState(false)
  const pick = useRef<HTMLInputElement>(null)
  const folderPick = useRef<HTMLInputElement>(null)

  const peers = view.peers.filter(device => device.identity)
  const selected = peers.find(device => device.id === peer) ?? (!peer && peers.length === 1 ? peers[0] : undefined)
  const onlinePeers = peers.filter(device => view.online && recentlyActive(device))

  const notifications = view.rows.filter(row => row.payload.type === 'notification')
  const transfers = view.rows.filter(row => row.payload.type === 'file' || row.payload.type === 'snippet' || row.payload.type === 'message' || row.payload.type === 'task')

  const pendingFiles = transfers.filter(row => awaitingFile(row,view.me) || row.route.to === view.me && row.payload.type === 'file' && ['offered', 'downloading'].includes(row.transfer ?? '')).length
  const badge = notifications.length + pendingFiles

  const filteredNotifications = notifications.filter(row => {
    if (appFilter === 'all' || row.payload.type !== 'notification') return true
    return appBucket(row.payload.pkg, row.payload.app) === appFilter
  })

  const show = () => {
    if (pendingFiles) setTab('transfer')
    if (!pane.current?.open) pane.current?.showModal?.()
    void client?.tick()
  }

  useEffect(() => {
    const open = () => {
      if (executor.platform === 'android') setTab('transfer')
      if (!pane.current?.open) pane.current?.showModal?.()
      void client?.tick()
    }
    window.addEventListener('yiyu:device-link-desk', open)
    return () => window.removeEventListener('yiyu:device-link-desk', open)
  }, [client, executor.platform])

  useEffect(() => {
    const back = (event: Event) => { if (pane.current?.open) { event.preventDefault(); pane.current.close() } }
    window.addEventListener('yiyu-back', back)
    return () => window.removeEventListener('yiyu-back', back)
  }, [])

  const perform = async (operation: () => Promise<unknown>) => {
    setNotice('')
    try { await operation() } catch (err) { setNotice(err instanceof Error ? err.message : String(err)) }
  }

  const sendSnippet = () => {
    if (!client || !draft.trim()) return
    const target = selected ?? (peers.length === 1 ? peers[0] : undefined)
    if (!target) { setNotice('请先选择目标设备。'); return }
    const text = draft.trim()
    setSending(true)
    void perform(async () => {
      await client.sendSnippet(target.id, text)
      setDraft('')
    }).finally(() => setSending(false))
  }

  const attach = (files: File[], folder = false) => {
    if (!client || !files.length) return
    const target = selected ?? (peers.length === 1 ? peers[0] : undefined)
    if (!target) { setNotice('请先选择目标设备。'); return }
    if (!folder && (files.length > 12 || files.some(file => file.size > FILE_LIMIT))) {
      setNotice('每次最多选 12 个文件，单个文件最多 64 MiB。')
      return
    }
    setSending(true)
    void perform(async () => {
      const outgoing = folder ? [await linkFolderArchive(files)] : files
      for (const file of outgoing) {
        const id = await client.offer(target.id, file)
        await client.files.transfer(id)
      }
    }).finally(() => setSending(false))
  }

  return (
    <>
      <button
        type="button"
        className="icon-button device-link-trigger"
        aria-label={badge ? `跨端联动，${badge} 条消息或待收` : '跨端联动'}
        title="跨端联动"
        onClick={show}
      >
        <MonitorSmartphone size={19} />
        {!!badge && <span>{badge > 99 ? '99+' : badge}</span>}
      </button>

      <dialog ref={pane} className="device-link-desk" aria-labelledby="device-link-title">
        <header className="device-link-head">
          <span className="device-link-seal"><ArrowRightLeft size={20} /></span>
          <div>
            <h2 id="device-link-title">跨端联动</h2>
            <p>同步手机微信 / QQ 通知，与设备间自动落盘快传</p>
          </div>
          <div className="device-link-head-actions">
            {connected && (
              <button
                type="button"
                className="icon-button"
                aria-label="跨端设置"
                aria-pressed={settingsOpen}
                title="跨端设置"
                onClick={() => setSettingsOpen(open => !open)}
              >
                <Settings2 size={18} />
              </button>
            )}
            <button className="icon-button" type="button" aria-label="关闭跨端联动" onClick={() => pane.current?.close()}>
              <X size={19} />
            </button>
          </div>
        </header>

        {!connected ? (
          <div className="device-link-empty">
            <p>先连接你的私人云中枢，即可同步消息、跨端快传和让小鱼联动其他设备。</p>
            <button type="button" onClick={() => { pane.current?.close(); onConnect() }}>前往连接设置</button>
          </div>
        ) : (
          <>
            <div className="device-link-network">
              <CircleDot size={13} data-online={String(view.online)} />
              <span>
                {error || view.error || (view.ready
                  ? `${peers.length} 台已配对 · ${onlinePeers.length} 台在线`
                  : '正在连接云中枢…')}
              </span>
              <div className="device-link-peers-chips">
                {peers.map(device => (
                  <span key={device.id} className="device-link-peer-pill" data-online={String(view.online && recentlyActive(device))}>
                    {device.name}
                  </span>
                ))}
              </div>
              <button type="button" disabled={!client} onClick={() => void client?.tick()}>刷新</button>
            </div>

            {settingsOpen && settingsExtra && (
              <section className="device-link-settings" aria-label="跨端联动设置">
                {settingsExtra}
              </section>
            )}

            <div className="device-link-tabs" role="tablist" aria-label="联动视图">
              <button type="button" role="tab" aria-selected={tab === 'messages'} onClick={() => setTab('messages')}>
                消息 {notifications.length ? `(${notifications.length})` : ''}
              </button>
              <button type="button" role="tab" aria-selected={tab === 'transfer'} onClick={() => setTab('transfer')}>
                快传 {pendingFiles ? `(${pendingFiles})` : ''}
              </button>
            </div>

            {notice && <p className="device-link-notice" role="status">{notice}</p>}

            {tab === 'messages' ? (
              <section className="device-link-feed" aria-label="第三方通知消息流">
                <header>
                  <div className="device-link-filters">
                    {([['all', '全部'], ['wechat', '微信'], ['qq', 'QQ'], ['other', '其它']] as const).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={appFilter === value}
                        onClick={() => setAppFilter(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {!!notifications.length && (
                    <button type="button" onClick={() => void client?.clearNotifications()}>
                      <Trash2 size={13} /> 清空
                    </button>
                  )}
                </header>
                {!filteredNotifications.length && (
                  <p className="device-link-empty">
                    手机开启「通知同步」并勾选微信/QQ 后，收到的新消息会实时加密同步到这里。
                  </p>
                )}
                {client && filteredNotifications.map(row => (
                  <DeviceLinkEntry
                    key={row.route.id}
                    row={row}
                    client={client}
                    executor={executor}
                    perform={perform}
                    peerName={view.peers.find(d => d.id === row.route.from)?.name ?? '手机'}
                    labelTime={minutes(row.at)}
                  />
                ))}
              </section>
            ) : (
              <>
                {!peers.length ? (
                  <p className="device-link-empty">请在另一台已配对设备上更新并打开一隅。</p>
                ) : (
                  <section
                    className="device-link-composer"
                    data-dragging={String(dragging)}
                    aria-label="跨端快传"
                    onDragOver={event => { event.preventDefault(); setDragging(true) }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={event => {
                      event.preventDefault()
                      setDragging(false)
                      const files = Array.from(event.dataTransfer.files ?? [])
                      if (files.length) attach(files)
                    }}
                  >
                    {peers.length > 1 && (
                      <label className="device-link-target-row">
                        <span>发往设备</span>
                        <select value={selected?.id ?? peer} onChange={event => setPeer(event.target.value)}>
                          <option value="">选择目标设备</option>
                          {peers.map(device => (
                            <option value={device.id} key={device.id}>
                              {device.name} · {view.online && recentlyActive(device) ? '在线' : '待确认'}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    <form onSubmit={event => { event.preventDefault(); sendSnippet() }}>
                      <textarea
                        aria-label="快传文字或链接"
                        maxLength={8000}
                        rows={2}
                        value={draft}
                        onChange={event => setDraft(event.target.value)}
                        onKeyDown={event => {
                          if (event.key === 'Enter' && !event.shiftKey) {
                            event.preventDefault()
                            sendSnippet()
                          }
                        }}
                        placeholder={peers.length === 1 ? `拖放文件到这里，或贴一段文字/链接直接发给「${peers[0].name}」（回车发送）` : '拖放文件到这里，或输入文字/链接快传'}
                      />
                      <div className="device-link-compose-actions">
                        <div className="device-link-modes">
                          <input type="file" ref={pick} multiple hidden onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; attach(files) }} />
                          {executor.platform === 'windows' && (
                            <>
                              <input type="file" hidden ref={folderPick} {...{ webkitdirectory: '' }} onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; attach(files, true) }} />
                              <button type="button" disabled={!selected || sending} onClick={() => folderPick.current?.click()}>
                                <FolderUp size={15} /> 传文件夹
                              </button>
                            </>
                          )}
                          <button type="button" disabled={!selected || sending} onClick={() => pick.current?.click()}>
                            <ArrowUpToLine size={15} /> 选文件
                          </button>
                        </div>
                        <button type="submit" disabled={sending || !draft.trim() || !selected}>
                          <Send size={15} /> 发送
                        </button>
                      </div>
                    </form>
                  </section>
                )}

                <section className="device-link-feed" aria-label="快传与联动记录">
                  {!transfers.length && <p className="device-link-empty">收到的文件会自动校验并落盘到本机接收目录，可一键打开。</p>}
                  {client && transfers.map(row => (
                    <DeviceLinkEntry
                      key={row.route.id}
                      row={row}
                      client={client}
                      executor={executor}
                      perform={perform}
                      peerName={view.peers.find(d => d.id === (row.route.to === view.me ? row.route.from : row.route.to))?.name ?? '已配对设备'}
                      labelTime={minutes(row.at)}
                    />
                  ))}
                </section>
              </>
            )}
          </>
        )}
      </dialog>
    </>
  )
}
