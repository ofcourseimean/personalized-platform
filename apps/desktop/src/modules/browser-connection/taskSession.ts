import { namedSeatAreas } from '../../../browser-runtime/seat-areas.mjs'
import type { ListFollowup } from './workflows/listSelection'
import { bindPrevious, listFollowup, position } from './workflows/requests'
import type { CompanionData } from '../../domain/models'
import { bindBrowserSite,browserObjective,conflictsWithSite,requestsAttachment,type BrowserTaskGoal } from './taskGoal'
import { normalizeSiteName, siteDirectory, type BrowserSiteCardData } from './siteDirectory'
import { websiteRole } from './siteProfile'

const siteAliases: Record<string,string[]> = {
  'https://mail.qq.com':['QQ邮箱','腾讯邮箱'],
  'https://outlook.live.com':['Outlook','微软邮箱'],
  'https://live.bilibili.com':['直播首页','直播广场','直播区'],
  'https://t.bilibili.com':['动态','动态页','B站动态'],
  'https://www.bilibili.com':['B站主页','B站首页'],
}

type Pending={goal:string;summary?:BrowserTaskGoal['summary'];list?:BrowserTaskGoal['list'];inbox?:BrowserTaskGoal['inbox'];kind?:'booking'|'mail'|'page';awaiting?:'floor';origin?:string;choices?:string[];signature:string;expires:number}
const pending=new Map<string,Pending>()
const timers=new Map<string,ReturnType<typeof setTimeout>>()
const signature=(companion:CompanionData)=>JSON.stringify([companion.browser,companion.provider,companion.permissions.fullAccess,companion.permissions.internet])
export function browserContext(companion:CompanionData,channel:string) {
  const state=pending.get(channel)
  if(!state)return
  if(state.expires<=Date.now() || state.signature!==signature(companion)){
    forgetBrowserTurn(channel)
    return
  }
  return {kind:state.kind??'page',awaiting:state.awaiting,choices:state.choices?.length??0, bound:!!state.origin,
    ordinal:state.inbox?.ordinal??state.list?.ordinal, dated:state.inbox?true:undefined,
    topic:state.kind==='mail' ? ((state.inbox?.unread??state.list?.unread??(!!state.summary||/未读/u.test(state.goal)))?'未读邮件':'邮箱查询') : undefined}
}

