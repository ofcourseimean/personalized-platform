import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { openEntry } from './login-redirects.mjs'
import { settlePage } from './page-readiness.mjs'
import { seatMap, rankSeats } from './seat-map.mjs'

const venueNames = new Map([[35,'北馆'],[64,'西馆'],[89,'文科图书馆'],[6,'法律图书馆'],[19,'美术图书馆'],[29,'金融图书馆']])
const levels='零一二三四五六七八九'
const compact = text => text.normalize('NFKC').replace(/\s+/gu,'')
const onSite=(page,site)=>!page.isClosed() && new URL(page.url()).origin===site
const body=async page=>compact(await page.locator('body').innerText({timeout:1800})).slice(0,16000)
const loggedIn=text=>/退出登录|注销登录|我的中心/.test(text)
const success=/预约成功|预定成功|预订成功|已成功预约/
function matchesSelection(text,code,day,time) {
  const codes=text.match(/F\d[A-Z]\d{2,4}/g) ?? []
  const dates=text.match(/\d{4}-\d{2}-\d{2}/g) ?? []
  const times=text.match(/\d{2}:\d{2}/g) ?? []
  return codes.length===1 && codes[0]===code && dates.length===1 && dates[0]===day &&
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

// Navigation is constrained to the site's day / floor / zone controls.
// The element that might reserve a seat is NEVER clicked in this phase.
async function choose(page,site,pattern) {
  const handle = await page.evaluateHandle(({site,source})=>{
    if (self.origin!==site) return null
    const regex=new RegExp(source,'i')
    const candidates = [...document.querySelectorAll('a,area,button,[role=button],[onclick],[data-area],svg g,svg text,li,div,span,img')]
      .filter(el=>{
        if (el.closest('form,[hidden],[disabled],[aria-disabled=true]') || !el.getClientRects().length) return false
        if (el.closest('a[href]')) {
          const href=el.closest('a[href]').getAttribute('href')
          if (href && !href.startsWith('#') && !/^javascript:void\(0\);?$/i.test(href)) {
            const dest=new URL(href,location.href)
            if(dest.origin!==site || !/^\/(?:home\/)?web\/seat[23]?(?:\/|$)/.test(dest.pathname)) return false
          }
        }
        const name=(el.getAttribute('aria-label') || el.getAttribute('alt') || el.innerText || el.textContent || el.title || '').replace(/\s+/g,'')
        return name.length<90 && !/提交|预约|注销|登录|取消|确认|删除/.test(name) && regex.test(name)
      })
    const matches=candidates.filter(el=>!candidates.some(child=>child!==el&&el.contains(child)))
    return matches.length===1 ? matches[0] : null
  },{site,source:pattern.source})
  try {
    const el=handle.asElement()
    if (!el || !onSite(page,site)) return false
    await el.click({timeout:2600})
    await sleep(300)
    await settlePage(page)
    return onSite(page,site)
  } finally { await handle.dispose().catch(()=>{}) }
}

async function choices(page,query) {
  return page.evaluateHandle(seatMap,query)
}
async function inspect(page, query) {
  const handle=await choices(page,query)
  try {
    return await handle.evaluate(rows=>rows.map(({code,label,cx,cy})=>({code,label,cx,cy})))
  } finally { await handle.dispose().catch(()=>{}) }
}

function slot(page,text,req) {
  const url=new URL(page.url())
  const start=url.searchParams.get('startTime'), end=url.searchParams.get('endTime')
  const match=text.match(/(\d{2}:\d{2})[-~至—](\d{2}:\d{2})/u)
  const from=start || match?.[1], to=end || match?.[2]
  if (!from || !to || ![from,to].every(t=>/^([01]\d|2[0-3]):[0-5]\d$/.test(t))
    || from>=to || !text.includes(from) || !text.includes(to)
    || req.start && req.start!==from || req.end && req.end!==to) return
  return from+'–'+to
}

function validMap(page,site,text,req) {
  return onSite(page,site) && /^\/(?:home\/)?web\/seat3\/?$/.test(new URL(page.url()).pathname) && loggedIn(text) && text.includes(req.day) && text.includes(venueNames.get(req.venue))
    && new RegExp('(?:'+levels[req.floor]+'[层楼]|F'+req.floor+'|'+req.floor+'[层楼])[-－]?'+req.zone+'区','i').test(text)
    && !/已有预约|已预约成功|已有有效预约/.test(text)
}

export async function prepareSeats(engine,site,req) {
  const venue=venueNames.get(req.venue)
  if (!venue || !/^\d{4}-\d{2}-\d{2}$/.test(req.day)) throw Error('BROWSER_ARGUMENT')
  const page=await engine.context.newPage()
  try {
    try { await openEntry(page,site,site+'/home/web/seat/area/'+req.venue,11000) }
    catch(error) {
      if(error.message==='BROWSER_MANAGED_LOGIN')return {state:'login'}
      throw error
    }
    await settlePage(page)
    if (!onSite(page,site)) return {state:'login'}
    let text=await body(page)
    if (!loggedIn(text)) return {state:'login'}
    if (!text.includes(venue)) return {state:'venue'}
    if (/已有预约|已有有效预约/.test(text)) return {state:'existing'}
    if (!text.includes(req.day)) {
      const [,month,day]=req.day.split('-')
      if (!await choose(page,site,new RegExp('^0?'+Number(month)+'月0?'+Number(day)+'日')) ||
          !(await body(page)).includes(req.day)) return {state:'day'}
    }
    if (req.floor==null) return {state:'floor'}
    const level=levels[req.floor]
    const floor=new RegExp('^(?:F'+req.floor+'|'+level+'层|'+req.floor+'楼)(?:空闲|空座|剩余|$)')
    if (!await choose(page,site,floor)) return {state:'floor'}
    text=await body(page)
    if (!text.includes(req.day) || !text.includes(venue) || !new RegExp(level+'层|F'+req.floor).test(text)) return {state:'floor'}
    const zones=[...text.matchAll(/([A-Z])区[^区]{0,35}?(?:空座|空闲|剩余)[:：]?(\d+)/gu)]
      .filter(m=>Number(m[2])>0).sort((a,b)=>Number(b[2])-Number(a[2]))
    const zone=req.zone ?? zones[0]?.[1]
    if (!zone || !/^[A-Z]$/.test(zone) || !await choose(page,site,new RegExp('^'+zone+'区'))) return {state:'zone'}
    req={...req,zone}
    text=await body(page)
    if (!validMap(page,site,text,req)) return {state:'zone'}
    const time=slot(page,text,req)
    if (!time) return {state:'time'}
    const query={site,floor:req.floor,zone}
    const rows=await inspect(page,query)
    const best=rankSeats(rows,req)[0]
    if (!best) return {state:'noSeat'}
    const ticket=randomUUID()
    const expiry=Date.now()+90000
    engine.booking={ticket,page,query,req,time,code:best.code,label:best.label,url:page.url(),expiry,
      timer:setTimeout(()=>{if(engine.booking?.ticket===ticket)void disposeSeat(engine)},90000)}
    return {state:'preview',ticket,zone,code:best.code,time,matches:best.matches,available:rows.length}
  } finally {
    if (engine.booking?.page!==page) await page.close().catch(()=>{})
  }
}

export async function submitSeat(engine) {
  const {page,query,req,time,code,label,url,expiry}=engine.booking
  const {site}=query
  let clicked=false
  try {
    if (engine.taskSite!==site || Date.now()>=expiry || page.url()!==url) return {state:'stale'}
    const text=await body(page)
    if (!validMap(page,site,text,req) || slot(page,text,req)!==time || success.test(text)) return {state:'stale'}
    const map=await choices(page,query)
    const row=await map.evaluateHandle((rows,pick)=>rows.find(r=>r.code===pick.code && r.label===pick.label),{code,label})
    if (!await row.evaluate(item=>Boolean(item))) return {state:'stale'}
    const node=(await row.getProperty('node')).asElement()
    const position=await row.evaluate(item=>item.absolute ? {x:item.x,y:item.y} : undefined)
    if (!node || page.url()!==url || Date.now()>=expiry) return {state:'stale'}
    clicked=true
    await node.click({position,timeout:2800})
    await sleep(450)
    await settlePage(page)
    if (!onSite(page,site)) return {state:'unknown'}
    const dialog=page.locator('dialog[open]:visible,[role=dialog]:visible,.modal:visible,.layui-layer:visible,.sweet-alert:visible')
    if (await dialog.count()===1) {
      const confirmation=compact(await dialog.innerText({timeout:1600}))
      const ok=dialog.getByText(/^(?:确认预约|确定预约|确认预订|确定|确认)$/)
      if (!matchesSelection(confirmation,code,req.day,time) || success.test(confirmation)
        || !/预约|预订/.test(confirmation) || /取消预约|支付|验证码|失败/.test(confirmation) || await ok.count()!==1) return {state:'unknown'}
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
