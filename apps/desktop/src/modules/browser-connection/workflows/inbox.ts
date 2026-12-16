import { observationLoop } from './observe'
import { mailItem, safe, validPage, type Item } from './list'
import { beijingDay, receivedDay, type InboxQuery } from './mailDate'
import type { LocalSession } from './local'

const normalize=(s:string)=>s.normalize('NFKC').toLowerCase()
const matches=(value:string,term?:string)=>!term || !!value && normalize(value).includes(normalize(term))

type InboxPage={title?:string;text:string;url:string;truncated?:boolean}
function isInbox(page:InboxPage, rows:Item[]) {
  const title=page.title??''
  return !rows.some(row=>row.folder==='other') && !/已发送|发件箱|草稿箱|垃圾邮件|已删除|搜索结果/u.test(title) &&
      (rows.length>0 && rows.every(row=>row.folder==='inbox') || /^(收件箱|inbox)(?:$|[\s(（-])/iu.test(title) ||
       /^当前文件夹[：:]\s*(收件箱|inbox)\s*$/imu.test(page.text) || /(?:^|[/#])inbox(?:[/?#]|$)/iu.test(new URL(page.url).pathname+new URL(page.url).hash))
}

function reportedSize(page:InboxPage) {
  if(page.truncated)return
  if(/^收件箱(?:为空|暂无邮件)[。！]?$/mu.test(page.text))return 0
  const total=/^收件箱[：:，,\s]*共\s*(\d+)\s*封(?:邮件)?\s*$/mu.exec(page.text)
  if(total)return Number(total[1])
}

function format(query:InboxQuery, rows:Item[], complete:boolean) {
  const date=query.start===query.end?query.start:query.start+' 至 '+query.end
  const label=(query.sender||query.subject?'符合条件的':'')+(query.unread?'未读':'')+'邮件'
  if(!rows.length)return complete ? date+' 的收件箱里没有'+label+'。'
    :'在能核实收件日期的列表里没找到 '+date+' 的'+label+'，还不能确定当天是否收到。'
  const item=(row:Item)=>[row.sender,row.title,row.stamp].filter(Boolean).map(safe).join(' · ')
  if(query.answer==='exists')return '有，'+date+' 收到了'+(query.unread||query.sender||query.subject?label:'邮件')+'。'
  if(query.answer==='count')return date+' 收到了'+(complete?'':'至少 ')+rows.length+' 封'+label+'。'
  if(query.ordinal && query.limit && query.limit>1){
    const start=query.ordinal-1
    const selected=rows.slice(start,start+query.limit)
    if(selected.length)return date+' 核实到的'+label+'如下。\n\n'+selected.map((row,i)=>'第'+(start+i+1)+'封 '+item(row)).join('\n\n')
  }
  if(query.ordinal)return rows[query.ordinal-1] ? date+' 第'+query.ordinal+'封'+label+'是 '+item(rows[query.ordinal-1]) : '没能核实 '+date+' 的第'+query.ordinal+'封'+label+'。'
  return date+' 核实到的'+label+'如下。\n\n'+rows.slice(0,10).map(item).join('\n\n')
}

// Page rows and date comparisons stay local. Only use a current, confirmed
// inbox. Missing timestamps or a partial list cannot establish absence.
export async function queryInbox(session:LocalSession,goal:string,query:InboxQuery) {
  const {origin,task}=session
  const observe=observationLoop(session,task,goal)
  const now=Date.now()
  const seen=new Set<string>(), found:Item[]=[]
  let entered=false
  const readRows=async(tabId:number,observationId:string)=>{
    const result=await session.request<{rows:Item[]}>({kind:'rows',origin,tabId,observationId})
    session.guard()
    return result.rows.filter(mailItem)
  }
  for(let step=0;step<7;step++)try{
    const snapshot=await observe()
    if(typeof snapshot==='string')return snapshot
    if(!validPage(snapshot.data,origin,snapshot.tabId))break
    const {tabId}=snapshot
    let page=snapshot.data
    const rows=await readRows(tabId,page.observationId)
    const inInbox=isInbox(page,rows)
    if(inInbox){
      const fresh=await observe()
      if(typeof fresh==='string')return fresh
      if(fresh.tabId!==tabId||!validPage(fresh.data,origin,tabId)||fresh.data.url!==page.url||
        fresh.data.observationId===page.observationId||reportedSize(fresh.data)!==reportedSize(page))continue
      const confirmed=await readRows(tabId,fresh.data.observationId)
      if(!isInbox(fresh.data,confirmed)||JSON.stringify(rows)!==JSON.stringify(confirmed))continue
      if(beijingDay(Date.now())!==beijingDay(now))return '刚过午夜，邮件日期显示可能已变化，请再查一次。'
      const signature=JSON.stringify(rows)
      if(seen.has(signature)) {
        // A successful dispatch can precede a virtual list update.
        if(!session.recovery.wait())break
        await new Promise(resolve=>setTimeout(resolve,300))
        continue
      }
      seen.add(signature)
      const dates=rows.map(row=>receivedDay(row.stamp||'',now))
      const previous=found.slice()
      for(const [i,row] of rows.entries()){
        const day=dates[i]
        if(!day || day<query.start || day>query.end || query.unread && (!row.unread||row.knownRead) ||
          !matches(row.sender,query.sender)||!matches(row.title,query.subject))continue
        if(!previous.some(item=>item.sender===row.sender && item.title===row.title && item.stamp===row.stamp))found.push(row)
      }
      const complete=seen.size===1 && reportedSize(page)===rows.length && dates.every(Boolean) &&
        rows.every(row=>(!query.unread||row.unread||row.knownRead)&&(!query.sender||row.sender)&&(!query.subject||row.title))
      if(complete || found.length && query.answer==='exists' || query.ordinal && found.length>=query.ordinal+(query.limit??1)-1)return format(query,found,complete)
      // The second observation invalidated the earlier control IDs.
      page=fresh.data
    }
    if(!task.interactionAllowed || step===6 || !inInbox && entered)break
    const pattern=inInbox ? /^(?:下一页|next(?:page)?)$/iu : /^(?:\d+)?(?:收件箱|inbox)\d*$/iu
    const controls=(page.controls??[]).filter(c=>['navigate','invoke'].includes(c.operation)&&pattern.test(c.name.replace(/[\s()（）]/gu,'')))
    if(controls.length!==1)break
    const control=controls[0]
    const result=await session.read({kind:'act',origin,tabId,interaction:{operation:control.operation,elementId:control.id,observationId:page.observationId}})
    session.guard()
    const receipt=result.data as {actionStatus?:string;nextTabId?:number}|undefined
    if(!result.verified || receipt?.actionStatus!=='dispatched')break
    entered=true
    if(receipt.nextTabId)snapshot.move(receipt.nextTabId)
  }catch(error){
    const code=(error as {browserCode?:string}).browserCode
    if(code==='BROWSER_NO_PROGRESS'||code==='BROWSER_BUDGET')break
    if(!await session.recovery.retryObservation(code))throw error
  }
  return seen.size?format(query,found,false):'没能核实收件箱列表，暂时无法判断这段时间有没有收到邮件。'
}
