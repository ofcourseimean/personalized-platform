import type { LocalSession } from './local'
import { observationLoop } from './observe'
import { validPage } from './list'

// Only use explicit mailbox counters. A visible page of rows, an inbox size,
// an approximate counter or competing counts cannot establish a total.
export function currentUnreadCount(raw:string):number|undefined {
  const text=raw.normalize('NFKC').replace(/[\t \u00a0]+/gu,' ')
  if(/\d\+\s*封\s*未读邮件|未读邮件\s*[:(]?\s*\d+\+/u.test(text))return
  const counts=new Set<number>()
  for(const match of text.matchAll(/(?:^|[\n:，,。;|·(]) *(?:(?:您|你)?(?:当前|目前)?(?:共有|有|还有|现有)\s*)?(\d{1,6})\s*封\s*未读邮件(?=$|[\s，,。;|·)！!])/gu))
    counts.add(Number(match[1]))
  for(const match of text.matchAll(/(?:^|[\n|·]) *(?:未读(?:邮件)?|unread(?: mail)?)\s*(?:\(\s*(\d{1,6})\s*\)|[:\s]\s*(\d{1,6})\s*(?:封)?)(?= *($|[\n|·]))/giu))
    counts.add(Number(match[1]??match[2]))
  if(/^(?:暂无|没有)未读邮件[。!！]?$/mu.test(text))counts.add(0)
  return counts.size===1 ? [...counts][0] : undefined
}

export async function queryUnreadTotal(session:LocalSession,goal:string) {
  const observe=observationLoop(session,session.task,goal)
  let unsupported=true
  let last:{tab:number;url:string;revision:string;count:number}|undefined
  // Returning from login can precede the mailbox shell and its async counters.
  // Keep a bounded settling window without replaying the login or any action.
  let attempts=4
  for(let step=0;step<attempts;step++){
    if(step)await new Promise(resolve=>setTimeout(resolve,last || step<3 ? 250 : 500))
    session.guard()
    const snapshot=await observe()
    if(typeof snapshot==='string')return {reply:snapshot}
    const {tabId,data}=snapshot
    if(!validPage(data,session.origin,tabId)){unsupported=false;break}
    if(data.loginState==='continued')attempts=8
    const count=currentUnreadCount(data.text)
    if(count!==undefined && !last && step===attempts-1 && attempts<9)attempts++
    // A changing, approximate or conflicting counter is not an adapter
    // miss. Neither an error nor such a counter grants a second attempt.
    if(count!==undefined || data.truncated || /(?:\d+\+?\s*封\s*未读|(?:未读(?:邮件)?|unread)\s*[（(:：]?\s*\d+)/iu.test(data.text))
      unsupported=false
    if(count!==undefined && last?.count===count && last.tab===tabId &&
      last.url===data.url && last.revision!==data.observationId)
      return {reply:count===0?'目前没有未读邮件。':'目前有 '+count+' 封未读邮件。',verified:true}
    last=count===undefined?undefined:{tab:tabId,url:data.url,revision:data.observationId,count}
  }
  return {unsupported,reply:'邮箱页面没有显示可核实的未读总数，暂时无法确认有几封未读邮件。'}
}
