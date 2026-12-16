import type { CompanionData } from '../../../domain/models'
import { resolveBrowserTask, type BrowserTaskGoal } from '../../browser-connection/taskGoal'
import { siteDirectory } from '../../browser-connection/siteDirectory'
import { websiteRole } from '../../browser-connection/siteProfile'
import { explicitBrowserTargets } from '../../browser-connection/targets'

// Only called after a browser decision. Old clients can omit the objective.
// The task resolver binds destinations and still enforces exact URLs and grants.
export function modelBrowserTask(message:string, companion:CompanionData, objective?:BrowserTaskGoal['objective'],creator?:string) {
  const task=resolveBrowserTask(message,companion,objective,creator)
  if(task||objective)return task
  return resolveBrowserTask(message,companion, /邮箱|邮件|收件箱|inbox|email/iu.test(message)?'mail':'page')
}

// A request for clarification can only produce choices, never a browser action.
export function askForSite(message:string, companion:CompanionData):BrowserTaskGoal|undefined {
  const browser=companion.browser
  const target=explicitBrowserTargets(message)
  if(!browser?.enabled || target.sites.length || target.invalid)return
  const mail=/邮箱|邮件|收件箱|inbox|email/iu.test(message)
  const directory=siteDirectory(browser)
  const cards=browser.sites.map(origin=>directory.find(card=>card.origin===origin)??{
    origin,label:new URL(origin).hostname,role:websiteRole(origin,browser.profiles?.find(p=>p.origin===origin)),
  }).filter(card=>!mail||card.role==='mail')
  if(!cards.length)return
  const labels=cards.slice(0,5).map(card=>'「'+card.label+'」').join('、')
  return {objective:mail?'mail':'page',origins:[],candidates:cards.map(card=>card.origin),siteChoice:true,
    clarification:'你想用哪个'+(mail?'邮箱':'网站')+'继续查询？可回复'+labels+'。'}
}
