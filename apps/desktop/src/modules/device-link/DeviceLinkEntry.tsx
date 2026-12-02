import { useRef, useState } from 'react'
import { Check, Download, FileText, MessageSquare, Play, Send, Square, Zap } from 'lucide-react'
import { finalTaskPhase, linkUrl, type DeviceLinkClient, type DeviceLinkRow } from '@yiyu/sync'
import { actionLabel, phaseLabel } from './labels'
import type { DeviceExecutor } from './runtime'

const transfers = {
  offered: '等待传输', uploading: '正在发送', uploaded: '待对方接收', downloading: '正在接收',
  paused: '可续传', verified: '已完整接收', cancelled: '已取消', rejected: '校验失败',
}

export function DeviceLinkEntry({ row, client, executor, perform, peerName, labelTime, onReply, onHandoff }: {
  row: DeviceLinkRow; client: DeviceLinkClient; executor: DeviceExecutor; perform(operation: () => Promise<unknown>): Promise<void>
  peerName: string; labelTime: string; onReply(row: DeviceLinkRow): void; onHandoff(): void
}) {
  const { route, payload } = row
  const incoming = route.to === client.getSnapshot().me
  const expired = Date.now() >= route.expires
  const picker = useRef<HTMLInputElement>(null)
  const [answer, setAnswer] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const doOnce = (operation: () => Promise<unknown>) => {
    if (submitting) return
    setSubmitting(true)
    void perform(operation).finally(() => setSubmitting(false))
  }
  const status = payload.type === 'file' && row.transfer ? transfers[row.transfer] :
    payload.type === 'message' && row.read ? '已读' :
    expired && !finalTaskPhase(row.phase) ? '已过期' : phaseLabel[row.phase]
  const save = async (name: string) => {
    const blob = await client.files.file(route.id)
    if (!blob) throw Error('本机未找到这份已接收文件。')
    if (executor.save) return executor.save(name, blob)
    const address = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = address
    link.download = name
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(address), 30_000)
  }
  const attachReply = (file?: File) => {
    if (!file) return
    doOnce(async () => {
      const id = await client.offer(route.from, file, route.id)
      await client.files.transfer(id)
      const transfer = await client.row(id)
      if (transfer?.transfer !== 'uploaded' && transfer?.transfer !== 'verified') throw Error('文件尚未上传完整，可以从联动记录续传后回报。')
      await client.report(route.id, 'completed', '文件已上传，可接收并校验。', id)
    })
  }
  const messageLink = payload.type === 'message' ? linkUrl(payload.text.trim()) : undefined
  const transferring = row.transfer === 'uploading' || row.transfer === 'downloading'
  const readyToRun = incoming && ['received', 'waiting'].includes(row.phase) && !expired
  return <article className="device-link-entry" data-kind={payload.type}>
    <span className="device-link-entry-icon" aria-hidden="true">{payload.type === 'task' ? <Zap size={16}/> : payload.type === 'file' ? <FileText size={16}/> : <MessageSquare size={16}/>}</span>
    <div className="device-link-entry-main">
      <header><strong>{incoming ? '来自 ' : '发往 '}{peerName}</strong><time dateTime={new Date(row.at).toISOString()}>{labelTime}</time><span>{status}</span></header>
      {payload.type === 'task' && <small>{actionLabel[payload.action]}</small>}
      <p>{payload.type === 'file' ? payload.name : payload.type === 'task' ? payload.goal : payload.text}</p>
      {payload.type === 'file' && <small>{payload.size >= 1024 * 1024 ? `${(payload.size / 1024 ** 2).toFixed(1)} MiB` : `${Math.ceil(payload.size / 1024)} KiB`}</small>}
      {row.answer && <p className="device-link-result">{row.answer}</p>}
      {payload.type === 'message' && incoming && <div className="device-link-entry-actions">
        {!row.read && <button type="button" disabled={submitting} onClick={() => doOnce(() => client.markRead(route.id))}><Check size={14}/>标为已读</button>}
        {messageLink && executor.actions.includes('open_url') && <button type="button" disabled={submitting} onClick={() => doOnce(async () => {
          const result = await executor.run('open_url', messageLink)
          if (result.phase === 'failed') throw Error(result.answer)
        })}>打开链接</button>}
        <button type="button" onClick={() => { onReply(row); if (!row.read) doOnce(() => client.markRead(route.id)) }}>回复</button>
      </div>}
      {payload.type === 'task' && <div className="device-link-entry-actions">
        {readyToRun && payload.action === 'request_file' && <>
          <input type="file" hidden ref={picker} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; attachReply(file) }}/>
          <button type="button" disabled={submitting} onClick={() => picker.current?.click()}><Send size={14}/>选择文件并发送</button>
        </>}
        {readyToRun && payload.action !== 'request_file' && executor.actions.includes(payload.action) && !(payload.action === 'assist' && row.answer) &&
          <button type="button" disabled={submitting} onClick={() => doOnce(() => client.execute(route.id, task => {
            if (task.action === 'assist') onHandoff()
            return executor.run(task.action, task.goal)
          }))}><Play size={14}/>在此设备执行</button>}
        {readyToRun && <button type="button" disabled={submitting} onClick={() => doOnce(() => client.report(route.id, 'cancelled', '目标设备拒绝了任务。'))}>拒绝</button>}
        {!incoming && !finalTaskPhase(row.phase) && !expired && <button type="button" disabled={submitting} onClick={() => doOnce(() => client.cancel(route.id))}><Square size={14}/>申请取消</button>}
        {readyToRun && payload.action === 'assist' && row.answer && <form className="device-link-return" onSubmit={event => {
          event.preventDefault()
          doOnce(() => client.report(route.id, 'completed', answer.trim()))
        }}><label><span>核对后填写要发回的结果</span><textarea aria-label="代办结果" rows={2} maxLength={4000} value={answer} onChange={event => setAnswer(event.target.value)}/></label><button disabled={!answer.trim() || submitting} type="submit">发送结果</button></form>}
        {incoming && row.phase === 'running' && <small>如果一隅在处理中关闭，请在系统里核对结果。</small>}
      </div>}
      {payload.type === 'file' && <>
        {(transferring || row.transfer === 'paused') && <progress aria-label="文件传输进度" max={100} value={row.progress ?? 0}/>}
        <div className="device-link-entry-actions">
          {transferring && <button type="button" onClick={() => client.files.pause(route.id)}>暂停</button>}
          {!transferring && !expired && (row.transfer === 'offered' || row.transfer === 'paused') &&
            <button type="button" disabled={submitting} onClick={() => doOnce(() => client.files.transfer(route.id))}>{row.transfer === 'paused' ? '继续传输' : incoming ? '接收文件' : '发送文件'}</button>}
          {!expired && !['verified', 'cancelled', 'rejected'].includes(row.transfer ?? '') &&
            <button type="button" onClick={() => void perform(() => client.files.cancel(route.id))}>取消传输</button>}
          {incoming && row.transfer === 'verified' && <button type="button" disabled={submitting} onClick={() => doOnce(() => save(payload.name))}><Download size={14}/>保存文件</button>}
        </div>
      </>}
    </div>
  </article>
}
