// Self-contained document reader. A seat must have a verifiable identity and
// a positive availability indicator. Pixels alone never invent a seat number.
export function seatMap({site, floor, zone, areaName=zone+'区', note}) {
  if (self.origin !== site || document.querySelector('input[type=password]')) return []
  const source = '[data-seat],[data-seat-no],[data-seat-number],[data-seat-id],area[alt],area[title],svg g,svg [aria-label],.seat,.seat-item,[role=gridcell],button,[title],[aria-label],img[alt],[onclick]'
  const clean = value => String(value ?? '').normalize('NFKC').replace(/\s+/gu,' ').trim()
  const visible = el => !el.closest('[hidden],[aria-hidden=true],[inert]') && el.getClientRects().length &&
    (el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true)
  const green = color => {
    const rgb = color?.match(/\d+/g)?.map(Number)
    return Boolean(rgb && rgb[1] > 90 && rgb[1] > rgb[0]*1.35 && rgb[1] > rgb[2]*1.16 && rgb[3] !== 0)
  }
  const found = new Map()
  for (const el of [...document.querySelectorAll(source)].slice(0,4000)) {
    const map = el.closest('map')
    const host = map ? [...document.images].find(img => img.useMap === '#' + map.name) : el.closest('canvas') || el
    if (!host || !visible(host) || el.closest('form,nav,[disabled],[aria-disabled=true]')) continue
    // The library's image sprites are clickable li elements. data-no is
    // the internal action id, not the seat number printed on the map.
    let native, binding=''
    if (el.matches('.seat[data-data],.seat[data-no]')) {
      if (!el.matches('.floor-area ul li.seat[data-data][data-no]') ||
          !/^\d{1,12}$/.test(el.dataset.no) || el.dataset.data.length>8192) continue
      try { native=JSON.parse(el.dataset.data) } catch { continue }
      if (!native || String(native.id)!==el.dataset.no || String(native.status)!=='1' ||
          !/^F\d[A-Z]\d{2,4}$/.test(native.no)) continue
      const name=clean(native.area_name).replace(/\s/g,'')
      const plain=note?name.replace(new RegExp(note+'$'),''):name
      if ((name || areaName!==zone+'区') && plain!==areaName) continue
      binding=el.dataset.no
    }
    if (!native && areaName!==zone+'区') continue
    const label = clean([native?.no,el.dataset.seatNo, el.dataset.seatNumber, el.dataset.seat, el.getAttribute('title'),
      el.getAttribute('alt'),el.getAttribute('aria-label'),el.textContent?.slice(0,160)].join(' ')).toUpperCase()
    const codes = [...new Set(label.match(/F\d[A-Z]\s*\d{2,4}(?!\d)/g)?.map(code=>code.replace(/\s/g,'')))]
    if (codes.length !== 1 || !codes[0].startsWith('F'+floor+zone)) continue
    const code = codes[0]
    const props = clean([label,native?.status_name,el.dataset.status,el.dataset.state,el.getAttribute('class'),el.querySelector('img')?.alt].join(' '))
    if (/已约|占用|不可用|不可约|已预|暂离|临时离开|暂停|在用|occupied|reserved|unavailable|disabled|locked|busy|leave|logout|取消|提交|支付|删除|退出|确认/i.test(props)) continue
    const box = host.getBoundingClientRect()
    let x=box.width/2, y=box.height/2, pixel=false
    if (map || host.tagName === 'CANVAS') {
      const coords = (el.getAttribute('coords') || '').split(',').map(Number)
      if (map && coords.length === 3) [x,y]=coords
      else if (map && coords.length === 4) {x=(coords[0]+coords[2])/2;y=(coords[1]+coords[3])/2}
      else if (el.dataset.x && el.dataset.y) { x=Number(el.dataset.x);y=Number(el.dataset.y) }
      else continue
      if (host.tagName === 'CANVAS') {
        try {
          const data = host.getContext('2d')?.getImageData(x-2,y-2,5,5).data
          let hits=0
          for (let k=0;data && k<data.length;k+=4)
            if (data[k+3]>200 && green('rgb('+data[k]+','+data[k+1]+','+data[k+2]+')')) hits++
          pixel=hits>=12
        } catch { /* cross-origin canvases require explicit status metadata */ }
        x*=box.width/host.width;y*=box.height/host.height
      }
    }
    if (!(x>0 && y>0 && x<box.width && y<box.height)) continue
    const css = getComputedStyle(el)
    const positive = !!native || /空闲|可预约|可用|空座|(?:^|[\s_-])(?:available|free|idle)(?:$|[\s_-])/i.test(props)
      || el.dataset.available==='true' || pixel || green(css.backgroundColor) || green(css.fill)
      || [...el.querySelectorAll('path,circle,rect')].slice(0,8).some(n => visible(n) && green(getComputedStyle(n).fill))
    if (!positive || el.dataset.available==='false') continue
    const row = { code, node: host, x, y, binding, label:props.slice(0,240), cx:box.left+x, cy:box.top+y,
      absolute:host !== el }
    const prior=found.get(code)
    if (!prior || prior.node.contains(host)) found.set(code,row)
    else if (prior.node!==host && !host.contains(prior.node)) prior.ambiguous=true
  }
  return [...found.values()].filter(row=>!row.ambiguous)
}

export function rankSeats(rows, request) {
  const hints = {window:/靠窗|窗边/, outlet:/插座|电源/, quiet:/安静|静音/, screen:/扩展屏|显示器/,
    outer:/外圈|外环|外侧/, inner:/内圈|内环|内侧/, away:/远离入口|远离出入口/, space:/邻座空闲|左右无人/}
  const scored = rows.map(row => {
    const preference=request.seats.indexOf(row.code)
    const matches=request.preferences.filter(key=>hints[key]?.test(row.label))
    return {...row, score:(preference<0 ? 0 : 100-preference)+matches.length, matches}
  })
  return scored.sort((a,b)=>b.score-a.score || a.code.localeCompare(b.code))
}
