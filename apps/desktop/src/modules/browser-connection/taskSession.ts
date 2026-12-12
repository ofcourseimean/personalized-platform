import type { CompanionData } from '../../domain/models'
import { bindBrowserSite,browserObjective,requestsAttachment,type BrowserTaskGoal } from './taskGoal'
import { normalizeSiteName, siteDirectory, type BrowserSiteCardData } from './siteDirectory'
import { websiteRole } from './siteProfile'

const siteAliases: Record<string,string[]> = {
  'https://mail.qq.com':['QQ邮箱','腾讯邮箱'],
  'https://outlook.live.com':['Outlook','微软邮箱'],
  'https://live.bilibili.com':['直播首页','直播广场','直播区'],
  'https://t.bilibili.com':['动态','动态页','B站动态'],
  'https://www.bilibili.com':['B站主页','B站首页'],
}

type Pending={goal:string;origin?:string;choices?:string[];signature:string;expires:number}
const pending=new Map<string,Pending>()
const timers=new Map<string,ReturnType<typeof setTimeout>>()
const signature=(companion:CompanionData)=>JSON.stringify([companion.browser,companion.provider,companion.permissions.fullAccess,companion.permissions.internet])
/** Only local task slots. No page/result text, credentials or tab IDs. */
export function prepareBrowserTurn(message:string,companion:CompanionData,channel='main'){
  const previous=pending.get(channel),current=signature(companion)
  const currentObjective=previous?browserObjective(message,companion.name):undefined
  forgetBrowserTurn(channel)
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
      return { message: previous.goal, resolvedFromClarification: true, chosenTask: bindBrowserSite(previous.goal, companion, chosen[0]) }
    }
  }
  const attachmentDetail=previous&&requestsAttachment(previous.goal)&&/^(?:课程(?:是|叫|[:：])|资料(?:是|叫|[:：])|就选|我说的是|去找的是)/u.test(message.trim())
  const followup=attachmentDetail||/^(?:继续|再查(?:一下)?|重试|就是|也就是|这个|那个|用这个|查这个|https?:\/\/)/u.test(message.trim())
  if(!previous||previous.expires<=Date.now()||previous.signature!==current||!followup||currentObjective&&!attachmentDetail&&!/^(?:就是|也就是|这个|那个|用这个|查这个|继续|重试)/u.test(message.trim()))return {message,resolvedFromClarification:false}
  const cue=currentObjective&&!attachmentDetail&&!requestsAttachment(previous.goal)&&!/^(?:就是|也就是|用这个|查这个|https?:\/\/)/u.test(message.trim())?message:previous.goal
  const explicit=/https?:\/\//u.test(message)
  const effective=`${cue}，${message}${!explicit&&previous.origin?` ${previous.origin}`:''}`
  return {message:effective,resolvedFromClarification:explicit}
}
export function rememberBrowserTurn(task:BrowserTaskGoal|undefined,companion:CompanionData,channel='main',goal=''){
  if(!task||/密码|password|Bearer\s|token\s*[:=]/iu.test(goal))return
  if(pending.size>=4&&!pending.has(channel))pending.delete(pending.keys().next().value!)
  // Replace the old URL on clarification; mail and mails are not aliases.
  const safeGoal=goal.replace(/https?:\/\/[^\s，。；;]+/gu,'').trim().slice(0,800)||'读取我的授权网站页面'
  forgetBrowserTurn(channel)
  pending.set(channel,{goal:safeGoal,origin:task.origins.length===1?task.origins[0]:undefined,...(task.siteChoice?{choices:task.candidates}:{}),signature:signature(companion),expires:Date.now()+300000})
  timers.set(channel,setTimeout(()=>forgetBrowserTurn(channel),300000))
}
export function forgetBrowserTurn(channel='main'){pending.delete(channel);clearTimeout(timers.get(channel));timers.delete(channel)}
