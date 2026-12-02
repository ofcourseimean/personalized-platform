import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowRightLeft, ArrowUpToLine, CircleDot, MonitorSmartphone, Send, X } from 'lucide-react'
import { FILE_LIMIT, linkFolderArchive, linkUrl, type DeviceLinkClient, type DeviceLinkRow, type LinkAction } from '@yiyu/sync'
import { useLinkView, type DeviceExecutor } from './runtime'
import { DeviceLinkEntry } from './DeviceLinkEntry'
import './deviceLink.css'

import { actionLabel } from './labels'

type Mode = 'message' | 'task' | 'file'
const minutes = (date: number) => new Date(date).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

export function DeviceLinkDesk({ client, executor, connected, onConnect, error }: {
  client?: DeviceLinkClient; executor: DeviceExecutor; connected: boolean; onConnect(): void; error?: string
}) {
  const pane = useRef<HTMLDialogElement>(null)
  const view = useLinkView(client)
  const [mode, setMode] = useState<Mode>('message')
  const [peer, setPeer] = useState('')
  const [action, setAction] = useState<LinkAction>('open_app')
  const [draft, setDraft] = useState('')
  const [reply, setReply] = useState<DeviceLinkRow>()
  const [notice, setNotice] = useState('')
  const [sending, setSending] = useState(false)
  const [inbox, setInbox] = useState(false)
  const pick = useRef<HTMLInputElement>(null)
  const folderPick = useRef<HTMLInputElement>(null)
  const peers = view.peers.filter(device => device.identity)
  const selected = peers.find(device => device.id === peer) ?? (!peer && peers.length === 1 ? peers[0] : undefined)
  const supported: readonly LinkAction[] = selected?.identity?.actions.filter(item => item !== 'open_file') ?? []
  const effectiveAction = supported.includes(action) ? action : supported[0]
  const unread = view.rows.filter(row => row.route.to === view.me && (row.payload.type === 'message' ? !row.read : row.payload.type === 'task' ? row.phase === 'received' : row.transfer === 'offered')).length
  const show = () => { if (!pane.current?.open) pane.current?.showModal?.() }
  useEffect(() => {
    const open = () => { if (!pane.current?.open) pane.current?.showModal?.() }
    window.addEventListener('yiyu:device-link-desk', open)
    return () => window.removeEventListener('yiyu:device-link-desk', open)
  }, [])
  useEffect(() => {
    const back = (event: Event) => { if (pane.current?.open) { event.preventDefault(); pane.current.close() } }
    window.addEventListener('yiyu-back', back)
    return () => window.removeEventListener('yiyu-back', back)
  }, [])
  const perform = async (operation: () => Promise<unknown>) => {
    setNotice('')
    try { await operation() } catch (error) { setNotice(error instanceof Error ? error.message : String(error)) }
  }
  const submit = () => {
    if (!client || !draft.trim()) return
    const recipients = peer === '*' && mode === 'message' ? peers : selected ? [selected] : []
    if (!recipients.length) { setNotice('请先选择目标设备。'); return }
    const text = draft.trim()
    if (mode === 'task' && (!effectiveAction || effectiveAction === 'open_url' && !linkUrl(text))) {
      setNotice('请填写有效的目标，网页需要完整的 HTTPS 链接。')
      return
    }
    setSending(true)
    void perform(async () => {
      for (const recipient of recipients) {
        if (mode === 'message') await client.send(recipient.id, { type: 'message', text, replyTo: reply?.route.id })
        else if (effectiveAction) await client.send(recipient.id, { type: 'task', action: effectiveAction, goal: text })
      }
      setDraft(''); setReply(undefined); setInbox(false)
    }).finally(() => setSending(false))
  }
  const attach = (files: File[], folder = false) => {
    if (!client || !selected || !files.length) return
    if (!folder && (files.length > 12 || files.some(file => file.size > FILE_LIMIT))) { setNotice('每次最多选 12 个文件，单个文件最多 64 MiB。'); return }
    setSending(true)
    void perform(async () => {
      const outgoing = folder ? [await linkFolderArchive(files)] : files
      for (const file of outgoing) {
        const id = await client.offer(selected.id, file)
        await client.files.transfer(id)
      }
      setInbox(false)
    }).finally(() => setSending(false))
  }
  const rows = view.rows.filter(row => !inbox || row.route.to === view.me)
  return <>
    <button type="button" className="icon-button device-link-trigger" aria-label={unread ? `设备联动，${unread} 项待查看` : '设备联动'} title="设备联动" onClick={show}>
      <MonitorSmartphone size={19} />
      {!!unread && <span>{unread > 99 ? '99+' : unread}</span>}
    </button>
    <dialog ref={pane} className="device-link-desk" aria-labelledby="device-link-title">
      <header className="device-link-head"><span className="device-link-seal"><ArrowRightLeft size={20}/></span><div><h2 id="device-link-title">设备联动</h2><p>在你的设备之间传消息、接任务和收文件</p></div><button className="icon-button" type="button" aria-label="关闭设备联动" onClick={() => pane.current?.close()}><X size={19}/></button></header>
      {!connected ? <div className="device-link-empty"><p>先连接自己的云中枢，再邀请另一台设备。</p><button type="button" onClick={() => { pane.current?.close(); onConnect() }}>前往连接设置</button></div> : <>
        <div className="device-link-network"><CircleDot size={13}/> {error || view.error || (view.ready ? `${peers.length} 台设备可联动` : '正在连接云中枢…')}<button type="button" disabled={!client} onClick={() => void client?.tick()}>刷新</button></div>
        {view.ready && !peers.length && <p className="device-link-empty">请在另一台已配对设备上更新并打开一隅。</p>}
        {!!peers.length && <section className="device-link-composer" aria-label="发往设备">
          <div className="device-link-modes" aria-label="内容类型">{(['message', 'task', 'file'] as const).map((value, index) => <button type="button" aria-pressed={mode === value} key={value} onClick={() => { setMode(value); setReply(undefined); if (peer === '*' && value !== 'message') setPeer('') }}>{['消息', '任务', '文件'][index]}</button>)}</div>
          <div className="device-link-fields">
            <label><span>目标设备</span><select value={selected?.id ?? peer} onChange={event => { setPeer(event.target.value); setReply(undefined) }}>
              <option value="">选择设备</option>
              {mode === 'message' && peers.length > 1 && <option value="*">所有已配对设备</option>}
              {peers.map(device => <option value={device.id} key={device.id}>{device.name} · {Date.now() - device.seen < 45_000 ? '在线' : '待上线'}</option>)}
            </select></label>
            {mode === 'task' && <label><span>操作</span><select value={effectiveAction ?? ''} onChange={event => setAction(event.target.value as LinkAction)}>
              {!supported.length && <option value="">此设备暂无可用操作</option>}{supported.map(value => <option key={value} value={value}>{actionLabel[value]}</option>)}
            </select></label>}
          </div>
          {mode === 'file' ? <div className="device-link-compose-actions">
            <span>单个文件最多 64 MiB</span>
            <input type="file" ref={pick} multiple hidden onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; attach(files) }}/>
            <div className="device-link-modes">
              {executor.platform === 'windows' && <>
                <input type="file" hidden ref={folderPick} {...{ webkitdirectory: '' }} onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; attach(files, true) }}/>
                <button type="button" disabled={!selected || sending} onClick={() => folderPick.current?.click()}>选择文件夹</button>
              </>}
              <button type="button" disabled={!selected || sending} onClick={() => pick.current?.click()}><ArrowUpToLine size={15}/> 选择文件</button>
            </div>
          </div> : <>
            {reply && <small className="device-link-reply">回复 {peers.find(item => item.id === reply.route.from)?.name || '对方'}的消息<button type="button" onClick={() => setReply(undefined)}>取消回复</button></small>}
            <form onSubmit={event => { event.preventDefault(); submit() }}>
              <textarea aria-label={mode === 'message' ? '设备消息' : '任务内容'} maxLength={mode === 'message' ? 4000 : 2000} rows={2} value={draft} onChange={event => setDraft(event.target.value)}
                placeholder={mode === 'message' ? '发一条消息或链接' : effectiveAction === 'open_app' ? '填写目标设备上显示的应用名' : effectiveAction === 'open_url' ? 'https://…' : '描述你希望对方设备完成的事'}/>
              <div className="device-link-compose-actions"><span>{mode === 'task' ? '由目标设备确认' : '端到端加密'}</span><button type="submit" disabled={sending || !draft.trim() || !selected && peer !== '*'}><Send size={15}/> 发送</button></div>
            </form>
          </>}
        </section>}
        {notice && <p className="device-link-notice" role="status">{notice}</p>}
        <section className="device-link-feed" aria-label="联动记录">
          <header><h3>联动记录</h3><button type="button" aria-pressed={inbox} onClick={() => setInbox(!inbox)}><ArrowDownToLine size={14}/>仅收件</button></header>
          {!rows.length && <p className="device-link-empty">这里会显示对方的消息、任务回执和文件。</p>}
          {client && rows.map(row => <DeviceLinkEntry key={row.route.id} row={row} client={client} executor={executor} perform={perform} peerName={view.peers.find(device => device.id === (row.route.to === view.me ? row.route.from : row.route.to))?.name ?? '已配对设备'} labelTime={minutes(row.at)} onHandoff={() => pane.current?.close()}
            onReply={item => { setMode('message'); setPeer(item.route.from); setReply(item); pane.current?.scrollTo({ top: 0, behavior: 'smooth' }) }}/>)}
        </section>
      </>}
    </dialog>
  </>
}
