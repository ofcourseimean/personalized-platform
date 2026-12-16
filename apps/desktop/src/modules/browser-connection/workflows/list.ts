import { observationLoop } from './observe'
import type { LocalSession } from './local'
import { position } from './requests'
import { browserInterruptionMessages } from '../taskInterruption'

export type Item = { folder?:'inbox'|'other'; title:string; sender:string; stamp:string; excerpt:string; unread:boolean; knownRead?:boolean; mail?:boolean }
type Snapshot = { tabId:number; data:unknown }
type Control = { name:string; operation:'navigate'|'invoke'; id:string }
type Page = { truncated?:boolean; title?:string; tabId?:number; observationId:string; loginState?:string; text:string; loading:boolean; controls?:Control[]; url:string }
export function validPage(data:unknown,origin:string,tabId:number): data is Page {
  const page=data as Page | undefined
  if (!page?.observationId || page.loading || page.loginState && page.loginState!=='continued' ||
    typeof page.text!=='string' || page.tabId!==undefined && page.tabId!==tabId) return false
  try { return new URL(page.url).origin===origin } catch { return false }
}
export const safe = (s:string) => s.replace(/[\r\n]/gu,' ').replace(/[\\*_~<>[\]#\x60]/gu,'').replace(/https?:\/\/\S+/giu,'[链接]').trim().slice(0,220)
export function mailItem(row:Item) {
  // Unread describes a state, not the kind of row. Never promote an
  // arbitrary excerpt, number or folder name to a subject.
  if (row.mail === false || (!row.sender && !row.title)) return false
  const label = (row.title || row.sender).normalize('NFKC').replace(/[\s·(),:+]/gu,'')
  return !/^(?:\d+(?:封)?)?(?:收件箱|未读(?:邮件)?|inbox|unread)?(?:\d+(?:封)?)?$/iu.test(label)
}
function plainRows(page: Page, mail:boolean): Item[] {
  return page.text.split('\n').flatMap(text => {
    const match=/^(?:\[未读\]|未读[：:\s]|unread[:\s])\s*(.{3,180})$/iu.exec(text)
    if (!match || /^\d+\s*封|^(?:邮件|消息)?\s*\d+$/u.test(match[1])) return []
    if (!mail) return [{title:'',sender:'',stamp:'',excerpt:match[1],unread:true}]
    // Require independent labels on the same line. Do not join different
    // text nodes (for example a sidebar counter and the next message).
    const fields = /^(?:发件人|寄件人|from|sender)\s*[:：]\s*(.{1,80}?)\s*[ ·|,，]\s*(?:主题|邮件主题|subject)\s*[:：]\s*(.+)$/iu.exec(match[1])
    if (!fields || /(?:正文|摘要|body|snippet)\s*[:：]/iu.test(fields[2])) return []
    return [{title:fields[2].trim(),sender:fields[1].trim(),stamp:'',excerpt:'',unread:true}]
  })
}
export async function queryList(session:LocalSession, goal:string, mail:boolean, snapshotOnly?:Snapshot):Promise<string | {reply:string}> {
  const {origin,read}=session
  const slice=session.task?.list
  const unread=mail && (slice?.unread ?? /未读/u.test(goal))
  const limit=!slice && /前([一二三四五六七八九十\d]+)封/u.exec(goal)
  const count=slice?.limit ?? (limit ? Math.min(10,position('第'+limit[1]+'封')) : /列出/.test(goal) ? 5 : 1)
  const index=(slice?.ordinal ?? position(goal))-1
  if(index<0 || index>35) {
    const reply='请指定当前列表中第 1 到 36 项。'
    return snapshotOnly ? {reply} : reply
  }
  const reply=unread ? '没能从列表核实第'+(index+1)+'封未读邮件的标题或发件人。未读总数不足以判断是哪一封。' : '页面里暂时没找到能核实的对应条目。'
  const observe=observationLoop(session,session.task,goal)
  const attempted=new Set<string>()
  let awaitingPage=false
  let filtered=false
  const line=(row:Item)=>[...new Set([row.sender,row.title || (!mail ? row.excerpt : ''),row.stamp].filter(Boolean).map(safe))].join(' · ')
  const rows=async(page:Page,tabId:number)=>{
    const current = (await session.request<{rows:Item[]}>({kind:'rows',origin,tabId,observationId:page.observationId})).rows
    const candidates=mail ? current.filter(row=>row.folder!=='other' && mailItem(row)) : current
    const list=candidates.length ? candidates : plainRows(page,mail).filter(row=>!mail || mailItem(row))
    const onlyUnread=/^(?:仅看未读[（(]已选[）)]|当前筛选[：:]未读)$/mu.test(page.text) || filtered && /^未读列表$/mu.test(page.text)
    const items=list.filter(row=> (!unread || !row.knownRead && (row.unread || onlyUnread && row.title && row.sender)) && line(row))
    if(!items.length && unread && /^(?:暂无未读邮件|没有未读邮件|0\s*封未读邮件)[。！!]?$/mu.test(page.text)) return 'empty'
    return items[index] ? items.slice(index,index+count) : undefined
  }
  const recheck=async(tabId:number)=>{
    if(!snapshotOnly) return observe()
    const result=await read({kind:'observe',origin,tabId})
    session.guard()
    return result.verified && result.origin===origin ? {tabId,data:result.data} : undefined
  }
  for(let step=0; step<(snapshotOnly ? 1 : 7);step++)try {
    const local=snapshotOnly ? undefined : await observe()
    if(typeof local==='string')return local
    const snapshot=snapshotOnly ?? local
    if(!snapshot || !validPage(snapshot.data,origin,snapshot.tabId)) return snapshotOnly ? {reply} : browserInterruptionMessages.page_changed
    const {tabId,data:page}=snapshot
    const items=await rows(page,tabId)
    awaitingPage=false
    if(items){
      const fresh=await recheck(tabId)
      if(typeof fresh==='string')return fresh
      if(!fresh || fresh.tabId!==tabId || !validPage(fresh.data,origin,tabId) || fresh.data.url!==page.url ||
        fresh.data.observationId===page.observationId || JSON.stringify(await rows(fresh.data,tabId))!==JSON.stringify(items)) continue
      if(items==='empty') return '当前页面显示没有未读邮件。'
      const label=mail ? '封'+(unread?'未读邮件':'邮件') : '项'
      return items.map((item,i)=>'第'+(i+index+1)+label+'是 '+line(item)).join('\n\n')
    }
    if(!local || !mail || !session.task.interactionAllowed || step===6) break
    const controls=(page.controls??[]).filter(c=>['invoke','navigate'].includes(c.operation))
    const inbox=/^(?:\d+)?(?:收件箱|inbox)\d*$/iu
    const patterns=unread ? [/^(?:只看|仅看)?(?:\d+封?)?(?:未读(?:邮件)?|unread)(?:\d+封?)?$/iu,inbox] : [inbox]
    const key=patterns.findIndex((pattern,i)=>!attempted.has(pattern.source) && !(filtered && i===1) &&
      controls.some(c=>pattern.test(c.name.replace(/[\s()（）]/gu,''))))
    if(key<0) {
      if (!attempted.size) break
      // A filter can update a virtual list after the loading indicator clears.
      await new Promise(resolve=>setTimeout(resolve,350))
      continue
    }
    const pattern=patterns[key],control=controls.find(c=>pattern.test(c.name.replace(/[\s()（）]/gu,'')))!
    attempted.add(pattern.source)
    try {
      const result=await read({kind:'act',origin,tabId,interaction:{operation:control.operation,observationId:page.observationId,elementId:control.id}})
      const data=result.data as { nextTabId?:number;actionStatus:string } | undefined
      if(result.verified && data?.actionStatus==='stale' && session.recovery.refresh()){attempted.delete(pattern.source);continue}
      if(!result.verified || data?.actionStatus!=='dispatched') return browserInterruptionMessages.unknown_action
      awaitingPage=true
      local.move(data.nextTabId??tabId)
      filtered=unread && key===0
    } catch(error) {
      if((error as {browserCode?:string})?.browserCode==='BROWSER_ACTION_UNKNOWN') return browserInterruptionMessages.unknown_action
      if((error as {browserCode?:string}).browserCode!=='BROWSER_STALE') throw error
      attempted.delete(pattern.source)
      throw error
    }
  } catch(error) {
    const code=(error as {browserCode?:string})?.browserCode
    if(snapshotOnly) {
      if(['BROWSER_STALE','BROWSER_TAB_CHANGED','BROWSER_PAGE_PENDING','BROWSER_MANAGED_LOGIN','BROWSER_LOGIN'].includes(code??''))return {reply}
      throw error
    }
    if(!await session.recovery.retryObservation(code))throw error
  }
  // Only hand an unresolved goal back after a fresh observation. No page
  // text, rows, references or controls leave this local query.
  return awaitingPage ? browserInterruptionMessages.unknown_action : {reply}
}
