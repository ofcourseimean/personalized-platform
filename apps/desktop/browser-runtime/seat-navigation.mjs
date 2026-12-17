import { areaNote, namedAreas, normalizedArea } from './seat-areas.mjs'
import { accountEvidence } from './account-evidence.mjs'
import { setTimeout as sleep } from 'node:timers/promises'
import { graphicTarget } from './seat-graphics.mjs'

export const blocked = (stage,reason='unverified') => ({state:'blocked',stage,reason})
export const compact = text => text.normalize('NFKC')
  .replace(/(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?/g,(_,year,month,day)=>year+'-'+month.padStart(2,'0')+'-'+day.padStart(2,'0'))
  .replace(/\s+/gu,'')
export const onSite = (page,site) => !page.isClosed() && new URL(page.url()).origin===site
export const levelPattern = floor => '(?:F'+floor+'|'+floor+'F|['+floor+'零一二三四五六七八九'[floor]+'][层楼])'

// Re-observe just the missing business evidence. A pointer action is never
// retried here, including when the destination is slow to render.
export async function waitEvidence(observe,timeout=3200) {
  const until=Date.now()+timeout
  do {
    const result=await observe()
    if (result) return result
    await sleep(160)
  } while(Date.now()<until)
}

export async function pageFacts(page,site) {
  const url=page.url()
  const view=await page.evaluate(origin=>{
    if (self.origin!==origin) return
    const visible=node=>node?.getClientRects().length && node.checkVisibility({opacityProperty:true,visibilityProperty:true})
    const field=selector=>{
      const nodes=[...document.querySelectorAll(selector)]
      if (!nodes.length) return null
      const values=new Set(nodes.filter(visible).map(node=>node.innerText.slice(0,150)))
      return values.size===1 ? [...values][0] : ''
    }
    const activeSlots=[...document.querySelectorAll('.active')].filter(visible)
      .flatMap(el=>el.innerText?.match(/\d{2}:\d{2}\s*[-~至—–]\s*\d{2}:\d{2}/gu)??[])
    return {
      activeSlots,location:field('#libraryname'), day:field('#yuyuetime'), time:field('.current-book-time'),
      text:document.body.innerText.slice(0,16000), graphic:!!document.querySelector('#floor canvas,.floor-area'),
    }
  },site)
  if (!view) throw Error('BROWSER_TAB_CHANGED')
  const account=await accountEvidence(page,site)
  if(page.url()!==url)throw Error('BROWSER_TAB_CHANGED')
  // The site renders today and tomorrow together. If both sources are
  // present, slot() must see and reject any disagreement before a click.
  const active=new Set(view.activeSlots.map(compact))
  const time=view.time===null && !active.size ? view.text :
    [view.time,...active].join(' ')
  return {account,heading:!!view.location,text:compact(view.text),name:normalizedArea(compact(view.location??view.text)),date:compact(view.day || view.time || (view.day===null?view.text:'')),
    time:compact(time),graphic:view.graphic}
}

function domTarget({site,stage,pattern,zone}) {
  if (self.origin!==site) return {}
  const regex=new RegExp(pattern,'i')
  const matches=[]
  const source='a,button,[role=button],[onclick],[data-area],svg g,svg text,li,div,span,img'
  for(const node of [...document.querySelectorAll(source)].slice(0,2500)) {
    if (node.closest('form,[hidden],[disabled],[aria-disabled=true],[aria-hidden=true],[inert],.seat,[data-seat]') ||
      !node.getClientRects().length || !node.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue
    const href=node.closest('a[href]')?.getAttribute('href')
    if (href && !href.startsWith('#') && !/^javascript:void\(0\);?$/i.test(href)) {
      const dest=new URL(href,location.href)
      if (dest.origin!==site || !/^\/(?:home\/)?web\/seat[23]?(?:\/|$)/.test(dest.pathname)) continue
    }
    const name=(node.getAttribute('aria-label') || node.getAttribute('alt') || node.innerText ||
      node.textContent || node.title || '').normalize('NFKC').replace(/\s+/g,'')
    if (name.length>90 || /提交|预约|注销|登录|取消|确认|删除|暂停|关闭|不可|现场/.test(name) || !regex.test(name)) continue
    const count=/(?:空座|空闲|剩余):?(\d+)/.exec(name)
    if (count && Number(count[1])===0 || stage==='zone' && !zone && !count) continue
    matches.push({node,zone:stage==='zone'?name[0].toUpperCase():undefined,count:Number(count?.[1]??0)})
  }
  const leaves=matches.filter(row=>!matches.some(other=>row!==other && row.node.contains(other.node)))
  if (new Set(leaves.map(row=>row.zone)).size!==leaves.length) return {reason:'ambiguous'}
  return leaves.sort((a,b)=>b.count-a.count)[0]??{}
}

export async function navigate(page,site,stage,request) {
  const {floor,day,zone}=request
  const [,month,date]=day.split('-').map(Number)
  const pattern=stage==='day'?'^0?'+month+'月0?'+date+'日(?:今天|明天|星期.|周.|$)':
    stage==='floor'?'^'+levelPattern(floor)+'(?:空闲|空座|剩余|$)':'^'+(zone??'[A-Z]')+'区(?:空座|空闲|剩余|$)'
  const params={site,stage,pattern,day,floor,zone,aliases:namedAreas(request),note:areaNote}
  const before=page.url()
  let reason='unverified'
  const target=await waitEvidence(async()=>{
    if (!onSite(page,site) || page.url()!==before) throw Error('BROWSER_TAB_CHANGED')
    for(const read of stage==='day'?[domTarget]:[domTarget,graphicTarget]) {
      const handle=await page.evaluateHandle(read,params)
      const info=await handle.evaluate(({node,id,zone,areaName,position,reason})=>({found:!!node,id,zone,areaName,position,reason}))
      if (info.found) return {handle,info,read}
      await handle.dispose()
      if (info.reason) reason=info.reason
      if (info.reason==='ambiguous') return
    }
  })
  if (!target) return blocked(stage,reason)
  const {handle,info,read}=target
  try {
    const node=(await handle.getProperty('node')).asElement()
    if (!node || page.url()!==before) return blocked(stage,'changed')
    const check=await page.evaluateHandle(read,params)
    try {
      if (!await check.evaluate((fresh,prior)=>fresh.node===prior.node && fresh.id===prior.id && fresh.zone===prior.zone && fresh.areaName===prior.areaName &&
          fresh.position?.x===prior.position?.x && fresh.position?.y===prior.position?.y,handle)) return blocked(stage,'changed')
    } finally { await check.dispose() }
    if(await accountEvidence(page,site)!=='active'||page.url()!==before)return blocked(stage,'account_changed')
    await node.click({position:info.position,timeout:2600})
    await page.waitForLoadState('domcontentloaded',{timeout:3500})
    if (!onSite(page,site)) return blocked(stage,'changed')
    if(info.id) {
      const url=new URL(page.url())
      const destination=stage==='floor'?/\/seat2\/area\/(\d+)(?:\/|$)/.exec(url.pathname)?.[1]:url.searchParams.get('area')
      if(destination!==info.id)return blocked(stage,'changed')
    }
    return {zone:info.zone,areaName:info.areaName}
  } finally { await handle.dispose().catch(()=>{}) }
}
