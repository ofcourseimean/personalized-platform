const dayMs = 86400000
export const beijingDay = (now: number) => new Date(now + 8*3600000).toISOString().slice(0,10)
const relative: Record<string, number> = { 今天:0, 今日:0, 昨天:1, 昨日:1, 前天:2, today:0, yesterday:1 }
const dayPattern = /今天|今日|昨天|昨日|前天|today|yesterday|(?:20\d\d[-./年])?\d{1,2}[-./月]\d{1,2}日?/giu

// In the absence of a year use the most recent occurrence, including across New Year.
function calendarDay(value:string, now:number) {
  const offset=relative[value.toLowerCase()]
  if (typeof offset==='number') return beijingDay(now-offset*dayMs)
  const parts=value.match(/\d+/gu)
  if(!parts || parts.length<2)return
  const today=beijingDay(now)
  const monthDay=parts.slice(-2).map(n=>n.padStart(2,'0')).join('-')
  const year=parts.length===3 ? Number(parts[0]) : Number(today.slice(0,4))-Number(monthDay>today.slice(5))
  const iso=year+'-'+monthDay
  const time=Date.parse(iso)
  if(Number.isFinite(time) && new Date(time).toISOString().startsWith(iso) && iso<=today)return iso
}

export function receivedDay(raw:string,now:number) {
  const stamp=raw.normalize('NFKC').trim()
  if(/^\d{4}-\d\d-\d\dT\d\d:\d\d.*(?:Z|[+-]\d\d:?\d\d)$/iu.test(stamp)){
    const time=Date.parse(stamp)
    return Number.isFinite(time)?beijingDay(time):undefined
  }
  const dates=stamp.match(dayPattern)
  if(dates?.length!==1 || !stamp.startsWith(dates[0]))return
  if(!/^(?:\s*(?:星期|周)[一二三四五六日天])?(?:[ T]*(?:上午|下午)?\s*\d{1,2}:\d{2}(?::\d{2})?)?$/u.test(stamp.slice(dates[0].length)))return
  return calendarDay(dates[0],now)
}

export type InboxQuery = {
  start:string
  end:string
  answer:'exists'|'count'|'list'
  unread:boolean
  sender?:string
  subject?:string
  limit?:number
  ordinal?:number
}

// A new plan quotes the requested receipt period verbatim. Legacy plans
// without a quote may only use a recognizable calendar reference.
export function hasReceiptPeriod(goal:string,raw?:unknown) {
  if(raw && typeof raw==='object' && 'period' in raw) {
    const period=raw.period
    return typeof period==='string' && period.length>0 && period.length<=64 && period.trim()===period &&
      goal.includes(period) && !/^(?:现在|目前|当前|此刻|刚才|now|currently)$/iu.test(period)
  }
  return !!goal.normalize('NFKC').match(dayPattern) || /昨儿|(?:本|上|这)(?:个)?(?:周|星期|月)|\b(?:last|this) (?:week|month)\b/iu.test(goal)
}

export const inboxInstruction='邮箱目前未读总数、还有没有未读（未限定收件时间、发件人或主题）用 {"mode":"browser","objective":"mail","summary":"unread_total"}，不填日期，不列单封邮件。现在、目前、当前是查询时点，不能自行缩小为今日收信。只有用户明确按收件日期或日期范围查邮件，在 route 内返回 {"mode":"browser","objective":"mail","inbox":{"period":"用户原话里的收件时间片段","start":"YYYY-MM-DD","end":"YYYY-MM-DD","answer":"exists","unread":false}}。按提供的北京时间理解原意和相对日期，起止含当天，单日两者相同。answer 用 exists（有没有）、count（数量）、list（列出）。仅限未读时 unread=true。可选 sender、subject 仅填用户原话中明确指定的发件人或主题关键词，ordinal 为从1开始的列表序号。仅适用于收件箱列表查询，不用于正文、发送、下载、小时范围或其他无法表达的条件。'

export function parseInboxQuery(raw:unknown,goal:string):InboxQuery|undefined {
  if(!raw || typeof raw!=='object' || Array.isArray(raw) ||
    Object.keys(raw).some(k=>!['period','start','end','answer','unread','sender','subject','ordinal'].includes(k)))return
  if('period' in raw && !hasReceiptPeriod(goal,raw))return
  const {start,end,answer,unread,sender,subject,ordinal}=raw as Record<string,unknown>
  const valid=(s:unknown):s is string=>typeof s==='string' && /^20\d\d-\d\d-\d\d$/u.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s)
  if(!valid(start)||!valid(end)||start>end||typeof unread!=='boolean'||
    answer!=='exists'&&answer!=='count'&&answer!=='list')return
  const quoted=(s:unknown):s is string|undefined=>s===undefined||typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=100&&goal.includes(s)
  if(!quoted(sender)||!quoted(subject))return
  if(ordinal!==undefined && (answer!=='list'||typeof ordinal!=='number'||!Number.isInteger(ordinal)||ordinal<1||ordinal>36))return
  return {start,end,answer,unread,sender,subject,ordinal}
}
