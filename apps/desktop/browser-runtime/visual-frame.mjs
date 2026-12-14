import { createHash } from 'node:crypto'
import { ordinaryPage, safeAddress } from './return-navigation.mjs'

const privateAreas = [
  'form','input','textarea','select','[contenteditable]','[role=textbox]','[role=searchbox]',
  'iframe','frame','object','embed','video','[data-private]','[data-sensitive]','[autocomplete]',
  '[id*=password i]','[id*=secret i]','[id*=token i]','[class*=credential i]',
  '[class*=private i]','[class*=secret i]','[class*=qrcode i]','[class*=captcha i]',
].join(',')
const auth = 'input[type=password]:visible,input[autocomplete=one-time-code]:visible,[id*=captcha i]:visible,[class*=captcha i]:visible'
export const unit = value => typeof value==='number' && Number.isFinite(value) && value>=0 && value<=1
export function viewportClip(page,clip) {
  const size=page.viewportSize()
  if (!size || size.width>4096 || size.height>4096) throw Error('BROWSER_ACTION_BLOCKED')
  if (clip==null) return {x:0,y:0,...size}
  const {x,y,width,height}=clip
  if (![x,y,width,height].every(unit) || x+width>1 || y+height>1) throw Error('BROWSER_ARGUMENT')
  const left=Math.ceil(x*size.width), top=Math.ceil(y*size.height)
  const right=Math.floor((x+width)*size.width), bottom=Math.floor((y+height)*size.height)
  if (right<=left || bottom<=top) throw Error('BROWSER_ARGUMENT')
  return {x:left,y:top,width:right-left,height:bottom-top}
}

// This function runs in the document. Only the safe metadata in "info"
// crosses to the caller. Node identities stay pinned to the captured DOM.
function scan({site,clip,privateAreas,refs}) {
  if (self.origin!==site || !document.body || document.readyState==='loading' ||
      visualViewport?.scale!==1 || clip.x+clip.width>innerWidth || clip.y+clip.height>innerHeight) return
  const secrets=/密码\s*[:：]|验证码\s*[:：]?\s*\d|安全码|动态口令|私钥|银行卡号|信用卡号|身份证号|[\d -]{15,22}\d|(?:password|api[ _-]?key|secret|passcode|access[ _-]?token)\s*[:=]|bearer\s+[\w.-]+|\bsk-[a-z0-9_-]{16,}/i
  const text=document.body.innerText
  if (text.length>250000 || secrets.test(text)) return
  const visible=node=>node?.isConnected && !node.closest('[hidden],[inert],[aria-hidden=true],[aria-disabled=true],:disabled') &&
    node.checkVisibility({opacityProperty:true,visibilityProperty:true}) && node.getClientRects().length
  const intersect=box=>{
    const x=Math.max(clip.x,Math.ceil(box.left)), y=Math.max(clip.y,Math.ceil(box.top))
    const right=Math.min(clip.x+clip.width,Math.floor(box.right)), bottom=Math.min(clip.y+clip.height,Math.floor(box.bottom))
    return right>x && bottom>y ? {x,y,width:right-x,height:bottom-y} : undefined
  }
  const masks=[...document.querySelectorAll(privateAreas)]
  if(masks.length>500) return
  const masked=masks.map(node=>intersect(node.getBoundingClientRect())).filter(Boolean)
  const candidates=[],nodes=[],scrolls=new Map()
  const prohibited=/登录|登入|注销|退出|账号|账户|密码|验证码|支付|付款|转账|交易|提交|确认预约|购买|删除|清空|回复|发送|上传|授权|保存|签署|同意|下单|领取|取消预约|预约座位|captcha|password|login|log.?out|sign.?in|sign.?out|account|credential|delete|purchase|payment|transfer|submit|send|authorize|confirm|unsubscribe|booking|reserve|checkout/i
  function add(node,name,role,ref) {
    if (nodes.length>=100 || !visible(node) || node.closest(privateAreas) || node.querySelector(privateAreas) ||
        node.closest('a[download],a[target=_blank],[draggable=true],.seat,[data-seat]') ||
        secrets.test(name) || prohibited.test(name+' '+node.getAttribute('title'))) return
    const rect=intersect(node.getBoundingClientRect())
    if (!rect || rect.width<3 || rect.height<3) return
    const cx=rect.x+rect.width/2,cy=rect.y+rect.height/2
    const hit=document.elementFromPoint(cx,cy)
    if (!hit || !node.contains(hit) || hit.closest(privateAreas)) return
    if (nodes.some(item=>item.node===node)) return
    for (let parent=node;parent;parent=parent.parentElement) {
      if (parent.scrollLeft || parent.scrollTop) scrolls.set(parent,[parent.scrollLeft,parent.scrollTop])
    }
    nodes.push({node,ref,rect})
    candidates.push({id:nodes.length,role,name:name.slice(0,150),
      x:(rect.x-clip.x)/clip.width,y:(rect.y-clip.y)/clip.height,width:rect.width/clip.width,height:rect.height/clip.height})
  }
  for (const {node,name,ref} of refs) {
    const role=node.getAttribute('role')
    add(node,name,['button','tab','link','menuitem','gridcell','option'].includes(role)?role:node.tagName==='A'?'link':'button',ref)
  }
  // A separate, confirmed surface permits interaction with drawings, not
  // arbitrary pixels on a form or the booking adapter's guarded seat page.
  const drawings=document.querySelectorAll('canvas,svg[role=img],svg[aria-label]')
  for (const node of [...drawings].slice(0,100)) {
    if (node.closest('a,button,[role=button],[role=link],[role=dialog]') || node.querySelector('a,[role=button]')) continue
    const role=node.tagName.toLowerCase()
    const name=(node.getAttribute('aria-label') || node.getAttribute('title') || node.querySelector('title')?.textContent ||
      (role==='canvas'?'画布':'图形')).trim().replace(/\p{Cc}/gu,' ')
    add(node,name,role,null)
  }
  return {root:document.documentElement,focus:document.activeElement,nodes,info:{
    masks:masked,candidates,scroll:[scrollX,scrollY,innerWidth,innerHeight],scrolls:[...scrolls.values()],clip,
  }}
}

