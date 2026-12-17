// Only on a temporary seat page. The floor drawing often says just "空闲",
// with its name printed on the background image. Retain the geometry/name
// pairs already used by this page's renderer, never the request or its body.
export function watchFloorLayout({site,aliases,note}) {
  if (self !== top || self.origin !== site) return
  const area = /^\/(?:home\/)?web\/seat2?\/area\/(\d+)(?:\/day\/[\d-]+)?\/?$/.exec(location.pathname)
  if (!area) return
  document.addEventListener('DOMContentLoaded', () => {
    const host = document.getElementById('floor')
    if (!host || typeof window.jQuery !== 'function') return
    let layouts = []
    Object.defineProperty(host, Symbol.for('yiyu.floorLayout'), {get: () => layouts})
    window.jQuery(document).on('ajaxSuccess.yiyuLayout', (_event, _xhr, settings, result) => {
      try {
        if (settings.type !== 'GET' || typeof settings.url !== 'string') return
        const route = new URL(settings.url, location.href)
        const path = /^\/api\.php\/v3areas\/(\d+)(?:\/date\/([\d-]+))?\/?$/.exec(route.pathname)
        if (route.origin !== site || !path || path[1] !== area[1]) return
        layouts = []
        const data = result?.data?.list
        if (Number(result?.status) !== 1 || String(data?.areaInfo?.id) !== area[1]) return
        const children = Object.values(data.childArea ?? {})
        if (children.length > 150) return
        layouts = children.flatMap(child => {
          if (Number(child?.isValid) !== 1 || !/^\d{1,8}$/.test(child.id)) return []
          const name = String(child.name ?? '').normalize('NFKC').replace(/\s/g,'')
          const plain=name.replace(new RegExp(note+'$'),'')
          if (!/^(?:F\d|\dF|[一二三四五六七八九\d][层楼]|[A-Z]区)$/i.test(plain) && !Object.hasOwn(aliases,name)) return []
          const points = ['',2,3,4].map(i => [Number(child['point_x'+i]),Number(child['point_y'+i])])
          if (!points.flat().every(v => Number.isFinite(v) && v >= 0 && v <= 100)) return []
          return [{name, points, id:String(child.id), date:path[2]}]
        })
      } catch { layouts = [] }
    })
  }, {once:true})
}

// Runs inside the page. Never call a shape's event handler or accept any
// coordinates supplied by the caller. Only rendered, non-overlapping polygons
// on the active floor/zone canvas can yield a trusted pointer target.
export function graphicTarget({site, stage, floor, zone, day, aliases, note}) {
  const host = document.getElementById('floor')
  const expected = stage === 'floor' ? 'seat' : 'seat2'
  if (self.origin !== site || !host?.querySelector('canvas') ||
      !new RegExp('^/(?:home/)?web/'+expected+'/area/\\d+(?:/day/[\\d-]+)?/?$').test(location.pathname)) return {}
  const unsupported = {reason:'unsupported'}
  const box = host.getBoundingClientRect()
  if (!box.width || !box.height || !host.checkVisibility({opacityProperty:true,visibilityProperty:true})) return unsupported
  let shapes
  try {
    // zrender 2.0.7 uses a local sequential id starting at 2311. Only use
    // instances whose renderer is attached to this exact floor element.
    const library = window.require('zrender')
    for (let i=2311; i<2327; i++) {
      const instance = library.getInstance('zrender__'+i)
      if (!instance || !(instance.painter?.root === host || instance.dom === host ||
          instance.painter?._domRoot && host.contains(instance.painter._domRoot))) continue
      shapes = instance.storage.getShapeList()
      break
    }
  } catch { return unsupported }
  if (!Array.isArray(shapes) || shapes.length > 150 || !shapes.length) return unsupported
  const layouts = host[Symbol.for('yiyu.floorLayout')] ?? []
  const polygons = shapes.filter(s => s?.type === 'polygon' && !s.ignore && !s.invisible && !s.needTransform &&
    s.style?.opacity !== 0 && Array.isArray(s.style?.pointList) && s.style.pointList.length >= 3 && s.style.pointList.length <= 16)
  const inside = ([x,y],polygon) => {
    let hit=false
    for (let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
      const [a,b]=polygon[i], [c,d]=polygon[j]
      if ((b>y)!==(d>y) && x < (c-a)*(y-b)/(d-b)+a) hit=!hit
    }
    return hit
  }
  const chinese='零一二三四五六七八九'[floor]
  const level = new RegExp('^(?:F'+floor+'|'+floor+'F|['+floor+chinese+'][层楼])$','i')
  const targets=[], full=[]
  for (const shape of polygons) {
    const points=shape.style.pointList
    if (!shape.clickable || !points.every(([x,y])=>x>=0 && x<=box.width+1 && y>=0 && y<=box.height+1)) continue
    const text=String(shape.style.text??'').normalize('NFKC').replace(/\s/g,'')
    const count=/(?:空闲|空座|剩余):?(\d+)/.exec(text)
    if (!count || /暂停|关闭|不可|现场|预约|禁用|锁定/.test(text)) continue
    const matches=layouts.filter(layout=>layout.points.length===points.length && layout.points.every(([x,y],i)=>
      Math.abs(points[i][0]-x*box.width/100)<2 && Math.abs(points[i][1]-y*box.height/100)<2))
    if (matches.length>1) return {reason:'ambiguous'}
    const layout=matches[0]
    if (layout?.date && layout.date.split('-').map(Number).join('-')!==day.split('-').map(Number).join('-')) continue
    const label=text.split(/空座|空闲|剩余/)[0]
    const plain=value=>value?.replace(new RegExp(note+'$'),'')
    const name=plain(label || layout?.name)
    if (!name || label && layout && plain(label)!==plain(layout.name) || layouts.length && !layout) continue
    const key=/^[A-Z]区$/.test(name)?name[0]:Object.hasOwn(aliases,name)&&layout?aliases[name]:undefined
    if (stage==='floor' ? !level.test(name) : !key || zone && key!==zone) continue
    if (!Number(count[1])) { full.push(name); continue }
    const x=points.reduce((sum,p)=>sum+p[0],0)/points.length, y=points.reduce((sum,p)=>sum+p[1],0)/points.length
    if (![[x,y],[x-2,y],[x+2,y],[x,y-2],[x,y+2]].every(p=>inside(p,points) &&
        !polygons.some(other=>other!==shape && inside(p,other.style.pointList)))) continue
    targets.push({name, key, x, y, count:Number(count[1]), id:layout?.id})
  }
  if (!targets.length) return full.length && (stage==='floor' || zone || full.length===polygons.length)
    ? {reason:'full'} : unsupported
  if (stage==='floor' && targets.length!==1 || new Set(targets.map(t=>t.key)).size!==targets.length) return {reason:'ambiguous'}
  const best=targets.sort((a,b)=>b.count-a.count)[0]
  const canvas=document.elementFromPoint(box.left+best.x,box.top+best.y)
  if (canvas?.tagName!=='CANVAS' || !host.contains(canvas)) return {reason:'obscured'}
  const rect=canvas.getBoundingClientRect()
  return {node:canvas,position:{x:box.left+best.x-rect.left,y:box.top+best.y-rect.top},
    zone:stage==='zone'?best.key:undefined,areaName:stage==='zone'?best.name:undefined,id:best.id}
}
