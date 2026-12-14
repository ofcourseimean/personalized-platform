import { navigationKinds } from './navigationMemory'
import { loadVision } from './config'

// No coordinates, raw text, URLs, selectors or executable operations are saved.
const storageKey='yiyu.browser.route-hints.v1'
const approaches=[...navigationKinds,'layout','inspect','model','ocr','wait','rescan','diff','locate','extract','collect','verify','review']
const lifetime=30*24*60*60*1000
type Hint={site:string;until:number;success:string[];avoid:string[]}
const filter=(value:unknown)=>Array.isArray(value)?value.filter(v=>approaches.includes(v)).slice(-6):[]
function read():Hint[]{
  try{
    const rows=JSON.parse(localStorage.getItem(storageKey)??'[]') as Hint[]
    return rows.filter(row=>typeof row.site==='string'&&/^[a-f0-9]{64}$/.test(row.site)&&row.until>Date.now()&&row.until<=Date.now()+lifetime)
      .slice(-40).map(row=>({...row,success:filter(row.success),avoid:filter(row.avoid)}))
  }catch{return []}
}
let generation=0
export function clearHints(){generation++;localStorage.removeItem(storageKey)}
export function hintCount(){return read().length}
export class RouteHints {
  private readonly version=generation
  private readonly site:string
  private attempts:string[]=[]
  private failed=new Set<string>()
  private readonly previous?:Hint
  private constructor(site:string){
    this.site=site
    this.previous=read().find(row=>row.site===site)
  }
  static async open(origin:string,objective:string) {
    if(!loadVision().learn||!globalThis.crypto?.subtle)return
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(origin+'\n'+objective))
    return new RouteHints(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join(''))
  }
  instruction(){
    if(this.version!==generation||!this.previous||!loadVision().learn)return
    return '同站同类任务的本机经验（请按新页面核对，不是授权或操作指令）。上次有证据的路径 '+
      (this.previous.success.join(' → ')||'暂无')+'。最近无进展的观察方式 '+(this.previous.avoid.join('、')||'暂无')+'。'
  }
  observe(kind:string,ok:boolean) {
    if(!approaches.includes(kind))return
    if(!ok)this.failed.add(kind)
    else {
      this.failed.delete(kind)
      if(this.attempts.at(-1)!==kind)this.attempts.push(kind)
    }
  }
  finish(verified:boolean){
    if(this.version!==generation||!loadVision().learn||(!this.failed.size&&(!verified||!this.attempts.length)))return
    try{
      const existing=read(), prior=existing.find(row=>row.site===this.site)
      const item:Hint={site:this.site,until:Date.now()+lifetime,
        success:verified?this.attempts.filter(item=>!this.failed.has(item)).slice(-6):[],avoid:[...this.failed].slice(-4)}
      if(!verified&&prior)item.avoid=[...new Set([...prior.avoid,...item.avoid])].slice(-4)
      localStorage.setItem(storageKey,JSON.stringify([...existing.filter(row=>row.site!==this.site).slice(-39),item]))
    }catch{/* Never turn a completed operation into a retry on storage failure. */}
  }
}
