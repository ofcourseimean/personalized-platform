import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { accountEvidence } from './account-evidence.mjs'
import { requireAccount } from './authentication.mjs'
import { settlePage } from './page-readiness.mjs'
import { seatMap, rankSeats } from './seat-map.mjs'
import { watchFloorLayout } from './seat-graphics.mjs'
import { blocked, compact, levelPattern, navigate, onSite, pageFacts, waitEvidence } from './seat-navigation.mjs'

const venueNames = new Map([[35,'北馆'],[64,'西馆'],[89,'文科图书馆'],[6,'法律图书馆'],[19,'美术图书馆'],[29,'金融图书馆']])
const body=async page=>compact(await page.locator('body').innerText({timeout:1800})).slice(0,16000)
const success=/预约成功|预定成功|预订成功|已成功预约/
function matchesSelection(text,code,day,time) {
  const codes=text.match(/F\d[A-Z]\d{2,4}/g) ?? []
  const dates=text.match(/\d{4}-\d{2}-\d{2}/g) ?? []
  const times=text.match(/\d{2}:\d{2}/g) ?? []
  return codes.length===1 && codes[0]===code && dates.length>=1 && dates.length<=2 && dates.every(d=>d===day) &&
    times.join('–')===time && !/失败|未成功|已取消|已被|无法预约|未预约成功|未预订成功/.test(text)
}
async function verifiedReceipt(page,site,code,day,time) {
  const blocks=await page.evaluate(origin=>{
    if(self.origin!==origin) return []
    const nodes=document.querySelectorAll('dialog,[role=dialog],[role=status],.modal,.layui-layer,.sweet-alert,.receipt,.result,tr,li,p,div')
    return [...nodes].slice(0,600).concat(document.body)
      .filter(n=>n.getClientRects().length && n.innerText?.length<=240)
      .map(n=>n.innerText).filter(t=>/预约成功|预定成功|预订成功|已成功预约/.test(t)).slice(0,16)
  },site)
  return blocks.some(t=>matchesSelection(compact(t),code,day,time))
}
export async function disposeSeat(engine) {
  const booking=engine.booking
  engine.booking=undefined
  if (booking) {
    clearTimeout(booking.timer)
    await booking.page.close().catch(()=>{})
  }
}

async function choices(page,query) {
  return page.evaluateHandle(seatMap,query)
}
async function inspect(page, query) {
  const handle=await choices(page,query)
  try {
    return await handle.evaluate(rows=>rows.map(({code,label,binding,cx,cy})=>({code,label,binding,cx,cy})))
  } finally { await handle.dispose().catch(()=>{}) }
}

function slot(page,text,req) {
  const url=new URL(page.url())
  const start=url.searchParams.get('startTime'), end=url.searchParams.get('endTime')
  const match=text.match(/(\d{2}:\d{2})[-~至—–](\d{2}:\d{2})/u)
  const from=start || match?.[1], to=end || match?.[2]
  if (!from || !to || ![from,to].every(t=>/^([01]\d|2[0-3]):[0-5]\d$/.test(t))
    || from>=to || !match || match[1]!==from || match[2]!==to
    || req.start && req.start!==from || req.end && req.end!==to) return
  return from+'–'+to
}

function validMap(page,site,view,req) {
  const url=new URL(page.url())
  return onSite(page,site) && /^\/(?:home\/)?web\/seat3\/?$/.test(url.pathname) &&
    (!url.searchParams.has('day') || compact(url.searchParams.get('day'))===req.day) &&
    view.account==='active' && view.date.includes(req.day) && view.name.includes(venueNames.get(req.venue))
    && new RegExp(levelPattern(req.floor)+'[-－]?'+req.zone+'区','i').test(view.name)
    && !/已有预约|已预约成功|已有有效预约/.test(view.text)
}