export async function permittedDocument(page,site) {
  const url=page.url()
  return safeAddress(url,site) && !/^\/(?:home\/)?web\/seat[23]?(?:\/|$)/.test(new URL(url).pathname) &&
    await ordinaryPage(page,site,url) && !await page.locator(auth).count()
}
export async function sameFrame(frame,other) {
  return frame.evaluate((a,b)=>Boolean(a && b && a.root===b.root && a.focus===b.focus &&
    a.nodes.length===b.nodes.length && a.nodes.every(({node},i)=>node===b.nodes[i].node) &&
    JSON.stringify(a.info)===JSON.stringify(b.info)),other).catch(()=>false)
}
export async function captureFrame(page,site,clip,observation) {
  if (!await permittedDocument(page,site)) throw Error('BROWSER_ACTION_BLOCKED')
  const refs=[]
  for (const [ref,item] of observation?.refs??[]) {
    if (item.frame===page.mainFrame() && ['navigate','invoke'].includes(item.info?.operation) && !item.info.opensTab)
      refs.push({node:item.handle,name:item.info.name,ref})
  }
  const sample=()=>page.evaluateHandle(scan,{site,clip,privateAreas,refs})
  const frame=await sample()
  let complete=false
  try {
    const info=await frame.evaluate(value=>value?.info)
    if (!info) throw Error('BROWSER_ACTION_BLOCKED')
    const image=await page.screenshot({type:'png',scale:'css',clip,timeout:3500,caret:'hide',
      mask:[page.locator(privateAreas)],maskColor:'#253145'})
    if (image.length>4125000 || image.readUInt32BE(16)!==clip.width || image.readUInt32BE(20)!==clip.height)
      throw Error('BROWSER_ACTION_BLOCKED')
    const after=await sample()
    try {
      if (!await sameFrame(frame,after) || !await permittedDocument(page,site)) throw Error('BROWSER_STALE')
    } finally { await after.dispose().catch(()=>{}) }
    const hash=createHash('sha256').update(image).update(JSON.stringify(info)).digest('hex')
    complete=true
    return {hash,frame,image,info}
  } finally { if(!complete) await frame.dispose().catch(()=>{}) }
}
