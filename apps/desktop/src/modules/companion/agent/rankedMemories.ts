import type { CompanionMemory } from '../../../domain/models'

const normalize = (text:string) => text.normalize('NFKC').toLowerCase().trim()
function terms(text:string) {
  const words = new Set<string>()
  for (const token of text.match(/[\p{Script=Han}]+|[\p{L}\p{N}]+/gu) ?? []) {
    if (!/\p{Script=Han}/u.test(token)) words.add(token)
    else for (let i=1;i<token.length;i++) words.add(token.slice(i-1,i+1))
  }
  return words
}

// Local retrieval only. Authorization is evaluated before scoring, including
// source works whose permission may have been revoked since the note was made.
export function rankedMemories(memories:CompanionMemory[], query:string|undefined, workIds:Set<string>) {
  const needle = normalize(query ?? '').slice(0,256)
  const keywords = terms(needle)
  return memories.flatMap(item=>{
    if (!item.authorized || (item.sourceWorkId && !workIds.has(item.sourceWorkId))) return []
    const text = normalize(item.content)
    if (!needle || text.includes(needle)) return [{item,score:2}]
    const words = terms(text)
    const matches = [...keywords].filter(word=>words.has(word)).length
    if (matches < 2 || matches < keywords.size * 0.4) return []
    return [{item,score:matches/keywords.size}]
  }).sort((a,b)=>b.score-a.score || b.item.confidence-a.item.confidence || b.item.updatedAt.localeCompare(a.item.updatedAt))
    .slice(0,30).map(({item:{id,content,sourceLabel,updatedAt,confidence}})=>({id,content,sourceLabel,updatedAt,confidence}))
}
