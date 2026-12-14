import { observationLoop } from './observe'
import type { LocalSession } from './local'
import { position } from './requests'

type Item = { title:string; sender:string; stamp:string; excerpt:string; unread:boolean }
type Control = { name:string; operation:'navigate'|'invoke'; id:string }
type Page = { observationId:string; loginState?:string; text:string; loading:boolean; controls?:Control[]; url:string }
const safe = (s:string) => s.replace(/[\r\n]/gu,' ').replace(/[\\*_~<>[\]#\x60]/gu,'').replace(/https?:\/\/\S+/giu,'[链接]').trim().slice(0,220)
function line(row:Item) {
  return [...new Set([row.sender,row.title||row.excerpt,row.stamp].filter(Boolean).map(safe))].join(' · ')
}
function plainRows(page: Page): Item[] {
  return page.text.split('\n').flatMap(text => {
    const match=/^(?:\[未读\]|未读[：:\s]|unread[:\s])\s*(.{3,180})$/iu.exec(text)
    return match && !/^\d+\s*封|^(?:邮件|消息)?\s*\d+$/u.test(match[1])
      ? [{title:'',sender:'',stamp:'',excerpt:match[1],unread:true}] : []
  })
}
export async function queryList(session:LocalSession, goal:string, mail:boolean) {
  const {origin,read}=session
  const unread=mail && /未读/u.test(goal)
  const limit=/前([一二三四五六七八九十\d]+)封/u.exec(goal)
  const count=limit ? Math.min(10,position('第'+limit[1]+'封')) : /列出/.test(goal) ? 5 : 1
  const index=position(goal)-1
  if(index<0 || index>35) return '请指定当前列表中第 1 到 36 项。'
  const observe=observationLoop(session,session.task,goal)
  const attempted=new Set<string>()
  let acted=false
  let filtered=false
  const rows=async(page:Page,tabId:number)=>{
    const current = (await session.request<{rows:Item[]}>({kind:'rows',origin,tabId,observationId:page.observationId})).rows
    const list=current.length ? current : plainRows(page)
    return list.filter(row=> (!mail || row.unread || Boolean(row.sender || row.stamp)) &&
      (!unread || row.unread || filtered && /^(?:未读列表|仅看未读[（(]已选[）)]|当前筛选[：:]未读)$/mu.test(page.text)
        && Boolean(row.title && row.sender)) && line(row))
  }
  for(let step=0; step<7;step++)try {
    const snapshot=await observe()
    if(typeof snapshot==='string')return snapshot
    const {tabId}=snapshot
    const page=snapshot.data as Page
    const items=await rows(page,tabId)
    if(items[index]){
      const chosen=items.slice(index,index+count).map(line)
      const fresh=await observe()
      if(typeof fresh==='string')return fresh
      const check=fresh.data as Page
      if(fresh.tabId!==tabId || check.url!==page.url ||
        JSON.stringify((await rows(check,tabId)).slice(index,index+count).map(line))!==JSON.stringify(chosen)) continue
      const label=mail ? '封'+(unread?'未读邮件':'邮件') : '项'
      return chosen.map((text,i)=>'第'+(i+index+1)+label+'是 '+text).join('\n\n')
    }
    if(!mail) break
    if(unread && /(?:暂无未读邮件|没有未读邮件|(?:^|\D)0\s*封未读邮件)/u.test(page.text)) return '当前页面显示没有未读邮件。'
    const controls=(page.controls??[]).filter(c=>['invoke','navigate'].includes(c.operation))
    const patterns=unread ? [/^(?:只看|仅看)?(?:\d+封)?未读(?:邮件)?(?:\d+封?)?$|^unread$/iu,/^收件箱\d*$|^inbox$/iu] : [/^收件箱\d*$|^inbox$/iu]
    const key=patterns.findIndex((pattern,i)=>!attempted.has(pattern.source) && !(filtered && i===1) &&
      controls.some(c=>pattern.test(c.name.replace(/[\s()（）]/gu,''))))
    if(key<0) {
      if (!attempted.size || step>=6) break
      // A filter can update a virtual list after the loading indicator clears.
      await new Promise(resolve=>setTimeout(resolve,350))
      continue
    }
    const pattern=patterns[key],control=controls.find(c=>pattern.test(c.name.replace(/[\s()（）]/gu,'')))!
    attempted.add(pattern.source)
    acted=true
    try {
      const result=await read({kind:'act',origin,tabId,interaction:{operation:control.operation,observationId:page.observationId,elementId:control.id}})
      const data=result.data as { nextTabId?:number;actionStatus:string }
      if(data.actionStatus==='stale' && session.recovery.refresh()){attempted.delete(pattern.source);continue}
      if(data.actionStatus!=='dispatched') break
      snapshot.move(data.nextTabId??tabId)
      filtered=unread && key===0
    } catch(error) {
      if((error as {browserCode?:string}).browserCode!=='BROWSER_STALE') throw error
      attempted.delete(pattern.source)
      throw error
    }
  } catch(error) {
    if(!await session.recovery.retryObservation((error as {browserCode?:string})?.browserCode))throw error
  }
  const reply=unread ? '没能从列表核实第'+(index+1)+'封未读邮件的标题或发件人。未读总数不足以判断是哪一封。' : '页面里暂时没找到能核实的对应条目。'
  return acted ? reply : {reply}
}
