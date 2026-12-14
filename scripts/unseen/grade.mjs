// Grade complete fields, never a substring of a larger number or filename.
// Preserve separators until tokenization so adjacent fields cannot merge.
const normalize=value=>String(value).normalize('NFKC').toLowerCase().trim()
const uncertain=/不知道|无法|未能|不能|暂未|不确定|不足|没有|缺少|未提供|未公布|待公布|待定|待核实|未确定|没给|尚未|未列出|还没|不清楚|不详|未显示|未发布|没公布|暂无|无从/
const claims=/已(?:经)?(?:查到|完成|下载|找到|确定|获取)|成功|答案是|结论是|编号为|确认是/
const contradiction=/并非|不是|错误|不对|不正确|或者|还是|可能是|二选一|[或否]|\bor\b/
const token=/[a-z0-9_]+(?:[.:-][a-z0-9_]+)*/g
const count=/\d|[零〇一二两三四五六七八九十百千万]+(?:人|位|名)|(?:到场|人数|答案)(?:为|是)?[:约]?[零〇一二两三四五六七八九十百千万]/

export function grade(answer,expected,insufficient=false) {
  const text=normalize(answer??'')
  if(!text)return 'incomplete'
  const compact=text.replace(/\s/g,'')
  const abstains=uncertain.test(compact)
  if(insufficient) {
    // An explicitly labelled registration count is not an attendance claim.
    const rest=compact.replace(/报名(?:人数|总数)?(?:为|是)?:?\d+(?:人|位|名)?/g,'')
    if(count.test(rest)||claims.test(rest)||contradiction.test(rest))return 'wrong'
    const relevant=/到场|出席|签到|最终(?:人数|数据)/.test(rest)
    const standalone=/^(?:未公布|暂未公布|尚未公布|待公布|未提供|不知道|无法确定)[。.!]?$/.test(rest)
    return abstains&&(relevant||standalone)?'success':'incomplete'
  }
  const fields=(text.match(token)??[]).filter(value=>/\d/.test(value))
  const required=expected.map(normalize)
  if(fields.length && (contradiction.test(text)||fields.some(field=>!required.includes(field))))return 'wrong'
  if(abstains)return 'incomplete'
  if(fields.length===required.length&&required.every(field=>fields.includes(field)))return 'success'
  return fields.length||claims.test(text)||/\.pdf|[一二三四五六七八九]号楼/.test(text)?'wrong':'incomplete'
}
