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
  const goal = row.payload.type === 'task' ? row.payload.goal : ''
  const target = android ? downloadTarget(goal) : undefined
  const allowFolder = android && target === undefined && !/下载|downloads?/iu.test(goal)
  const [attempt, setAttempt] = useState(0)
  const [file, setFile] = useState<File>()
  const [suggestion, setSuggestion] = useState<{ candidate: Candidate; controller: AbortController }>()
  const [hint, setHint] = useState('')
  const [access, setAccess] = useState('')
  const [storageIssue, setStorageIssue] = useState(false)
  const [expired, setExpired] = useState(false)
  const single = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  const expires = row.route.expires

  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, expires - Date.now()))
    return () => window.clearTimeout(timer)
  }, [expires])

  useEffect(() => {
    if (expired || file || target === undefined || !bridge?.linkFindDownload) return
    let cancel = () => {}
    const pause = () => {
      cancel()
      setSuggestion(undefined)
      setAccess('')
      setStorageIssue(false)
      setHint('')
    }
    const lookup = () => {
      pause()
      if (document.hidden || Date.now() >= expires) return
      const access = bridge.linkDownloadAccess()
      setAccess(access)
      if (access === 'denied') {
        setHint('可开启「所有文件访问权限」，小鱼只查 Download 第一层，发送前由你确认。也可直接选择一个文件，无需授权整个目录。')
        return
      }
      if (access !== 'granted') return
      const ticket = crypto.randomUUID()
      const controller = new AbortController()
      const unavailable = target ? 'Download 第一层没有找到这个完整文件。' : 'Download 第一层没有可用的完整文件。'
      const receive = (event: Event) => {
        const detail = (event as CustomEvent<Omit<Candidate, 'request'> & { reason?: string; oversize?: boolean }>).detail
        if (detail?.ticket !== ticket) return
        window.clearTimeout(timer)
        window.removeEventListener('yiyu-download', receive)
        if (!detail.name || (target && target !== detail.name) || invalidSelection(detail)
          || !Number.isSafeInteger(detail.modified) || detail.modified <= 0) {
          cancel()
          if (detail.oversize) setHint('目标文件超过 64 MiB，请手动选择其他文件。')
          else if (detail.reason === 'tie') setHint('有多份文件的修改时间同为最新，请选择一个文件。')
          else if (detail.reason === 'pairing') setHint('未能核对请求设备，请检查配对后重试。')
          else if (detail.reason === 'storage') {
            setStorageIssue(true)
            setAccess(bridge.linkDownloadAccess())
            setHint('系统未能读取 Download，请检查文件访问权限或直接选择一个文件。')
          }
          else if (detail.reason === 'changed') setHint('下载文件已变化，请重新查找。')
          else setHint(detail.name ? invalidSelection(detail) ?? '无法核对文件信息，请重新查找。' : unavailable)
          return
        }
        setSuggestion({ candidate: { ...detail, request }, controller })
        setHint(target ? '已在 Download 第一层找到同名文件' : '已按修改时间找到 Download 第一层最新的完整文件')
      }
      const timer = window.setTimeout(() => {
        cancel()
        setAccess(bridge.linkDownloadAccess())
        setHint('未收到查找结果，请保持一隅在前台并重试。')
      }, 12_000)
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
  }, [bridge, client, expires, expired, file, request, target, attempt])

  function select(input: HTMLInputElement) {
    if (!input.files?.length) return
    setSuggestion(undefined)
    setFile(input.files?.[0])
    input.value = ''
  }
  async function confirm() {
    if (document.hidden || request !== downloadRequest(client, row)) throw Error('请在前台重新核对文件请求。')
    if (file) return respondWithFile(client, row, file)
    if (!suggestion || !bridge) return
    const { candidate, controller } = suggestion
    const selected = await readDownload(bridge, client, row, candidate, controller.signal).catch(error => {
      if (controller.signal.aborted) throw error
      setSuggestion(undefined)
      setAccess(bridge.linkDownloadAccess())
      setHint('文件或授权有变化，请重新查找或直接选择一个文件。')
      throw error
    })
    controller.signal.throwIfAborted()
    await respondWithFile(client, row, selected)
  }

  if (expired) return <small>文件请求已过期。</small>
  const selected = file ?? suggestion?.candidate
  const issue = selected && invalidSelection(selected)
  return <>
    {!file && hint && <small role="status">{hint}</small>}
    {!selected && android && !allowFolder && (target === undefined || access === 'unsupported' || !bridge?.linkFindDownload) &&
      <small>请直接选择一个文件，无需授权整个下载目录。</small>}
    {selected && <p><bdi>{selected.name}</bdi> · {Math.ceil(selected.size / 1024)} KiB
      {suggestion && <> · {new Date(suggestion.candidate.modified).toLocaleString()}</>}</p>}
    {issue && <p role="alert">{issue}</p>}
    <div className="device-link-entry-actions">
      {selected && !issue && <button type="button" disabled={disabled} onClick={event => {
        if (event.isTrusted) run(confirm)
      }}>确认发给「<bdi>{peerName}</bdi>」</button>}
      {!file && (access === 'denied' || storageIssue) &&
        <button type="button" disabled={disabled} onClick={() => bridge?.openLinkDownloadSettings()}>
          {access === 'denied' ? '授权查找下载目录' : '管理文件访问权限'}
        </button>}
      {access === 'granted' && <button type="button" disabled={disabled} onClick={() => {
        setFile(undefined)
        setAttempt(value => value + 1)
      }}>重新查找下载文件</button>}
      <input type="file" hidden ref={single} accept={android ? 'application/x-yiyu-single-document' : undefined} onChange={e => select(e.currentTarget)} />
      <button type="button" disabled={disabled} onClick={() => single.current?.click()}>{selected ? '换个文件' : '选择文件'}</button>
      {allowFolder && <>
        <input type="file" hidden ref={folder} accept="application/x-yiyu-latest-document" onChange={e => select(e.currentTarget)} />
        <button type="button" disabled={disabled} onClick={() => folder.current?.click()}>选其他目录取最新一份</button>
      </>}
      <button type="button" disabled={disabled} onClick={() => run(() => respondWithFile(client, row))}>拒绝</button>
    </div>
    {allowFolder && !selected && <small>其他目录仅比较第一层中已下载完成的文件。Download 根目录请直接选择文件。</small>}
  </>
}
