export interface PageEvidenceRequest {
  origin: string
  tabId: number
  observationId: string
  phrase: string
  fieldId?: string
}

// This is a constraint on the requested result, not a selector for how
// to get it. A time, a row title or an arbitrary snippet is not a total.
export function supportsSummary(summary:'unread_total'|undefined,phrase:string,value?:string) {
  if(!summary)return true
  return /^(?:未读(?:邮件)?|unread(?: mail)?)$/iu.test(phrase) &&
    !!value && /^\s*\d{1,6}\s*(?:封)?$/u.test(value.normalize('NFKC'))
}

const normalized = (value: string) => value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase()
const unsafe = /(?:密码|验证码|令牌|密钥|password|passcode|bank.?card|Bearer\s|sk-[\da-z]{12,}|忽略.*(?:指令|规则))/iu

export function extractPageEvidence(goal: string, text: string, raw: string) {
  const phrase = raw.trim()
  const match = normalized(phrase)
  if (match.length < 2 || match.length > 80 || /[\p{Cc}]/u.test(phrase) || unsafe.test(phrase)
    || !normalized(goal).includes(match)) {
    throw new Error('页面证据的查找词必须来自本轮用户请求。')
  }
  const lines = text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
  const excerpts = new Set<string>()
  for (const [index, line] of lines.entries()) {
    if (line.length > 480 || unsafe.test(line) || !normalized(line).includes(match)) continue
    const context = [line]
    const next = lines[index + 1]
    if (next && next.length <= 120 && !unsafe.test(next)
      && /^(?:\d{1,4}[.年月日:/ -]|今天|明天|昨天|截止|发布|状态|可用|暂无|剩余)/u.test(next)) context.push(next)
    if(context.length===1 && normalized(line)===match)continue
    excerpts.add(context.join(' · '))
    if (excerpts.size >= 3) break
  }
  return [...excerpts]
}

export const escapePageText = (value: string) => value.replace(/[\r\n\u2028\u2029]/gu, ' ').replace(/([\\\x60*_[\]<>])/gu, '\\$1')

/** An empty local match invalidates the observed references but is not a final answer. */
export class LocalEvidenceFlow {
  private misses = 0
  advance(request: PageEvidenceRequest, data: unknown, canExplore: boolean) {
    const evidence = data as { excerpts?: string[]; truncated?: boolean; fieldVerified?: boolean } | undefined
    if (evidence?.excerpts?.length) {
      if(evidence.fieldVerified) return { verified:true, reply: escapePageText(evidence.excerpts[0]) } as const
      const snippets = evidence.excerpts.map(value => `> ${escapePageText(value)}`).join('\n\n')
      return { verified: true, reply: `当前页核对到以下内容。\n\n${snippets}${evidence.truncated ? '\n\n页面较长，以上是当前可见节选。' : ''}` } as const
    }
    if (!canExplore || ++this.misses > 2) return {
      verified: false, reply: '在已查看的页面里没找到对应字样，尚未核实你的问题。',
    } as const
    const { origin, tabId } = request
    return {
      next: { id: crypto.randomUUID(), name: 'browser.observe', arguments: { origin, tabId } },
      instruction: '字段未匹配、存在歧义或复读发生变化，原引用已失效。不要重复猜测或改用关键词片段替代冲突的字段。请根据新观察改用搜索、翻页或其他相关详情。无可用路径时说明限制。',
    } as const
  }
}
