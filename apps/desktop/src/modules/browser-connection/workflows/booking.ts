import { namedSeatAreas } from '../../../../browser-runtime/seat-areas.mjs'
import { libraryPreview } from './libraryLogin'
import { rememberBrowserTurn } from '../taskSession'
import { useLibraryStore } from '../../../state/useLibraryStore'
import type { CompanionTurnOptions } from '../../companion/companionConversation'
import { moduleStatus } from '../../../domain/moduleAvailability'
import { venueFor, librarySeatOrigin } from '../librarySeats'
import { localSession } from './local'
import { seatAuthorization } from './requests'

const preferences = [
  ['外圈','outer'],['内圈','inner'],['靠窗','window'],['插座','outlet'],['安静','quiet'],
  ['邻座空闲','space'],['扩展屏','screen'],['远离出入口','away'],
] as const
const policy = () => {
  const {data} = useLibraryStore.getState()
  const {permissions:p,browser,memories} = data.companion
  const status = moduleStatus(data.settings.modules,'companion')
  const canRemember = status.enabled && status.available && (p.fullAccess || p.memories)
  const records = canRemember ? memories.filter(m=>m.authorized && !m.sourceWorkId && m.source==='manual' &&
    m.sourceLabel==='图书馆座位偏好').sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)) : []
  return {canRemember, canWrite: status.enabled && status.available && (p.fullAccess||p.writeActions),
    memory:records[0]?.content ?? '',browser}
}

