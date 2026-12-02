import { formatBlocks } from './format'
import type { ReplyDocument, ToolReceipt } from './types'
import { withoutSourceLinks } from './queryAnswer'
import { isReadReceipt } from './toolPresentation'

type Outcome = { receipt: ToolReceipt; document: ReplyDocument }
const inline = (text: string) => formatBlocks([{ type: 'text', text }]).join('\n\n')
const sentence = (text: string) => /[。！？.!?]$/.test(text) ? text : `${text}。`
const backgroundNotes = /^(?:\d\d:\d\d 查询|本次(?:查询|读取|检查)$|未把失败当作已完成|本次调用已返回|调用已返回|结果已读取|正文按本次返回)/u

export function requestsExecutionDetails(message: string) {
  const topic = '(?:执行明细|执行流水(?:账)?|工具回执|工具调用记录|执行报告|执行日志|执行过程)'
  return new RegExp(topic).test(message) && !new RegExp(`(?:不用|不必|不需要|不要|无需|别).{0,8}${topic}`).test(message)
}

export function executionAnswer(outcomes: Outcome[], localText?: string, showSources = false) {
  const blocks = outcomes.flatMap(({ document, receipt }, index) => {
    const name = receipt.call.name
    const last = index === outcomes.length - 1
    const { state, title, notes } = document
    const content = showSources ? document.blocks : withoutSourceLinks(document.blocks)
    const prose = content.filter(block => block.type === 'text')
    const details = notes.filter(note => !backgroundNotes.test(note))

    if (last && localText && !['browser.followed_live', 'fortune.draw', 'truth.draw', 'answer_book.draw'].includes(name)) {
      return [inline(localText.replace(/https?:\/\/[^\s。]+/g, '对应来源链接')), ...formatBlocks(content.filter(block => block.type === 'list' && block.items.some(item => item.link)))]
    }
    if (state === 'failed' || state === 'cancelled') {
      const outcome = state === 'cancelled' ? '已取消' : '未完成'
      return [inline(sentence(`${title}${outcome}`)), ...formatBlocks(prose), ...details.map(inline)]
    }
    if (!last && state === 'completed' && isReadReceipt(receipt)) return []
    if (name === 'browser.followed_live') return [inline(sentence(title)), ...formatBlocks(content), ...details.map(inline)]
    if (name === 'browser.verify') return [...formatBlocks(content), ...(state === 'completed' ? [] : details.map(inline))]
    if (name === 'browser.read_page' || name === 'browser.observe' || name === 'browser.read_content') {
      return [...(prose.length ? [] : ['暂时没有从页面核实你问的内容。']), ...formatBlocks(content), ...details.map(inline)]
    }
    if (state === 'completed' && !isReadReceipt(receipt) && !prose.length) {
      const item = content[0]?.type === 'list' ? content[0].items[0] : undefined
      return [inline(sentence(`已${title}${item ? `「${item.title}」` : ''}`)), ...details.map(inline)]
    }
    if (state === 'unknown' && !prose.length) return ['暂时无法确认结果。', ...details.map(inline)]
    if (state === 'empty') return [inline(sentence(title)), ...details.map(inline)]
    if (state === 'pending' && !prose.length) return [inline(sentence(title)), ...formatBlocks(content), ...details.map(inline)]
    if (name === 'web.search' || name === 'file.search' || name === 'file.list') {
      return [state === 'completed' ? '查到了一些匹配项，暂时还无法确认你问的内容。' : '查询结果尚不完整。']
    }
    if (state === 'completed' && !content.length) return ['暂时没有可确认的答案。']
    return [...formatBlocks(content), ...details.map(inline)]
  })
  return [...new Set(blocks)].join('\n\n')
}