// Settings may exercise login without creating a seat preview or touching
// any floor, date, time, or seat control. Read back a fresh business page.
export async function checkLibrarySession(engine,site,venue) {
  const page=await engine.newTaskPage()
  engine.readOnlyPages.add(page)
  try {
    const reason=await requireAccount(engine,page,site,site+'/home/web/seat/area/'+venue)
    if(reason)return {state:'login',reason:reason==='library_required'?reason:'library_unknown'}
    const ready=await waitEvidence(async()=>{
      const view=await pageFacts(page,site)
      return view.account==='active' && view.name.includes(venueNames.get(venue)) &&
        /\d{4}-\d{2}-\d{2}/.test(view.date)
    })
    return ready?{state:'verified'}:{state:'login',reason:'library_unknown'}
  } finally {
    engine.readOnlyPages.delete(page)
    await page.close().catch(()=>{})
  }
}

export async function prepareSeats(engine,site,req) {
  const venue=venueNames.get(req.venue)
  if (!venue || !/^\d{4}-\d{2}-\d{2}$/.test(req.day)) throw Error('BROWSER_ARGUMENT')
  const page=await (engine.newTaskPage?.() ?? engine.context.newPage())
  let stage='entry'
  try {
    await page.addInitScript(watchFloorLayout,site)
    const reason=await requireAccount(engine,page,site,site+'/home/web/seat/area/'+req.venue)
    if(reason==='account_unknown')return blocked('entry',reason)
    if(reason)return {state:'login',reason}
    stage='venue'
    const ready=async match=>{
      const view=await pageFacts(page,site)
      if (view.account==='challenge')return {state:'login',reason:'account_verification'}
      if (view.account!=='active')return
      if (/已有预约|已有有效预约/.test(view.text)) return {state:'existing'}
      if (view.name.includes(venue) && match(view)) return view
    }
    let entry=await waitEvidence(()=>ready(view=>/\d{4}-\d{2}-\d{2}/.test(view.date)))
    if (!entry) return blocked(stage)
    if (entry.state) return entry
    if (!entry.date.includes(req.day)) {
      stage='day'
      const picked=await navigate(page,site,stage,req)
      if (picked.state) return picked
      const updated=await waitEvidence(()=>ready(view=>view.date.includes(req.day)))
      if (!updated || updated.state) return updated??blocked(stage)
      entry=updated
    }
    stage='floor'
    if (req.floor==null) return {state:'floor'}
    // A saved selection may already open at a floor or map. Only a dedicated
    // heading can establish that state, never a list of possible destinations.
    const selected=new RegExp('^'+venue+'[-－]?'+levelPattern(req.floor)+'(?:[-－]?[A-Z]区)?$','i')
    let afterFloor=entry
    if(!entry.heading || !selected.test(entry.name)) {
      const floor=await navigate(page,site,stage,req)
      if (floor.state) return floor
      afterFloor=await waitEvidence(()=>ready(view=>view.date.includes(req.day) &&
        new RegExp(levelPattern(req.floor),'i').test(view.name)))
      if (!afterFloor || afterFloor.state) return afterFloor??blocked(stage)
    }
    stage='zone'
    let zone=req.zone
    if(!zone || !afterFloor.heading || !selected.test(afterFloor.name) || !validMap(page,site,afterFloor,req)) {
      const target=await navigate(page,site,stage,req)
      if (target.state) return target
      zone=target.zone
    }
    if (!/^[A-Z]$/.test(zone) || req.zone && zone!==req.zone) return blocked(stage)
    req={...req,zone}
    const view=await waitEvidence(()=>ready(current=>validMap(page,site,current,req)))
    if (!view || view.state) return view??blocked(stage)
    stage='time'
    const time=await waitEvidence(async()=>{
      const current=await pageFacts(page,site)
      return validMap(page,site,current,req) && slot(page,current.time,req)
    })
    if (!time) return {state:'time'}
    stage='map'
    const query={site,floor:req.floor,zone}
    const selection=await waitEvidence(async()=>{
      const rows=await inspect(page,query)
      if (rows.length) return {best:rankSeats(rows,req)[0],available:rows.length}
    })
    if (!selection) return view.graphic ? blocked(stage,'unsupported') : {state:'noSeat'}
    const current=await pageFacts(page,site)
    if (!validMap(page,site,current,req) || slot(page,current.time,req)!==time) return blocked(stage,'changed')
    const {best,available}=selection
    const ticket=randomUUID()
    const expiry=Date.now()+90000
    engine.booking={ticket,page,query,req,time,code:best.code,label:best.label,binding:best.binding,url:page.url(),expiry,
      timer:setTimeout(()=>{if(engine.booking?.ticket===ticket)void disposeSeat(engine)},90000)}
    return {state:'preview',ticket,zone,code:best.code,time,matches:best.matches,available}
  } catch(error) {
    if (['BROWSER_STALE','BROWSER_PAGE_PENDING','BROWSER_MANAGED_LOGIN','BROWSER_SITE_PERMISSION'].includes(error?.message)) throw error
    return blocked(stage,error?.message==='BROWSER_PAGE_OPEN'?'open':error?.name==='TimeoutError'?'pending':'changed')
  } finally {
    if (engine.booking?.page!==page) await page.close().catch(()=>{})
  }
}

