import { useEffect, useRef, useState } from 'react'
import type { DeviceLinkClient, DeviceLinkRow } from '@yiyu/sync'
import { invalidSelection, respondWithFile } from './requestedFile'
import { downloadRequest, downloadTarget, readDownload, type Candidate, type DownloadBridge } from './downloadCandidate'

type Props = {
  client: DeviceLinkClient
  row: DeviceLinkRow
  android: boolean
  peerName: string
  disabled: boolean
  run: (operation: () => Promise<unknown>) => void
}

export function RequestedFileActions(props: Props) {
  const request = downloadRequest(props.client, props.row)
  return request ? <FileChoice {...props} key={request} request={request} /> : <small>请先核对设备配对状态。</small>
}

function FileChoice({ client, row, request, android, peerName, disabled, run }: Props & { request: string }) {
  const bridge = android ? (window as Window & { YiyuMobile?: DownloadBridge }).YiyuMobile : undefined
  const target = android && row.payload.type === 'task' ? downloadTarget(row.payload.goal) : undefined
  const [manual, setManual] = useState(false)
  const [file, setFile] = useState<File>()
  const [suggestion, setSuggestion] = useState<{ candidate: Candidate; controller: AbortController }>()
  const [hint, setHint] = useState('')
  const [permission, setPermission] = useState(false)
  const [expired, setExpired] = useState(false)
  const single = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  const expires = row.route.expires

  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, expires - Date.now()))
    return () => window.clearTimeout(timer)
  }, [expires])

  useEffect(() => {
    if (expired || manual || target === undefined || !bridge?.linkFindDownload) return
    let cancel = () => {}
    const pause = () => {
      cancel()
      setSuggestion(undefined)
      setPermission(false)
      setHint('')
    }
    const lookup = () => {
      pause()
      if (document.hidden || Date.now() >= expires) return
      const access = bridge.linkDownloadAccess()
      if (access === 'denied') {
        setPermission(true)
        setHint('私用版可选开启「所有文件访问权限」。小鱼只查下载目录第一层，发送前由你确认。')
        return
      }
      if (access !== 'granted') return
      const ticket = crypto.randomUUID()
      const controller = new AbortController()
      const unavailable = target ? '下载目录中没有找到这个完整文件，请手动选择。' : '无法确定唯一的最新文件，请手动选择。'
      const receive = (event: Event) => {
        const detail = (event as CustomEvent<Omit<Candidate, 'request'> & { oversize?: boolean }>).detail
        if (detail?.ticket !== ticket) return
        window.clearTimeout(timer)
        window.removeEventListener('yiyu-download', receive)
        if (!detail.name || (target && target !== detail.name) || invalidSelection(detail)) {
          setHint(detail.oversize ? '目标文件超过 64 MiB，请手动选择其他文件。' : unavailable)
          return
        }
        setSuggestion({ candidate: { ...detail, request }, controller })
        setHint(target ? '已在下载目录找到同名文件' : '下载目录中修改时间最新的文件')
      }
      const timer = window.setTimeout(() => { cancel(); setHint(unavailable) }, 12_000)
      cancel = () => {
        controller.abort()
        window.clearTimeout(timer)
        window.removeEventListener('yiyu-download', receive)
        bridge.linkDropDownload(ticket)
      }
      window.addEventListener('yiyu-download', receive)
      setHint('正在下载目录查找…')
      bridge.linkFindDownload(ticket, request, target)
    }
    lookup()
    window.addEventListener('yiyu-link-resume', lookup)
    window.addEventListener('yiyu-link-pause', pause)
    window.addEventListener('focus', lookup)
    document.addEventListener('visibilitychange', lookup)
    return () => {
      cancel()
      window.removeEventListener('yiyu-link-resume', lookup)
      window.removeEventListener('yiyu-link-pause', pause)
      window.removeEventListener('focus', lookup)
      document.removeEventListener('visibilitychange', lookup)
    }
  }, [bridge, client, expires, expired, manual, request, target])

  function choose(input: HTMLInputElement | null) {
    setManual(true)
    setSuggestion(undefined)
    setFile(undefined)
    input?.click()
  }
  function select(input: HTMLInputElement) {
    setFile(input.files?.[0])
    input.value = ''
  }
  async function confirm() {
    if (file) return respondWithFile(client, row, file)
    if (!suggestion || !bridge) return
    const { candidate, controller } = suggestion
    const selected = await readDownload(bridge, client, row, candidate, controller.signal).catch(error => {
      setSuggestion(undefined)
      setHint('文件或授权有变化，请手动选择。')
      throw error
    })
    controller.signal.throwIfAborted()
    await respondWithFile(client, row, selected)
  }

  if (expired) return <small>文件请求已过期。</small>
  const selected = file ?? suggestion?.candidate
  const issue = selected && invalidSelection(selected)
  return <>
    {!manual && hint && <small role="status">{hint}</small>}
    {selected && <p><bdi>{selected.name}</bdi> · {Math.ceil(selected.size / 1024)} KiB
      {suggestion && <> · {new Date(suggestion.candidate.modified).toLocaleString()}</>}</p>}
    {issue && <p role="alert">{issue}</p>}
    <div className="device-link-entry-actions">
      {selected && !issue && <button type="button" disabled={disabled} onClick={event => {
        if (event.isTrusted) run(confirm)
      }}>确认发给「<bdi>{peerName}</bdi>」</button>}
      {!manual && permission && <button type="button" disabled={disabled} onClick={() => bridge?.openLinkDownloadSettings()}>授权查找下载目录</button>}
      <input type="file" hidden ref={single} accept={android ? 'application/x-yiyu-single-document' : undefined} onChange={e => select(e.currentTarget)} />
      <button type="button" disabled={disabled} onClick={() => choose(single.current)}>{selected ? '换个文件' : '选择文件'}</button>
      {android && <>
        <input type="file" hidden ref={folder} accept="application/x-yiyu-latest-document" onChange={e => select(e.currentTarget)} />
        <button type="button" disabled={disabled} onClick={() => choose(folder.current)}>选目录取最新一份</button>
      </>}
      <button type="button" disabled={disabled} onClick={() => run(() => respondWithFile(client, row))}>拒绝</button>
    </div>
    {android && !selected && (manual || !hint) && <small>仅比较所选目录中有修改时间、大小已知且下载完成的文件。系统不允许选取整个下载目录时，请直接选择文件。</small>}
  </>
}
