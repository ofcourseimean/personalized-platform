import { areaFor, normalizedArea } from './seat-areas.mjs'
import { setTimeout as sleep } from 'node:timers/promises'
import { compact, onSite } from './seat-navigation.mjs'

export const success=/预约成功|预定成功|预订成功|已成功预约/
const rejection=/预约失败|预订失败|预定失败|座位已被|已被他人|预约冲突|超过预约|已达预约上限|不在预约时间|不可重复预约|已有有效预约/
const containers='dialog[open],[role=dialog],[role=alertdialog],.modal,.layui-layer,.sweet-alert,.ui-dialog,.weui-dialog,.art-dialog'
const controls='button,a,[role=button],input[type=button],input[type=submit]'

// The map and ticket identify the branch. Short dialogs may omit a repeated
// heading, but can never contradict it or change the seat, date or time.
export function matchesSelection(text,{code,day,time,venue,zone,floor,areaName}) {
  const normalized=normalizedArea(compact(text))
  if(!/预约|预订|预定/.test(normalized) || success.test(normalized) || rejection.test(normalized) ||
    /取消预约|取消预订|取消预定|退订|支付|验证码|已取消|未成功|无法预约|解除|删除|违约|改签|续约/.test(normalized))return false
  const dates=normalized.match(/\d{4}-\d{2}-\d{2}/g)??[]
  // The real countdown dialog only repeats the place and seat. This
  // shape is usable solely with a fresh, independent map check below.
  if(!dates.length){
    const place=venue+'-'+areaFor({areaName,zone})+'-'+code+'号座位'
    const label='预约座位:'+place
    if(!normalized.includes('预约确认') || !normalized.includes(label))return false
    const remainder=normalized.replace('预约确认','').replace(label,'')
      .replace(/关闭|[×xX]|取消|确定|确认|[()]/g,'')
    return !remainder || /^[1-9]\d{0,2}秒?$/.test(remainder)
  }
  if(dates.length>2 || !dates.every(d=>d===day))return false
  const rest=normalized.replace(/\d{4}-\d{2}-\d{2}/g,' ')
  const times=rest.match(/\d{1,2}:\d{2}(?::\d{2})?/g)??[]
  if(times.length!==2)return false
  const seconds=t=>{const [h,m,s=0]=t.split(':').map(Number);return h*3600+m*60+s}
  const [start,end]=time.split('–').map(seconds)
  if(seconds(times[0])!==start || ![end,end-1].includes(seconds(times[1])))return false
  const room=rest.replace(/\d{1,2}:\d{2}(?::\d{2})?/g,' ').toUpperCase()
  const seats=room.match(/F\d[A-Z]\d{2,4}(?!\d)/g)??[]
  if(seats.length!==1 || seats[0]!==code)return false
  if(areaName && areaName!==zone+'区' && !room.includes(areaName))return false
  const venues=room.match(/北馆|西馆|文科图书馆|法律图书馆|美术图书馆|金融图书馆/g)??[]
  if(venues.some(name=>name!==venue))return false
  if([...room.matchAll(/([A-Z])区/g)].some(m=>m[1]!==zone))return false
  return ![...room.matchAll(/([一二三四五六七八九\d])[楼层]/g)].some(m=>!['零一二三四五六七八九'[floor],String(floor)].includes(m[1]))
}

// Nested modal shells are common. Count the innermost visible dialog once.
// Resolve the actual button instead of a nested label or arbitrary page text.
async function inspectDialog(page,target) {
  const dialog=page.locator(containers).filter({visible:true}).filter({hasNot:page.locator(containers).filter({visible:true})})
  const count=await dialog.count()
  if(!count)return {reason:'no_dialog'}
  if(count!==1)return {reason:'multiple'}
  const text=await dialog.innerText({timeout:650})
  if(rejection.test(compact(text)))return {reason:'rejected'}
  if(success.test(compact(text)))return {reason:'reported'}
  if(!matchesSelection(text,target))return {reason:'details'}
  const buttons=dialog.locator(controls).filter({visible:true})
  const indexes=await buttons.evaluateAll(nodes=>nodes.flatMap((n,i)=>{
    if(n.matches(':disabled,[aria-disabled=true]') || n.closest('[inert],[aria-hidden=true]'))return []
    if(n.matches('a') && !/^(?:#|javascript:void\(0\);?)?$/i.test(n.getAttribute('href')??''))return []
    const label=(n.matches('input')?n.getAttribute('value'):n.innerText||n.getAttribute('aria-label'))??''
    return /^(?:(?:确认|确定|立即|提交)?(?:预约|预订|预定)|确定|确认)$/.test(label.replace(/\s/g,''))?[i]:[]
  }))
  if(indexes.length!==1)return {reason:'control'}
  return {button:await buttons.nth(indexes[0]).elementHandle({timeout:650})}
}

async function resultHint(page) {
  const text=await page.locator('body').innerText({timeout:600})
  if(rejection.test(text))return 'rejected'
  if(success.test(text))return 'reported'
}

// A timeout after dispatch does not authorize a second dispatch.
export async function confirmSelection(page,target,{url,expiry},recheckMap) {
  const {site}=target
  const until=Math.min(Date.now()+5300,expiry)
  let outcome='no_dialog'
  while(Date.now()<until && onSite(page,site)) {
    const {button,reason}=await inspectDialog(page,target)
    if(reason==='rejected'||reason==='reported')return reason
    if(!button){
      outcome=reason
      const hint=await resultHint(page)
      if(hint)return hint
      await sleep(210)
      continue
    }
    try{
      await button.click({trial:true,timeout:1800})
      if(page.url()!==url || !await recheckMap())return 'changed'
      const fresh=await inspectDialog(page,target)
      try {
        if(!fresh.button || !await fresh.button.evaluate((next,prior)=>next===prior,button) ||
          page.url()!==url || Date.now()>=expiry)return 'changed'
      } finally {await fresh.button?.dispose().catch(()=>{})}
    } catch {return 'changed'}
    try {
      await button.click({timeout:2500,noWaitAfter:true})
      for(let i=0;i<9 && onSite(page,site);i++){
        await sleep(220)
        const hint=await resultHint(page)
        if(hint)return hint
      }
    }catch{/* page navigation may already be in progress */}
    return 'confirm_attempted'
  }
  return outcome
}