function location(text:string) {
  const seatCodes = [...new Set(text.toUpperCase().match(/F\d[A-Z]\d{2,4}/gu))]
  const floor = /([一二三四五六七八九\d])\s*[层楼]|F([0-9])/iu.exec(text)
  const n=floor?.[1] ?? floor?.[2]
  const zone = /([A-Z])\s*区/iu.exec(text)?.[1]?.toUpperCase() ?? seatCodes[0]?.[2]
  const area=namedSeatAreas.find(item=>text.includes(item.name))
  return {venue:venueFor(text),area,floor:n ? (/\d/.test(n)? Number(n) : '零一二三四五六七八九'.indexOf(n)) : undefined, zone, seatCodes}
}
function slots(text:string) {
  const times=[...text.matchAll(/(?:(上午|下午|晚上)\s*)?([01]?\d|2[0-3])(?:[:：]([0-5]\d)|点(半)?)/gu)].map(m=>{
    const h=Number(m[2])+(m[1] && m[1]!=='上午' && Number(m[2])<12 ? 12 : 0)
    return String(h).padStart(2,'0')+':'+(m[3]??(m[4]?'30':'00'))
  })
  return {start:times[0],end:times[1]}
}
export function planBooking(text:string, memory:string, now=Date.now()) {
  const current=location(text), saved=location(memory)
  const venue=current.venue ?? saved.venue
  if (!venue) return '想去哪座图书馆？例如文科馆二楼 C 区。'
  const sameVenue=venue.id===saved.venue?.id
  const area=current.area ?? (sameVenue && !current.zone && current.floor===undefined ? saved.area : undefined)
  const floor=current.floor ?? area?.floor ?? (sameVenue ? saved.floor : undefined)
  if (area && (area.venue!==venue.id || floor!==area.floor || current.zone && current.zone!==area.zone))
    return '指定的区域和分馆、楼层或座号对不上，请核对后再预约。'
  if (floor===undefined) return {awaiting:'floor' as const,question:'想坐在'+venue.name+'的几楼？'}
  const sameFloor=sameVenue && floor===saved.floor
  const zone=current.zone ?? area?.zone ?? (sameFloor ? saved.zone : undefined)
  const seats=current.seatCodes.length ? current.seatCodes : sameFloor && zone===saved.zone ? saved.seatCodes : []
  const today=new Date(now+8*3600000).toISOString().slice(0,10)
  const tomorrow=new Date(now+8*3600000+86400000).toISOString().slice(0,10)
  const explicit=/(?<![\d:：])(?:(\d{4})[-年])?(\d{1,2})[-月](\d{1,2})日?(?![\d:：])/u.exec(text)
  const day = explicit ? [today,tomorrow].find(date=>(!explicit[1] || date.startsWith(explicit[1])) &&
    Number(date.slice(5,7))===Number(explicit[2]) && Number(date.slice(-2))===Number(explicit[3]))
    : /明天|明早|明晚|明日/u.test(text) ? tomorrow : today
  if (!day || /后天|昨天|下周|周[一二三四五六日天]|星期|昨天|下个月/u.test(text)) return '请指定今天或明天的预约日期。'
  const slot=slots(text)
  if (!slot.start && /几点|小时|半天|时段/u.test(text)) return '请告诉我具体的起止时间。'
  if (/上午|下午|晚上|早上|中午|今晚|明早|明晚/u.test(text) && !slot.start) return '请告诉我具体的起止时间，我会和网站提供的时段核对。'
  if (/不要|别选|不喜欢|不想|避开|排除|不要选/u.test(text+memory)) return '请用想要的分馆、楼层、区域或座位号描述偏好，避免选错。'
  const preferred=preferences.filter(([hint])=>text.includes(hint) || memory.includes(hint))
    .filter(([,key])=>!(key==='inner' && text.includes('外圈')) && !(key==='outer' && text.includes('内圈')))
    .map(([,key])=>key)
  return {venue:venue.id, floor, zone, areaName:area?.name, seats:seats.slice(0,10), day, preferences:preferred, ...slot}
}
const messages:Record<string,string> = {
  existing:'页面提示已有预约，未重复提交。', day:'页面还没有可核实的目标日期。', time:'页面上的预约时段和请求不匹配，未提交。',
  venue:'未能核实分馆。',floor:'未能核实目标楼层。',zone:'未找到可核实的目标区域。',noSeat:'没有识别出带明确编号和可用标记的座位。',
  stale:'刚才的座位或页面已变化，未提交。',rejected:'网站提示预约未成功，请重新查看余位。',
}
type Result={state:string;source?:string;reason?:string;stage?:string;ticket?:string;zone?:string;areaName?:string;code?:string;time?:string;day?:string;matches?:string[]}
const stepNames = new Map(Object.entries({
  entry:'打开分馆页面',venue:'核实分馆',day:'核实日期',floor:'选择楼层',zone:'选择区域',time:'核实时段',map:'识别座位图',
}))
const recovery = new Map(Object.entries({
  account_unknown:'已重新观察，仍没有可靠的账号状态或登录入口。请在专用浏览器确认页面是否已进入个人账号。',
  account_changed:'操作前账号状态发生变化，请先核对当前登录状态。',
  open:'座位系统入口没有打开，请检查该网站能否正常访问。',
  pending:'页面仍在加载，请稍后重新发起预约。',
  unsupported:'无法把图上的位置和可用标记一一对应，请在座位系统手动选择。',
  ambiguous:'页面上有多个符合条件的入口，无法安全区分，请在座位系统手动选择。',
  obscured:'图上的入口被遮挡，请在座位系统查看提示并手动选择。',
  changed:'页面发生变化或操作未完成，请重新发起预约。',
}))
export function seatInterruption(result: Result) {
  const step=stepNames.get(result.stage??'')??'核实预约页面'
  if(result.reason==='full' && (result.stage==='zone'||result.stage==='floor'))
    return (result.stage==='zone'?'目标区域':'这一层')+'当前显示 0 个空座。可以换个区域、楼层或日期，没有提交预约。'
  const suggestion=recovery.get(result.reason??'')??'未找到可核实的选项，请在座位系统确认开放情况。'
  return '预约停在「'+step+'」。'+suggestion+'没有提交新预约。'
}
const uncertain='预约调用中断，未取得「我的中心」的核验结果。请先核对预约列表，我没有重复提交。'
const progress=new Map(Object.entries({
  details:'预约确认框里的座位或时段无法与预览核对，未点「确定」。',
  control:'未找到唯一可用的预约确认按钮，未点「确定」。',
  multiple:'出现多个弹窗，未点「确定」。',
  changed:'确认前页面或选座信息发生变化，未点「确定」。',
  no_dialog:'已点选座位，没有看到预约确认框。',
  seat_attempted:'尝试点选座位时页面中断。',
  confirm_attempted:'已尝试点击网站的「确定」。',
  reported:'网站显示成功提示。',
}))
const checks=new Map(Object.entries({
  absent:'「我的中心」当前列表没有匹配的有效预约。',
  session:'无法确认「我的中心」的登录状态。',
  ambiguous:'「我的中心」有多条可能匹配的记录。',
  status:'「我的中心」有匹配的座位和时段，但无法确认当前状态有效。',
}))
function reservationReply(result:Result) {
  if(result.state==='blocked' && result.stage==='seat')return '座位被遮挡或无法点击，未提交预约。'
  if(result.state==='unknown')return (progress.get(result.stage??'')??'预约结果尚未核实。')+
    (checks.get(result.reason??'')??'未能读取「我的中心」的预约列表。')+'没有重复提交。'
  return Object.hasOwn(messages,result.state)?messages[result.state]:uncertain
}
export async function booking(text:string, kind:'book'|'preference', options:CompanionTurnOptions, channel='main') {
  const initial = policy()
  const check=()=>{
    options.signal?.throwIfAborted()
    if (JSON.stringify(policy())!==JSON.stringify(initial)) throw Error('授权已变化')
  }
  if(kind==='preference'){
    if(!initial.canRemember || !initial.canWrite) return '请先允许伙伴使用记忆和提出写入操作。'
    if(text.length>240 || /(?:密码|验证码|令牌|token|https?:|账号|学号|\d{8})/iu.test(text)) return '请只告诉我座位偏好，不需要提供账号或凭据。'
    if (/不要|别选|不喜欢|不想|避开|排除/u.test(text)) return '请告诉我想要的分馆、楼层或座位号，我会据此排序。'
    if(!venueFor(text) && !location(text).floor && !preferences.some(([hint])=>text.includes(hint))) return '请告诉我偏好的分馆、楼层或座位号。'
    const content=text.trim()
    const ok=await options.requestPermission?.({
      call:{name:'memory.save',id:crypto.randomUUID(),arguments:{content}},
      tool:{name:'memory.save',description:'记住座位偏好',capability:'create',scope:'memory',risk:'medium',inputSchema:{type:'object',properties:{}}},
    })
    check()
    if (!ok) return '没有保存这条偏好。'
    return useLibraryStore.getState().addCompanionMemory(content,'manual','图书馆座位偏好')
      ? '记住了。以后预约座位会优先参考这条偏好，临时指定的要求优先。' : '未能保存偏好。'
  }
  const origin=librarySeatOrigin, browser=initial.browser
  if(!browser?.enabled || !browser.sites.includes(origin)) return '请先在浏览器设置添加 seat.lib.tsinghua.edu.cn，并开启页面导航与检索。'
  const task={localWorkflow:'booking' as const,objective:'page' as const,origins:[origin],candidates:[origin],interactionAllowed:browser.interactionSites?.includes(origin)}
  if(!seatAuthorization(task) || !initial.canWrite) return '请先允许座位系统的页面导航与检索，并开启伙伴写入权限。'
  const plan=planBooking(text,initial.memory)
  if(typeof plan==='string' || plan.awaiting==='floor') {
    const awaiting=typeof plan==='string'?undefined:plan.awaiting
    rememberBrowserTurn(task,useLibraryStore.getState().data.companion,channel,text,'booking',awaiting)
    return typeof plan==='string'?plan:plan.question
  }
  const session=localSession(text,task,options)
  const {areaName,...request}=plan
  const preview:Result=await libraryPreview(session,plan.venue,options,
    ()=>session.observe(()=>session.request<Result>({kind:'seats',...request})),check)
  if(preview.state==='login') return session.login(preview.reason)
  if(preview.state==='blocked') return seatInterruption(preview)
  const matchesArea=(!areaName || preview.areaName===areaName) &&
    (preview.areaName===undefined || namedSeatAreas.some(item=>item.venue===plan.venue && item.floor===plan.floor &&
      item.name===preview.areaName && item.zone===preview.zone))
  if(preview.state!=='preview' || !preview.ticket || !preview.code || !preview.zone || !preview.time ||
      !/^F\d[A-Z]\d{2,4}$/u.test(preview.code) || !preview.code.startsWith('F'+plan.floor+preview.zone) ||
      plan.zone && preview.zone!==plan.zone || !matchesArea || !/^[A-Z]$/u.test(preview.zone) ||
      !/^\d\d:\d\d–\d\d:\d\d$/u.test(preview.time)) {
    if(preview.state==='preview' && preview.ticket)
      await session.request({kind:'discard',ticket:preview.ticket}).catch(()=>undefined)
    return (messages[preview.state]??'暂时无法核实座位。')+' 没有提交新预约。'
  }
  const venue=venueFor(text)??venueFor(initial.memory)!
  const subject=venue.name+' '+plan.floor+' 楼 '+(preview.areaName??preview.zone+' 区')+' · '+preview.code
  const slot=plan.day+' '+preview.time
  const unmet:string[]=preferences.filter(([,key])=>plan.preferences.includes(key)&&!preview.matches?.includes(key)).map(([label])=>label)
  if(plan.seats.length && !plan.seats.includes(preview.code)) unmet.push('指定座号')
  const detail=slot+(unmet.length?' · 未核实或未满足 '+unmet.join('、'):'')
  let requested=false
  try {
    check()
    if (unmet.length && /必须|只要|只选|只订|只能/u.test(text)) return '无法满足或核实指定条件（'+unmet.join('、')+'），没有提交预约。'
    const approved=await options.requestPermission?.({
      call:{id:crypto.randomUUID(),name:'browser.reserve_seat',arguments:{subject,detail}},
      tool:{name:'browser.reserve_seat',description:'确认本次座位预约',capability:'create',scope:'web',risk:'high',inputSchema:{type:'object',properties:{}}},
    })
    check()
    if(!approved) return '没有提交预约。'
    requested=true
    const result=await session.request<Result>({kind:'reserve',ticket:preview.ticket,confirmed:true})
    if(result.state==='verified' && result.source==='center' && result.day===plan.day && result.code===preview.code && result.time===preview.time)
      return '「我的中心」已核实，已预约 '+subject+'，'+slot+'。'
    return reservationReply(result)
  } catch(error) {
    if(requested && (error as {browserCode?:string})?.browserCode==='BROWSER_STALE')
      return '预约预览已失效，没有重复提交。请重新选择座位。'
    if(requested) return uncertain
    throw error
  } finally {
    if(!requested) await session.request({kind:'discard',ticket:preview.ticket}).catch(()=>undefined)
  }
}
