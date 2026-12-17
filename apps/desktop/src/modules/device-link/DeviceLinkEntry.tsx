import { awaitingFile } from './requestedFile'
import { downloadPermissionHint } from './fileRequestHint'
import { RequestedFileActions } from './RequestedFileActions'
import { useState } from 'react'
import { Check, Copy, Download, ExternalLink, FileText, FolderOpen, MessageSquare, Send, Zap } from 'lucide-react'
import { deviceId, finalTaskPhase, linkUrl, type DeviceLinkClient, type DeviceLinkRow } from '@yiyu/sync'
import { actionLabel, phaseLabel } from './labels'
import type { DeviceExecutor } from './runtime'

const transfers = {
  offered: '等待接收',
  uploading: '正在发送',
  uploaded: '已传至中枢',
  downloading: '正在接收',
  paused: '已暂停',
  verified: '已校验',
  cancelled: '已取消',
  rejected: '校验失败',
}

export function DeviceLinkEntry({ row, client, executor, perform, peerName, labelTime }: {
  row: DeviceLinkRow
  client: DeviceLinkClient
  executor: DeviceExecutor
  perform(operation: () => Promise<unknown>): Promise<void>
  peerName: string
  labelTime: string
}) {
  const { route, payload } = row
  const incoming = route.to === client.getSnapshot().me
  const expired = Date.now() >= route.expires
  const [replyText, setReplyText] = useState('')
  const [copied, setCopied] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const doOnce = (operation: () => Promise<unknown>) => {
    if (submitting) return
    setSubmitting(true)
    void perform(operation).finally(() => setSubmitting(false))
  }

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Fallback ignored in restricted contexts
    }
  }

  const saveManual = async (name: string) => {
    const blob = await client.files.file(route.id)
    if (!blob) throw Error('本机缓存中未找到这份文件，请尝试重新接收。')
    if (executor.save) {
      const path = await executor.save(name, blob, row)
      if (path) await client.update(route.id, current => ({ ...current, savedPath: path }))
      return
    }
    const address = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = address
    link.download = name
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(address), 30_000)
  }

  if (payload.type === 'notification') {
    const stamp = new Date(payload.at).toLocaleString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    return (
      <article className="device-link-entry" data-kind="notification">
        <span className="device-link-entry-icon" aria-hidden="true"><MessageSquare size={16} /></span>
        <div className="device-link-entry-main">
          <header>
            <strong>{payload.app} · {payload.title || '新消息'}</strong>
            <time dateTime={new Date(payload.at).toISOString()}>{stamp} · {peerName}</time>
          </header>
          {payload.text && <p>{payload.text}</p>}
          {row.replyStatus && (
            <p className="device-link-result" data-ok={String(row.replyStatus.ok)}>
              {row.replyStatus.note}
            </p>
          )}
          {incoming && payload.canReply && (
            <form
              className="device-link-quick-reply"
              onSubmit={event => {
                event.preventDefault()
                if (!replyText.trim() || submitting) return
                const text = replyText.trim()
                doOnce(async () => {
                  await client.sendNotifyReply(route.id, text)
                  setReplyText('')
                })
              }}
            >
              <input
                type="text"
                aria-label="快捷回复"
                placeholder={`回复 ${payload.title || payload.app}…`}
                maxLength={1000}
                value={replyText}
                onChange={event => setReplyText(event.target.value)}
              />
              <button type="submit" disabled={!replyText.trim() || submitting}><Send size={13} /> 回复</button>
            </form>
          )}
        </div>
      </article>
    )
  }

  if (payload.type === 'snippet' || payload.type === 'message') {
    const url = linkUrl(payload.text.trim())
    return (
      <article className="device-link-entry" data-kind="snippet">
        <span className="device-link-entry-icon" aria-hidden="true"><MessageSquare size={16} /></span>
        <div className="device-link-entry-main">
          <header>
            <strong>{incoming ? '来自 ' : '发往 '}{peerName}</strong>
            <time dateTime={new Date(row.at).toISOString()}>{labelTime}</time>
            <span>{incoming ? '已接收' : '已发送'}</span>
          </header>
          <p>{payload.text}</p>
          <div className="device-link-entry-actions">
            <button type="button" onClick={() => void copyText(payload.text)}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? '已复制' : '复制'}
            </button>
            {url && executor.actions.includes('open_url') && (
              <button type="button" disabled={submitting} onClick={() => doOnce(() => executor.run('open_url', url))}>
                <ExternalLink size={14} /> 打开链接
              </button>
            )}
          </div>
        </div>
      </article>
    )
  }

  if (payload.type === 'task') {
    const choosingFile = awaitingFile(row, client.getSnapshot().me)
    const status = row.continuedBy ? '已选择' : expired && !finalTaskPhase(row.phase) ? '已过期'
      : row.cancelRequested ? '等待取消回执' : phaseLabel[row.phase]
    const actionable = !incoming && !finalTaskPhase(row.phase) && !expired && !row.cancelRequested && !row.continuedBy
    const choices = actionable && payload.action === 'find_file' && !payload.continuation
      ? row.choices?.filter(choice => deviceId(choice.id)) ?? [] : []
    return (
      <article className="device-link-entry" data-kind="task">
        <span className="device-link-entry-icon" aria-hidden="true"><Zap size={16} /></span>
        <div className="device-link-entry-main">
          <header>
            <strong>{incoming ? '来自 ' : '发往 '}{peerName} · {actionLabel[payload.action]}</strong>
            <time dateTime={new Date(row.at).toISOString()}>{labelTime}</time>
            <span>{status}</span>
          </header>
          <p>{payload.continuation ? '发送所选文件' : payload.goal}</p>
          {row.answer && !row.continuedBy && !(choosingFile && row.answer === downloadPermissionHint) &&
            <p className="device-link-result">{row.answer}</p>}
          {choosingFile && <RequestedFileActions client={client} row={row} android={executor.platform==='android'} peerName={peerName} disabled={submitting} run={doOnce} />}
          {choices.length ? (
            <div className="device-link-entry-actions">
              {choices.map(choice => (
                <button type="button" key={choice.id} disabled={submitting}
                  onClick={() => doOnce(() => client.chooseTaskFile(route.id, choice.id))}>
                  {choice.label}{choice.detail ? `（${choice.detail}）` : ''}
                </button>
              ))}
            </div>
          ) : null}
          {actionable && (
            <div className="device-link-entry-actions">
              <button type="button" disabled={submitting} onClick={() => doOnce(() => client.cancel(route.id))}>取消任务</button>
            </div>
          )}
        </div>
      </article>
    )
  }

  const transferring = row.transfer === 'uploading' || row.transfer === 'downloading'
  const status = row.transfer === 'verified' && row.savedPath ? '已保存' : row.transfer ? transfers[row.transfer] : '等待接收'
  const sizeLabel = payload.size >= 1024 * 1024 ? `${(payload.size / 1024 ** 2).toFixed(1)} MiB` : `${Math.max(1, Math.ceil(payload.size / 1024))} KiB`

  return (
    <article className="device-link-entry" data-kind="file">
      <span className="device-link-entry-icon" aria-hidden="true"><FileText size={16} /></span>
      <div className="device-link-entry-main">
        <header>
          <strong>{incoming ? '来自 ' : '发往 '}{peerName}</strong>
          <time dateTime={new Date(row.at).toISOString()}>{labelTime}</time>
          <span>{status}</span>
        </header>
        <p>{payload.name} <small>({sizeLabel})</small></p>
        {row.savedPath && <small className="device-link-saved-path">已保存至：{row.savedPath.startsWith('content://') ? `Download/一隅/${payload.name}` : row.savedPath}</small>}
        {row.answer && <p className="device-link-result">{row.answer}</p>}
        {(transferring || row.transfer === 'paused') && (
          <progress aria-label="文件传输进度" max={100} value={row.progress ?? 0} />
        )}
        <div className="device-link-entry-actions">
          {transferring && <button type="button" onClick={() => client.files.pause(route.id)}>暂停</button>}
          {!transferring && !expired && (row.transfer === 'offered' || row.transfer === 'paused') && (
            <button type="button" disabled={submitting} onClick={() => doOnce(() => client.files.transfer(route.id))}>
              <Download size={14} /> {row.transfer === 'paused' ? '继续' : incoming ? '立即接收' : '立即发送'}
            </button>
          )}
          {!expired && !['verified', 'cancelled', 'rejected'].includes(row.transfer ?? '') && (
            <button type="button" onClick={() => void perform(() => client.files.cancel(route.id))}>取消</button>
          )}
          {incoming && row.transfer === 'verified' && row.savedPath && executor.openSaved && (
            <>
              <button type="button" disabled={submitting} onClick={() => doOnce(() => executor.openSaved!(row.savedPath!, false))}>
                <ExternalLink size={14} /> 打开文件
              </button>
              {executor.platform === 'windows' && (
                <button type="button" disabled={submitting} onClick={() => doOnce(() => executor.openSaved!(row.savedPath!, true))}>
                  <FolderOpen size={14} /> 打开所在文件夹
                </button>
              )}
            </>
          )}
          {incoming && row.transfer === 'verified' && !row.savedPath && (
            <button type="button" disabled={submitting} onClick={() => doOnce(() => saveManual(payload.name))}>
              <Download size={14} /> 保存文件
            </button>
          )}
        </div>
      </div>
    </article>
  )
}