/** Only local task slots. No page/result text, credentials or tab IDs. */
export function prepareBrowserTurn(message:string,companion:CompanionData,channel='main', mode:'local'|'continue'|'choice'='local',proposal?:{list?:ListFollowup;repeat?:true}){
  const previous=pending.get(channel),current=signature(companion)
  const currentObjective=mode==='local'&&previous?browserObjective(message,companion.name):undefined
  if (!browserContext(companion,channel))return {message,resolvedFromClarification:false}
  if(mode==='continue' && previous?.origin && conflictsWithSite(message,previous.origin,companion))
    return {message,resolvedFromClarification:false}
  if (mode!=='choice' && previous?.origin && previous.expires>Date.now() && previous.signature===current &&
      companion.browser?.sites.includes(previous.origin)) {
    const detail=message.trim()
    // Older providers can return a bare continuation. Recover an explicit
    // ordinal only inside a previously bound, dated mailbox query.
    const listRequest=proposal?.list??(mode==='continue' && previous.inbox && listFollowup(detail) && !detail.includes('内容')
      ? {ordinal:position(detail,previous.inbox.ordinal),limit:1,unread:detail.includes('未读')?true:undefined} : undefined)
    if(listRequest || proposal?.repeat){
      const none={message,resolvedFromClarification:false}
      if(previous.kind==='booking'||requestsAttachment(previous.goal)||/密码|切换|换账号|登录|删除|下载|发给|取消|不要|转发|标记/u.test(detail))return none
      const task=bindPrevious(previous.goal,companion,previous.origin)
      if(!task || task.origins.length!==1 || task.origins[0]!==previous.origin ||
          task.downloadAllowed||task.intent==='review_form'||task.publicSearch||task.creator)return none
      if(proposal?.repeat)return {message:previous.goal,resolvedFromClarification:false,chosenTask:{...task,summary:previous.summary,inbox:previous.inbox,list:previous.list}}
      if(task.objective!=='mail'||!listRequest)return none
      const {ordinal,limit,unread}=listRequest
      const last=previous.inbox?.ordinal??previous.list?.ordinal
      if(typeof ordinal!=='number' && !last)return none
      const start=typeof ordinal==='number'?ordinal:(last??0)+(ordinal==='next'?(previous.inbox?.limit??previous.list?.limit??1):-1)
      if(start<1||start>36)return none
      const list={ordinal:start,limit,unread:unread??previous.inbox?.unread??previous.list?.unread??(!!previous.summary||/未读/u.test(previous.goal))}
      const inbox=previous.inbox?{...previous.inbox,answer:'list' as const,...list}:undefined
      return {message:detail,resolvedFromClarification:false,chosenTask:{...task,list,inbox}}
    }
    if(previous.kind==='booking' && (mode==='continue'||namedSeatAreas.some(area=>detail===area.name)||/^(?:今天|明天|[A-Z]区|[一二三四五六七八九\d][楼层]|F\d|文科|北馆|西馆|法律|金融|美术|[上下]午|\d{1,2}[:点])/iu.test(detail))
      && !/https?:|密码|登录|取消|删除|发给|换账号|不要|不用|如果|假如|解释|如何|怎么/u.test(detail) && detail.length<=45) {
      return {message:previous.goal+'，'+detail,resolvedFromClarification:false,booking:true}
    }
    if (mode==='local' && (previous.kind==='mail'||previous.kind==='page') && listFollowup(detail) &&
        (previous.kind==='mail' || /通知|公告|列表|表格/u.test(previous.goal))) {
      const n=position(detail,previous.inbox?.ordinal??position(previous.goal))
      const label=previous.kind==='mail' ? '封'+(/未读/u.test(previous.goal+detail)?'未读':'')+'邮件' :
        '条'+(previous.goal.match(/通知|公告|列表|表格/u)?.[0]??'列表')
      const next='查看第'+Math.max(1,n)+label+(/内容/u.test(detail)?'的内容':'')
      const chosenTask=bindPrevious(next,companion,previous.origin)
      if(chosenTask?.origins.length===1 && chosenTask.origins[0]===previous.origin)
        return {message:next,resolvedFromClarification:false,chosenTask:previous.inbox && !/内容/u.test(detail)?
          {...chosenTask,inbox:{...previous.inbox,answer:'list' as const,unread:previous.inbox.unread||detail.includes('未读'),ordinal:Math.max(1,n)}}:chosenTask}
    }
  }
  if (previous?.choices && companion.browser && previous.expires > Date.now() && previous.signature === current) {
    const name = normalizeSiteName(message.replace(/^(?:就用|就是|使用|选择|用|选|去)\s*/u, '').replace(/[。！!？?]+$/u, ''))
      .replace(/^[「『“"\x60]+|[」』”"\x60]+$/gu,'')
    const directory = siteDirectory(companion.browser)
    const chosen = previous.choices.map<BrowserSiteCardData>(origin => {
      const host = new URL(origin).hostname
      const profile = companion.browser?.profiles?.find(item => item.origin === origin)
      return directory.find(card => card.origin === origin) ?? { origin, label:host, role:websiteRole(origin,profile), purpose:'', abilities:[] }
    }).filter(card => [card.label, card.origin, `${card.origin}/`, new URL(card.origin).hostname, ...(card.aliases ?? []), ...(siteAliases[card.origin] ?? [])]
      .some(label => normalizeSiteName(label) === name))
    if (chosen.length === 1) {
      const task=bindBrowserSite(previous.goal,companion,chosen[0])
      return {message:previous.goal,resolvedFromClarification:true,chosenTask:task.objective==='mail'?{...task,summary:previous.summary,inbox:previous.inbox,list:previous.list}:task}
    }
  }
  if(mode==='choice' || mode==='continue' && previous?.choices)
    return {message,resolvedFromClarification:false}
  if(mode==='continue' && previous?.origin && previous.kind==='mail' &&
      !/https?:|密码|切换|换账号|发给|登录|删除|下载|取消|不要|转发|标记/u.test(message)){
    const chosenTask=bindPrevious(previous.goal,companion,previous.origin)
    if(chosenTask?.origins[0]===previous.origin && !chosenTask.downloadAllowed){
      const next=/^(继续|重试|再查一下)[。！!？?]*$/u.test(message.trim())?previous.goal:message
      return {message:next,resolvedFromClarification:false,chosenTask:next===previous.goal&&previous.inbox?{...chosenTask,inbox:previous.inbox}:chosenTask}
    }
  }
  if(mode==='continue' && previous?.origin && previous.kind==='page' && !requestsAttachment(previous.goal)
    && !/https?:|密码|切换|换账号|登录|删除|下载|取消|不要|提交|转发|发给/u.test(message)){
    const task=bindPrevious(message,companion,previous.origin)
    if(task?.objective==='page' && task.origins.length===1 && task.origins[0]===previous.origin && !task.downloadAllowed)
      return {message,resolvedFromClarification:false,chosenTask:task}
  }
  const attachmentDetail=previous&&requestsAttachment(previous.goal)&&/^(?:课程(?:是|叫|[:：])|资料(?:是|叫|[:：])|就选|我说的是|去找的是)/u.test(message.trim())
  const followup=attachmentDetail||/^(?:继续|再查(?:一下)?|重试|就是|也就是|这个|那个|用这个|查这个|https?:\/\/)/u.test(message.trim())
  if(!previous||previous.expires<=Date.now()||previous.signature!==current||!followup||currentObjective&&!attachmentDetail&&!/^(?:就是|也就是|这个|那个|用这个|查这个|继续|重试)/u.test(message.trim()))return {message,resolvedFromClarification:false}
  const cue=currentObjective&&!attachmentDetail&&!requestsAttachment(previous.goal)&&!/^(?:就是|也就是|用这个|查这个|https?:\/\/)/u.test(message.trim())?message:previous.goal
  const explicit=/https?:\/\//u.test(message)
  const effective=`${cue}，${message}${!explicit&&previous.origin?` ${previous.origin}`:''}`
  return {message:effective,resolvedFromClarification:explicit}
}
export function rememberBrowserTurn(task:BrowserTaskGoal|undefined,companion:CompanionData,channel='main',goal='',kind?:'booking',awaiting?:Pending['awaiting']){
  if(!task||/密码|password|Bearer\s|token\s*[:=]/iu.test(goal))return
  if(pending.size>=4&&!pending.has(channel))pending.delete(pending.keys().next().value!)
  // Replace the old URL on clarification; mail and mails are not aliases.
  const safeGoal=goal.replace(/https?:\/\/[^\s，。；;]+/gu,'').trim().slice(0,800)||'读取我的授权网站页面'
  forgetBrowserTurn(channel)
  pending.set(channel,{summary:task.summary,list:task.list,inbox:task.inbox,awaiting,kind:kind??(task.objective==="mail"||task.objective==="page"?task.objective:undefined),goal:safeGoal,origin:task.origins.length===1?task.origins[0]:undefined,...(task.siteChoice?{choices:task.candidates}:{}),signature:signature(companion),expires:Date.now()+300000})
  timers.set(channel,setTimeout(()=>forgetBrowserTurn(channel),300000))
}
export function forgetBrowserTurn(channel='main'){pending.delete(channel);clearTimeout(timers.get(channel));timers.delete(channel)}

export function clearBrowserSessions() {
  for (const key of pending.keys()) forgetBrowserTurn(key)
}
