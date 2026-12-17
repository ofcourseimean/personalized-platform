import { setTimeout as sleep } from 'node:timers/promises'
import { accountEvidence } from './account-evidence.mjs'
import { openEntry } from './login-redirects.mjs'

// This is the destination of the seat site's "我的中心" link. Never follow
// a redirect supplied by a toast, a model, or a reservation row.
const centerPath='/user/index/index/from/index'

// Evaluated inside the center document. No reservation numbers, past bookings,
// account details, or raw page text leave the frame.
export function inspectReservations({site,venue,floor,zone,code,day,time,areaName=zone+'区',note}) {
  if(self.origin!==site || !document.body)return 'missing'
  const visible=n=>n.getClientRects().length && !n.closest('[hidden],[inert],[aria-hidden=true]') &&
    n.checkVisibility({opacityProperty:true,visibilityProperty:true})
  const clean=s=>s.normalize('NFKC').replace(/\s+/g,'')
  const headings=['预约空间','开始时间','结束时间','当前状态']
  const [start,end]=time.split('–').map(t=>Number(t.slice(0,2))*3600+Number(t.slice(3))*60)
  const level='零一二三四五六七八九'[floor]
  const place=new RegExp('^'+venue+'[-—]?(?:F'+floor+'|'+floor+'F|['+level+floor+'][楼层])[-—]?'+areaName+'[:-]?'+code+'(?:号座位)?$','i')
  const seconds=cell=>{
    const m=/^(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})日?\s+([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(
      cell.innerText.normalize('NFKC').trim())
    if(!m || [m[1],m[2].padStart(2,'0'),m[3].padStart(2,'0')].join('-')!==day)return -1
    return +m[4]*3600 + +m[5]*60 + Number(m[6]??0)
  }
  let tables=0,active=0,other=false,rows=0,empty=false
  for(const table of document.querySelectorAll('table')) {
    if(!visible(table))continue
    let cols
    for(const row of [...table.rows].slice(0,201)){
      if(!visible(row))continue
      const cells=[...row.cells]
      if(!cols){
        const names=cells.map(cell=>clean(cell.innerText))
        if(!headings.every(h=>names.includes(h)&&names.indexOf(h)===names.lastIndexOf(h)))continue
        cols=headings.map(h=>names.indexOf(h))
        tables++
        continue
      }
      if(cells.length===1 && /暂无|没有|无记录|无数据/.test(cells[0].innerText)){empty=true;continue}
      const fields=cols.map(i=>cells[i])
      if(fields.some(c=>!c||!visible(c)||c.colSpan!==1||c.rowSpan!==1))continue
      const [space,from,to,state]=fields
      rows++
      const location=clean(space.innerText)
      if(!place.test(note?location.replace(new RegExp('([A-Z]区)'+note,'g'),'$1'):location))continue
      const a=seconds(from),b=seconds(to)
      // The list stores seconds. 21:59:59 is the inclusive end of a 22:00 slot.
      if(a<start || a>=start+60 || (b!==end && b!==end-1))continue
      const status=clean(state.innerText)
      if(status==='已预约')active++
      else if(!/^(已使用|已取消|已失效|已过期|已违约)$/.test(status))other=true
    }
  }
  if(!tables)return 'missing'
  if(tables!==1||active>1)return 'ambiguous'
  if(active===1)return 'matched'
  if(other)return 'status'
  return rows||empty?'absent':'loading'
}

async function snapshot(page,target) {
  const url=new URL(page.url())
  if(url.origin!==target.site || !/^\/user(?:\/|$)/.test(url.pathname))return 'session'
  const account=await accountEvidence(page,target.site)
  if(account!=='active' && account!=='unknown')return 'session'
  const states=[]
  let heading=false
  for(const frame of page.frames().slice(0,12)){
    if(new URL(frame.url()).origin!==target.site)continue
    if(frame!==page.mainFrame()){
      const owner=await frame.frameElement()
      try{if(!await owner.isVisible())continue}finally{await owner.dispose()}
    }
    const state=await frame.evaluate(inspectReservations,target)
    if(state!=='missing'){
      states.push(state)
      if(account==='unknown')heading=await frame.getByText('预约信息列表',{exact:true}).first().isVisible()
    }
  }
  if(url.href!==page.url())return 'loading'
  if(states.length!==1)return states.length?'ambiguous':'missing'
  // Center layouts sometimes place logout inside a collapsed menu. In that
  // case require the list heading in addition to the exact table columns.
  if(account==='unknown' && !heading)return 'session'
  return states[0]
}

export async function verifySeatInCenter(engine,target,deadline) {
  const {site}=target
  let outcome='unavailable'
  // Only the fresh read can be repeated. Never reuse the seat page or ticket.
  for(let pass=0;pass<2 && deadline-Date.now()>1800;pass++) {
    let page
    try {
      if(engine.taskSite!==site || engine.mode!=='background' || !engine.sites.includes(site) ||
        !engine.interactions.includes(site))return 'session'
      page=await (engine.newTaskPage?.() ?? engine.context.newPage())
      engine.readOnlyPages?.add(page)
      await page.route('**/*',route=>{
        const request=route.request()
        if(!['GET','HEAD','OPTIONS'].includes(request.method()) ||
          request.isNavigationRequest() && new URL(request.url()).origin!==site)return route.abort()
        return route.fallback()
      })
      await openEntry(page,site,site+centerPath,Math.max(1,Math.min(11500,deadline-Date.now())))
      const until=Math.min(deadline,Date.now()+3100)
      let prior
      while(Date.now()<until) {
        const state=await snapshot(page,target)
        if(state===prior && ['matched','session','ambiguous'].includes(state))return state
        prior=state
        if(state!=='missing'&&state!=='loading')outcome=state==='matched'?'unavailable':state
        await sleep(260)
      }
    } catch(error) {
      if(error.message==='BROWSER_MANAGED_LOGIN')return 'session'
    } finally {
      if(page)await page.close().catch(()=>{})
    }
  }
  return outcome
}
