import { stationReader } from './followed.mjs'

const api = 'https://api.bilibili.com/x/'
const live = 'https://api.live.bilibili.com/'
const validId = n => Number.isSafeInteger(n) && n > 0
const normalize = name => name.normalize('NFKC').trim().toLowerCase()

// Never infer a unique alias from the currently streaming subset. Check the
// complete, de-duplicated follow set (including offline accounts) or abstain.
async function following(read) {
  const nav = await read(api+'web-interface/nav')
  if (nav.code === -101 || nav.data?.isLogin === false) return new Map()
  if (nav.code !== 0 || !nav.data?.isLogin || !validId(nav.data.mid)) return
  const names = new Map()
  let total
  for (let page=1; page<=6; page++) {
    const response = await read(api+'relation/followings?vmid='+nav.data.mid+'&pn='+page+'&ps=50', 524288)
    const data = response.data
    if (response.code !== 0 || !Array.isArray(data?.list) || !Number.isSafeInteger(data.total) ||
        data.total > 300 || total !== undefined && total !== data.total) return
    total = data.total
    for (const person of data.list) {
      if (!validId(person.mid) || typeof person.uname !== 'string' || !person.uname.trim() || names.has(person.mid)) return
      names.set(person.mid,person.uname)
    }
    if (names.size === total) return names
    if (data.list.length !== 50) return
  }
}

async function exactSearch(read, name) {
  const response = await read(api+'web-interface/search/type?search_type=bili_user&keyword='+encodeURIComponent(name),524288)
  if (response.code !== 0 || !Array.isArray(response.data?.result)) throw Error('BROWSER_READ_FAILED')
  const names = new Map()
  for (const person of response.data.result) {
    if (validId(person.mid) && typeof person.uname === 'string' && normalize(person.uname) === normalize(name))
      names.set(person.mid,person.uname)
  }
  return [...names]
}

export async function resolveLive(read, rawName) {
  const name = rawName.normalize('NFKC').trim()
  const key = normalize(name)
  if (!/^[\p{L}\p{N}_· -]{2,40}$/u.test(key)) throw Error('BROWSER_ARGUMENT')
  const followed = await following(read).catch(()=>undefined)
  if (!followed) return {state:'incomplete'}
  const matches = [...followed].filter(([,label])=>normalize(label).includes(key))
  let selected = matches.filter(([,label])=>normalize(label)===key)
  if (!selected.length) selected = matches.length ? matches : await exactSearch(read,name)
  if (!selected.length) return {state:'missing'}
  if (selected.length > 1) return {state:'ambiguous', candidates:selected.slice(0,5).map(([uid,label])=>({uid,label:label.slice(0,80)}))}
  const [[uid,label]] = selected
  const master = await read(live+'live_user/v1/Master/info?uid='+uid)
  const roomId = master.data?.room_id
  const info = master.data?.info
  if (!label || label.length > 80 || master.code !== 0 || !validId(roomId) || info?.uid !== uid || info.uname !== label) return {state:'unknown'}
  const room = await read(live+'room/v1/Room/get_info?room_id='+roomId)
  const data = room.data
  if (room.code !== 0 || data?.uid !== uid || data.room_id !== roomId || ![0,1,2].includes(data.live_status)) return {state:'unknown'}
  return {state:'verified', anchorName:label, uid, roomId, status:['offline','live','replay'][data.live_status], fetchedAtEpochMs:Date.now()}
}

export async function namedLive(engine, name) {
  await engine.launch('background')
  return resolveLive(stationReader(engine.context,engine.sites),name)
}
