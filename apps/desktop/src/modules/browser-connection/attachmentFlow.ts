import type { AgentToolCall, AgentToolResult } from '../companion/agent/types'
import type { AttachmentDestination } from './downloadDestination'

export type Attachment = { name: string; path: string; directory: string; bytes: number; receiptId?: string }
type Destination = { path: string; label: string }
const absolute = /^(?:[a-z]:\\|\\\\)/iu
const normalizePath = (value: string) => value.replaceAll('/', '\\').replace(/\\+$/u, '').toLowerCase()

function validAttachment(attachment: Attachment | undefined): attachment is Attachment {
  return Boolean(attachment && typeof attachment.name === 'string' && typeof attachment.directory === 'string'
    && Number.isSafeInteger(attachment.bytes) && attachment.bytes > 0 && absolute.test(attachment.directory)
    && typeof attachment.path === 'string' && normalizePath(attachment.path) === `${normalizePath(attachment.directory)}\\${attachment.name.toLowerCase()}`
    && /^网页-[\p{L}\p{N} _().-]+\.(?:pdf|docx|xlsx|pptx)$/u.test(attachment.name))
}

export class AttachmentFlow {
  private readonly goal: string
  private attachment?: Attachment
  private destinations: Destination[] = []
  private outcomes: string[] = []
  private pending?: AgentToolCall
  private finished = 0
  private failedOpen = false
  private readonly destination?: AttachmentDestination
  private readonly deliver?: (receiptId: string) => Promise<Attachment>
  constructor(goal: string, destination?: AttachmentDestination, deliver?: (receiptId: string) => Promise<Attachment>) {
    this.goal = goal
    this.destination = destination
    this.deliver = deliver
  }
  get clarification() { return this.destination && 'clarification' in this.destination ? this.destination.clarification : undefined }

  owns(call: AgentToolCall) { return call === this.pending }

  async advance(call: AgentToolCall, result: AgentToolResult): Promise<{ nextCall?: AgentToolCall; reply?: string; verified?: boolean } | undefined> {
    if (this.owns(call) && this.pending) {
      const target = this.destinations[this.finished++]
      const receipt = result.data as { target?: string; status?: string; opened?: boolean } | undefined
      const opened = result.success && receipt?.opened && receipt.status === 'submitted_to_default_handler' && receipt.target === target.path
      if (!opened) this.failedOpen = true
      this.outcomes.push(opened
        ? `已把${target.label}交给 Windows 打开。`
        : `${target.label}没有打开。${result.error?.message ?? 'Windows 未返回有效回执。'}`)
      return this.next()
    }
    if (call.name !== 'browser.act' || (call.arguments as { operation?: string })?.operation !== 'download') return
    // Stale references and blocked trials are handled by the browser flow.
    if (!result.success && ['BROWSER_STALE', 'BROWSER_ACTION_BLOCKED'].includes(result.error?.browserCode ?? '')) return
    if (!result.success) return { reply: `未能确认附件下载成功。${result.error?.message ?? '没有取得文件回执。'}` }
    const envelope = result.data as { verified?: boolean; data?: { actionStatus?: string; attachment?: Attachment } } | undefined
    const attachment = envelope?.data?.attachment
    if (envelope?.verified !== true || envelope.data?.actionStatus !== 'downloaded' || !validAttachment(attachment)) return { reply: '收到的下载回执无法核验，请在网站上查看该附件。' }
    this.attachment = attachment
    if (this.destination && 'directory' in this.destination) {
      let failure = '没有取得目标目录的保存回执。'
      if (this.deliver && typeof attachment.receiptId === 'string') {
        try {
          const saved = await this.deliver(attachment.receiptId)
          if (validAttachment(saved) && saved.name === attachment.name && saved.bytes === attachment.bytes
            && normalizePath(saved.directory) === normalizePath(this.destination.directory)) {
            this.attachment = saved
            if (this.destination.openFile) this.destinations.push({ path: saved.path, label: '文档' })
            if (this.destination.openFolder) this.destinations.push({ path: saved.directory, label: '所在文件夹' })
            return this.next()
          }
        } catch (reason) {
          failure = (reason as { deliveryCode?: string } | undefined)?.deliveryCode === 'FILE_DELIVERY_EXISTS'
            ? '目标目录里已有同名文件，原文件已保留。' : '未能写入目标目录，可核对目录授权和是否支持保存。'
        }
      }
      return { reply: `附件已下载，${failure}\n\n下载副本在 ${attachment.path}` }
    }
    const tail = (this.goal.split(/下载|\bdownload\b/iu).at(-1) ?? '').split(/(?:不(?:要|用|必|需要)?|别|无需|禁止|勿)\s*(?:再)?(?:打开|查看|显示)/u)[0]
    const openFolder = /(?:打开|查看|显示).{0,24}(?:文件夹|目录)|(?:文件夹|目录).{0,8}打开/iu.test(tail)
    const openFile = /^(?:.{0,15}?)(?:打开|open)(?:一下|它|文件|文档|附件|讲义)?(?=$|[，。,、\s]|然后|再|并)/iu.test(tail.trim())
    if (openFile) this.destinations.push({ path: attachment.path, label: '文档' })
    if (openFolder) this.destinations.push({ path: attachment.directory, label: '所在文件夹' })
    return this.next()
  }

  private next() {
    const target = this.destinations[this.finished]
    if (target) {
      this.pending = { id: `attachment-${crypto.randomUUID()}`, name: 'system.open', arguments: { target: target.path } }
      return { nextCall: this.pending }
    }
    this.pending = undefined
    return { verified: !this.failedOpen, reply: `已下载「${this.attachment!.name}」。${this.outcomes.join('')}\n\n文件保存在 ${this.attachment!.path}` }
  }
}
