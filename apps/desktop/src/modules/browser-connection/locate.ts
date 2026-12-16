import type { PageEvidenceRequest } from './pageEvidence'

export type LocateRequest = Omit<PageEvidenceRequest, 'phrase'|'fieldId'> & { terms: string[] }
interface Control { id: string; operation: string; name?: string }
const fold = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
const sensitive = /密码|验证码|密钥|令牌|password|bearer|secret|token|https?:|@|[\p{Cc}]/iu

/** Local lookup only. Report which user terms matched, never surrounding page text. */
export function locateControls(goal: string, controls: Control[], terms: string[]) {
  if (!Array.isArray(terms) || !terms.length || terms.length > 4 || terms.some(term =>
    typeof term !== 'string' || term.length > 80 || sensitive.test(term) || fold(term).length < 2 ||
    !fold(goal).includes(fold(term)))) throw new Error('请用本轮请求中一至四个明确的名称或关键词定位控件。')
  const needles = terms.map(fold)
  if (new Set(needles).size !== terms.length) throw new Error('请去掉重复的查询词。')
  const matches = controls.flatMap(control => {
    if (!control.name || control.operation === 'scroll') return []
    const name = fold(control.name)
    const hits = needles.flatMap((term, index) => name.includes(term) ? [index + 1] : [])
    if (!hits.length) return []
    const options = control.operation === 'select' && control.name.includes('（') && control.name.endsWith('）')
      ? control.name.slice(control.name.indexOf('（') + 1, -1).split('、').slice(0, 20).flatMap((option, i) =>
          needles.every(term => fold(option).includes(term)) ? ['option:' + i] : [])
      : undefined
    return [{ elementId: control.id, operation: control.operation, hits, exact: needles.includes(name), ...(options ? { options } : {}) }]
  }).sort((a, b) => b.hits.length - a.hits.length || Number(b.exact) - Number(a.exact))
  return { candidates: matches.slice(0, 12), moreCandidates: matches.length > 12 }
}
