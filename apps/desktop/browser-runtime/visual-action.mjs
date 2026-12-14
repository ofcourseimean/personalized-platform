import { describeElement } from './control-dom.mjs'
import { unit } from './visual-frame.mjs'

const keys=new Set(['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Escape','Tab','PageDown','PageUp'])
const invalid=()=>{throw Error('BROWSER_ARGUMENT')}
function pointer(info,request) {
  const {action,key,targetId,x,y,toX,toY}=request
  if (action==='key') {
    if (!keys.has(key) || [targetId,x,y,toX,toY].some(v=>v!=null)) invalid()
    return {key}
  }
  if (key!=null || !['click','hover','drag'].includes(action)) invalid()
  const {clip}=info
  const point=(x,y)=>{
    if (!unit(x) || !unit(y)) invalid()
    return {x:clip.x+Math.min(clip.width-1,Math.floor(x*clip.width)),y:clip.y+Math.min(clip.height-1,Math.floor(y*clip.height))}
  }
  const candidate=info.candidates.find(c=>c.id===targetId)
  if (targetId!=null && (!candidate || x!=null || y!=null)) invalid()
  const start=candidate?point(candidate.x+candidate.width/2,candidate.y+candidate.height/2):point(x,y)
  if (action!=='drag' && (toX!=null || toY!=null)) invalid()
  const end=action==='drag'?point(toX,toY):undefined
  if (end && Math.hypot(start.x-end.x,start.y-end.y)<3) invalid()
  return {start,end,targetId}
}

function resolveTarget({nodes,focus,root,info},input) {
  if (root!==document.documentElement || focus!==document.activeElement ||
      String(info.scroll)!==String([scrollX,scrollY,innerWidth,innerHeight])) return
  if (input.key) {
    const index=nodes.findIndex(entry=>entry.node===focus)
    if (focus!==document.body && focus!==root && index<0) return
    return {key:true,index,ref:nodes[index]?.ref}
  }
  const hit=({x,y})=>{
    if (info.masks.some(rect=>x>=rect.x && y>=rect.y && x<rect.x+rect.width && y<rect.y+rect.height)) return -1
    const top=document.elementFromPoint(x,y)
    if (!top || top.closest('form,input,textarea,select,[contenteditable],[inert],[aria-disabled=true],:disabled,iframe')) return -1
    const matches=nodes.flatMap(({node,rect},index)=>{
      if (!node.contains(top) || x<rect.x || y<rect.y || x>=rect.x+rect.width || y>=rect.y+rect.height) return []
      const live=node.getBoundingClientRect()
      if (x<live.left || x>=live.right || y<live.top || y>=live.bottom ||
          !node.checkVisibility({opacityProperty:true,visibilityProperty:true})) return []
      return [index]
    })
    return matches.length===1?matches[0]:-1
  }
  const index=hit(input.start)
  if (index<0 || input.targetId!=null && input.targetId!==index+1) return
  const {node,ref}=nodes[index]
  if (input.end) {
    if (ref || node.tagName!=='CANVAS') return
    for(let i=1;i<=16;i++){
      const x=input.start.x+(input.end.x-input.start.x)*i/16
      const y=input.start.y+(input.end.y-input.start.y)*i/16
      if (hit({x,y})!==index) return
    }
  }
  return {index,ref,rect:nodes[index].rect,drawing:node.matches('canvas,svg') || !!node.querySelector('canvas,svg')}
}

// Even a user-approved coordinate must hit one unmasked, permitted element.
// Re-use the ordinary control classifier for links/buttons at dispatch.
export async function visualGesture(page,frame,request,observation,guard,watchDrawing) {
  const input=pointer(frame.info,request)
  const check=()=>frame.frame.evaluate(resolveTarget,input).catch(()=>null)
  const target=await check()
  if (!target) throw Error('BROWSER_ACTION_BLOCKED')
  const verify=async()=>{
    if (target.ref) {
      const ref=observation.refs.get(target.ref)
      const live=await ref?.handle.evaluate(describeElement).catch(()=>null)
      if (!live || JSON.stringify(live)!==JSON.stringify(ref.info)) throw Error('BROWSER_STALE')
    }
    const live=await check()
    if (!live || live.index!==target.index) throw Error('BROWSER_STALE')
  }
  await verify()
  const unchanged=target.drawing&&request.action!=='hover' ? await watchDrawing(target.rect) : null
  return async()=>{
    if (input.key) return page.keyboard.press(input.key)
    const {start,end}=input
    await page.mouse.move(start.x,start.y)
    if (request.action==='hover') return
    // Drawings can change their internal targets without replacing a DOM node.
    // A changed preview consumes this gesture. Never continue on a new frame.
    if (unchanged) {
      guard()
      if (!await unchanged()) return 'moved'
    }
    // Moving the cursor can open a menu or obscure the actual target.
    await verify()
    guard()
    await page.mouse.down()
    try {
      if (end) await page.mouse.move(end.x,end.y,{steps:16})
    } finally { await page.mouse.up() }
  }
}
