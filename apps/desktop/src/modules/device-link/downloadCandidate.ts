import { decode, FILE_CHUNK, validFileName, type DeviceLinkClient, type DeviceLinkRow } from '@yiyu/sync'
import { assertFileRequest, invalidSelection } from './requestedFile'

export type DownloadBridge = {
  linkDownloadAccess(): string
  openLinkDownloadSettings(): void
  linkFindDownload(ticket: string, request: string, name: string): void
  linkReadDownload(ticket: string, request: string, offset: number): string
  linkDropDownload(ticket: string): void
}

export type Candidate = {
  ticket: string
  request: string
  name: string
  size: number
  modified: number
}

// Only a complete, unqualified ordinal or a single exact basename can trigger
// a lookup. Never interpret an unknown name, path or filter as "latest".
export function downloadTarget(goal: string): string | undefined {
  if (goal.length > 300 || /[\\/:\p{Cc}\p{Cf}]/u.test(goal) || goal.includes('..')) return
  const cleaned = goal.trim().replace(/[。！!]$/u, '')
    .replace(/^(?:(?:请(?!求)|帮我|麻烦|帮忙|替我|给我)\s*)*(?:把|将|从|在|让|向|请求|取回|拿回|传回|发来|传来|获取|接收)?(?:我的?)?(?:手机|平板|安卓)(?:上|中|里)?的?(?:把|请求|回传|传回|发来|发我|传我)?\s*/u, '')
    .replace(/(?:发送|发|传|拿|取|拷贝|复制|带)(?:一下)?(?:给我|我|回来|过来|回本机|到(?:我的?)?(?:电脑|本机|这里|这台电脑|当前对话)(?:里|上)?)吧?$|(?:回传|传回|发回)$/u, '').trim()
  const directory = cleaned.match(/^[“「"]?(?:下载|downloads?)[”」"]?(?:(?:文件夹|目录)(?:里|中|内|下)?的?|(?:里|中|内|下)的?|的|(?=第[一1]|最新))\s*/iu)
  const target = cleaned.slice(directory?.[0].length ?? 0).trim()
  if (directory && /^(?:取|拿|选|把)?(?:第[一1](?:个|份)?|最新(?:修改|下载)?的?(?:[一1]?[个份])?)(?:文件)?$/u.test(target)) return ''
  const name = target.replace(/^[“「《"](.+)[”」》"]$/u, '$1')
  if (validFileName(name) && !name.startsWith('.') && /\.[\p{L}\d]{1,16}$/u.test(name)
    && !/[，、；]|(?:和|以及|与).+\..+\./u.test(name) && !invalidSelection({name, size: 1})) return name
}

export function downloadRequest(client: DeviceLinkClient, row: DeviceLinkRow) {
  const { id, from, to, expires } = row.route
  const key = client.getSnapshot().peers.find(peer => peer.id === from)?.identity?.publicKey
  if (!key || row.payload.type !== 'task') return
  return JSON.stringify({ id, from, to, expires, key, space: client.options.config.space, goal: row.payload.goal })
}

// Called only by the local confirmation gesture. The native ticket is single-use.
// Keep yielding between chunks so a revocation or a closed card can stop the read.
export async function readDownload(bridge: DownloadBridge, client: DeviceLinkClient, row: DeviceLinkRow,
  candidate: Candidate, signal: AbortSignal) {
  const { ticket, request, name, size, modified } = candidate
  const check = () => {
    signal.throwIfAborted()
    assertFileRequest(client, row)
    if (request !== downloadRequest(client, row) || bridge.linkDownloadAccess() !== 'granted')
      throw Error('文件请求或下载目录授权已失效。')
  }
  try {
    if (!validFileName(name) || !Number.isSafeInteger(size) || invalidSelection(candidate)
      || !Number.isSafeInteger(modified) || modified <= 0) throw Error('文件信息无效，请重新选择。')
    const chunks: Blob[] = []
    for (let offset = 0; offset < size; offset += FILE_CHUNK) {
      check()
      const bytes = decode(bridge.linkReadDownload(ticket, request, offset))
      if (bytes.length !== Math.min(FILE_CHUNK, size - offset)) throw Error('文件已变化或无法读取，请重新选择。')
      chunks.push(new Blob([bytes]))
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    check()
    return new File(chunks, name, { lastModified: modified })
  } finally {
    bridge.linkDropDownload(ticket)
  }
}