export async function submitSeat(engine) {
  const {page,query,req,time,code,label,binding,url,expiry}=engine.booking
  const {site}=query
  let clicked=false
  try {
    if (engine.taskSite!==site || Date.now()>=expiry || page.url()!==url) return {state:'stale'}
    const view=await pageFacts(page,site)
    if (!validMap(page,site,view,req) || slot(page,view.time,req)!==time || success.test(view.text)) return {state:'stale'}
    const map=await choices(page,query)
    const row=await map.evaluateHandle((rows,pick)=>rows.find(r=>r.code===pick.code && r.label===pick.label && r.binding===pick.binding),{code,label,binding})
    if (!await row.evaluate(item=>Boolean(item))) return {state:'stale'}
    const node=(await row.getProperty('node')).asElement()
    const position=await row.evaluate(item=>item.absolute ? {x:item.x,y:item.y} : undefined)
    if (!node || await accountEvidence(page,site)!=='active' || page.url()!==url || Date.now()>=expiry) return {state:'stale'}
    clicked=true
    await node.click({position,timeout:2800})
    const dialog=page.locator('dialog[open]:visible,[role=dialog]:visible,.modal:visible,.layui-layer:visible,.sweet-alert:visible,.ui-dialog:visible:not([role=dialog] .ui-dialog)')
    await waitEvidence(async()=>await dialog.count() || success.test(await body(page)),2200)
    await settlePage(page)
    if (!onSite(page,site)) return {state:'unknown'}
    if (await dialog.count()===1 && !success.test(await body(page))) {
      const confirmation=compact(await dialog.innerText({timeout:1600}))
      const ok=dialog.getByText(/^(?:确认预约|确定预约|确认预订|确定|确认)$/)
      if (!matchesSelection(confirmation,code,req.day,time) || success.test(confirmation) || Date.now()>=expiry || page.url()!==url
        || binding && (!confirmation.includes(venueNames.get(req.venue)) || !confirmation.includes(req.zone+'区'))
        || !/预约|预订/.test(confirmation) || /取消预约|支付|验证码|失败/.test(confirmation) || await ok.count()!==1) return {state:'unknown'}
      if(await accountEvidence(page,site)!=='active' || page.url()!==url || Date.now()>=expiry)return {state:'unknown'}
      await ok.click({timeout:2500})
    }
    for (let i=0;i<12 && onSite(page,site);i++) {
      const now=await body(page)
      if (success.test(now) && await verifiedReceipt(page,site,code,req.day,time)) return {state:'verified',code,time,day:req.day}
      if (/预约失败|座位已被|已被他人/.test(now)) return {state:'rejected'}
      await sleep(250)
    }
    return {state:'unknown'}
  } catch { return {state:clicked?'unknown':'stale'} }
  finally { await disposeSeat(engine) }
}
