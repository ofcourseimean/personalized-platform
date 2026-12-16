// A requested slice of a visible list, never an element ID or permission.
export type ListSelection = {ordinal:number; limit:number; unread:boolean}
export type ListFollowup = {ordinal:number|'next'|'previous'; limit:number; unread?:boolean}

export function parseList(raw:unknown,followup?:false):ListSelection|undefined
export function parseList(raw:unknown,followup:true):ListFollowup|undefined
export function parseList(raw:unknown,followup=false):ListFollowup|undefined {
  if (!raw || typeof raw!=='object' || Array.isArray(raw) ||
    Object.keys(raw).some(key=>!['ordinal','limit','unread'].includes(key)))return
  const {ordinal,limit=1,unread}=raw as Record<string,unknown>
  const integer=(n:unknown,max:number):n is number=>typeof n==='number'&&Number.isInteger(n)&&n>=1&&n<=max
  if (!integer(limit,10) || !(integer(ordinal,36)||followup&&(ordinal==='next'||ordinal==='previous')))return
  if (typeof unread!=='boolean' && !(followup&&unread===undefined))return
  return {ordinal,limit,unread}
}

export const listInstruction=[
  '按邮件列表顺序查标题、发件人或时间，使用 {"mode":"browser","objective":"mail","list":{"ordinal":1,"limit":1,"unread":false}}。ordinal 是第几封（1至36），limit 是要几封（1至10），仅限未读时 unread=true。无需特定措辞。统计、正文、搜索筛选不用 list，指定日期时使用 inbox。',
  '接着上一轮查列表时用 {"mode":"continue","task":"browser","list":{"ordinal":"next"}}。序号可为数字、next 或 previous。省略 unread 沿用之前筛选。改查其他日期用新的 inbox。重复原查询用 {"mode":"continue","task":"browser","repeat":true}。',
].join('\n')
