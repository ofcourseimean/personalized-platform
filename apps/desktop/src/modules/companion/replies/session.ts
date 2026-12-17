import type { ReplyDocument, ToolReceipt, ReplyState } from './types'
import { replyStateLabels } from './types'
import { formatReply, formatBlocks } from './format'
import { parseModelReply } from './modelReply'
import { isReadReceipt, toolPresentation, visibleReceipt } from './toolPresentation'
import { inlineText, object } from './safety'
import { canSynthesize, composeQueryAnswer, queryAnswerInstruction, validQueryAnswer, withoutSourceLinks } from './queryAnswer'
import { executionAnswer } from './executionAnswer'

// Formatting is separate from tool scheduling: collecting a receipt never ends
// an execution. Only the runtime's existing completion paths call finish().
export class ReplySession {
  private readonly showSources: boolean
  private readonly showDetails: boolean
  constructor(showSources = false, showDetails = false) {
    this.showSources = showSources
    this.showDetails = showDetails
  }
  private readonly receipts: ToolReceipt[] = []
  accept(receipt: ToolReceipt) { if (visibleReceipt(receipt) && this.receipts.length < 12) this.receipts.push(receipt) }
  get hasTools() { return this.receipts.length > 0 }
  get answerInstruction() { return queryAnswerInstruction(this.receipts) }
  needsAnswerRepair(value: string) { return canSynthesize(this.receipts) && !validQueryAnswer(this.receipts, value) }
  finish(modelText?: string, localText?: string) {
    if (!this.hasTools) {
      if(localText!==undefined)return localText
      const value=(modelText??'').trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/giu,'')
      if(!/^\{\s*"(?:version|blocks|sourceIds)"\s*:/u.test(value))return modelText??''
      const blocks=parseModelReply(value)
      return blocks?.length ? formatBlocks(blocks).join('\n\n') : '这次回复格式不完整，请重试。'
    }
    const answer = modelText !== undefined && canSynthesize(this.receipts) ? composeQueryAnswer(this.receipts, modelText, undefined, this.showSources) : undefined
    if (answer && !this.showDetails) return answer
    const verified=this.receipts.some(receipt=>['browser.verify','browser.verify_collection'].includes(receipt.call.name)&&receipt.result.success)
    const pageAttempted = this.receipts.some(receipt => ['browser.read_page','browser.observe','browser.followed_live'].includes(receipt.call.name))
    const displayed = this.receipts.filter(receipt => !(receipt.result.success && (verified&&receipt.call.name.startsWith('browser.')&&!['browser.verify','browser.verify_collection'].includes(receipt.call.name)||pageAttempted&&['browser.status','browser.tabs','browser.ensure_page'].includes(receipt.call.name))))
    const outcomes = displayed.map(receipt => ({ receipt, document: toolPresentation(receipt) }))
    const explanation = modelText && this.receipts.every(isReadReceipt) ? parseModelReply(modelText) : undefined
    const page = outcomes.at(-1)
    if (!this.showDetails && explanation?.length && page?.receipt.call.name === 'browser.read_page' && page.receipt.result.success && object(page.receipt.result.data).verified === true && ['completed', 'partial'].includes(page.document.state)) {
      const sources = this.showSources ? page.document.blocks.filter(block => block.type === 'list') : []
      const limits = page.document.state === 'partial' ? '页面内容尚不完整，结论只覆盖当前读到的部分。' : undefined
      return [...formatBlocks([...explanation, ...sources]), limits].filter(Boolean).join('\n\n')
    }
    if (!this.showDetails) return executionAnswer(outcomes, localText, this.showSources)
    const documents = outcomes.map(({ document }) => this.showSources ? document : { ...document, blocks: withoutSourceLinks(document.blocks) })
    const state = aggregateState(documents)
    const parts = documents.length === 1 ? [formatReply(documents[0])] : [
      `## ${replyStateLabels[state]} · 本次执行结果`,
      ...documents.map((document, index) => [
        `### ${index + 1}. ${replyStateLabels[document.state]} · ${inlineText(document.title)}`,
        ...formatBlocks(document.blocks), ...document.notes.map(note => formatBlocks([{type:'text',text:note}])[0]).map(note => `> ${note}`),
      ].join('\n\n')),
    ]
    // Local flow messages may contain disambiguation or safety context that
    // cannot be inferred from the final tool's success flag. Keep that context.
    const localAlreadyShown = documents.some(document => document.blocks.some(block => block.type === 'text' && block.text === localText))
    if (localText && !localAlreadyShown && !['browser.followed_live','fortune.draw','truth.draw','answer_book.draw','task.create','operation.prepare','operation.propose'].includes(this.receipts.at(-1)!.call.name)) parts.push(...formatBlocks([{type:'text',text:localText.replace(/https?:\/\/[^\s。]+/g,'对应来源链接')}]))
    if (answer) return [answer, ...parts].join('\n\n')
    if (explanation?.length) parts.push('### 分析说明', ...formatBlocks(explanation))
    return parts.join('\n\n')
  }
  stopped(reason: string) {
    if (!this.showDetails && canSynthesize(this.receipts)) return composeQueryAnswer(this.receipts, undefined, `本轮已停止。${reason}`, this.showSources)
    return [this.showDetails ? '## 部分结果 · 本轮已停止' : '本轮已停止。', this.finish(), ...formatBlocks([{type:'text',text:reason}])].filter(Boolean).join('\n\n')
  }
}
function aggregateState(documents: ReplyDocument[]): ReplyState {
  const states = documents.map(document => document.state)
  if (states.every(state => state === 'cancelled')) return 'cancelled'
  if (states.every(state => state === 'failed' || state === 'cancelled')) return 'failed'
  if (states.some(state => ['failed','cancelled','partial','unknown'].includes(state))) return documents.length === 1 ? states[0] : 'partial'
  if (states.includes('pending')) return 'pending'
  if (states.every(state => state === 'empty')) return 'empty'
  return 'completed'
}
