import { roleTree } from './accessibility.mjs'
import { randomUUID } from 'node:crypto'
import { release } from './observe.mjs'
import { protectLoginRedirects } from './login-redirects.mjs'
import { settlePage, trackPageReads } from './page-readiness.mjs'
import { captureFrame, permittedDocument, sameFrame, viewportClip } from './visual-frame.mjs'
import { visualGesture } from './visual-action.mjs'

const life=120000
const previous=new WeakMap()
const tickets=new WeakMap()
const stale=()=>{throw Error('BROWSER_STALE')}

export async function clearVisual(engine) {
  const prior=tickets.get(engine)
  if (!prior) return
  tickets.delete(engine)
  clearTimeout(prior.timeout)
  await prior.frame.dispose().catch(()=>{})
}

function authorize(engine,request,age) {
  const {origin,tabId,observationId}=request
  if (!engine.sites.includes(origin) || !engine.interactions.includes(origin)) throw Error('BROWSER_SITE_PERMISSION')
  const page=engine.pages.get(tabId), observed=engine.observations.get(tabId)
  if (engine.mode!=='background' || engine.recorder || engine.taskSite!==origin || !page || page.isClosed() ||
      new URL(page.url()).origin!==origin || !observed || observed.observationId!==observationId ||
      observed.url!==page.url() || observed.value.origin!==origin || observed.value.tabId!==tabId ||
      observed.navigation?.revision!==engine.navigation.revision(page) || Date.now()-observed.created>age ||
      observed.value.loading || observed.value.loginState && observed.value.loginState!=='continued') stale()
  return {page,observed}
}

async function capture(engine,request) {
  await clearVisual(engine)
  const {page,observed}=authorize(engine,request,60000)
  const clip=viewportClip(page,request.clip)
  const structure=request.clip?[]:await roleTree(page)
  const result=await captureFrame(page,request.origin,clip,observed)
  try {
    if (authorize(engine,request,60000).observed!==observed) stale()
    const ticket=randomUUID()
    const timeout=setTimeout(()=>{ if(tickets.get(engine)?.ticket===ticket) void clearVisual(engine) },life)
    timeout.unref()
    const {frame,info,hash,image}=result
    // Keep the digest and in-page identities, never the screenshot or OCR.
    tickets.set(engine,{ticket,frame,info,hash,observed,page,timeout,expires:Date.now()+life})
    const last=previous.get(page)
    previous.set(page,hash)
    return {ticket,structure,observationId:observed.observationId,width:clip.width,height:clip.height,
      mime:'image/png',imageBase64:image.toString('base64'),candidates:info.candidates,
      masked:info.masks.length,changed:!!last && last!==hash}
  } catch(error) {
    await result.frame.dispose().catch(()=>{})
    throw error
  }
}

async function dispatch(engine,request) {
  const prior=tickets.get(engine)
  if (!prior || prior.ticket!==request.ticket) stale()
  // Consume before any async work, also on rejection and uncertain delivery.
  tickets.delete(engine)
  clearTimeout(prior.timeout)
  const {page,observed}=prior
  const {origin,tabId}=request
  const popups=new Set()
  const capturePopup=popup=>popups.add(popup)
  let fresh,started=false,reads
  try {
    if (request.confirmed!==true) throw Error('BROWSER_ACTION_BLOCKED')
    const guard=()=>{
      if (Date.now()>=prior.expires || authorize(engine,request,life+60000).observed!==observed || engine.pages.get(tabId)!==page) stale()
    }
    guard()
    await protectLoginRedirects(page,origin)
    const review=request.action==='review'
    fresh=await captureFrame(page,origin,prior.info.clip,observed)
    if (fresh.hash!==prior.hash || !await sameFrame(prior.frame,fresh.frame)) stale()
    guard()
    if (review) {
      if (['key','targetId','x','y','toX','toY'].some(k=>request[k]!=null)) throw Error('BROWSER_ARGUMENT')
      return {actionStatus:'reviewed',changed:false}
    }
    // Sample the drawing before the full approved preview is revalidated.
    // Its clipped rectangle excludes unrelated hover styles elsewhere.
    const watchDrawing=async rect=>{
      const digest=async()=>{
        guard()
        const sample=await captureFrame(page,origin,rect,observed)
        try { return sample.hash }
        finally { await sample.frame.dispose().catch(()=>{}) }
      }
      const baseline=await digest()
      const bound=await captureFrame(page,origin,prior.info.clip,observed)
      try {
        if (bound.hash!==prior.hash || !await sameFrame(prior.frame,bound.frame)) stale()
      } finally { await bound.frame.dispose().catch(()=>{}) }
      return async()=>{
        if (await digest()!==baseline) return false
        await new Promise(resolve=>setTimeout(resolve,50))
        return await digest()===baseline
      }
    }
    const gesture=await visualGesture(page,fresh,request,observed,guard,watchDrawing)
    guard()
    page.on('popup',capturePopup)
    reads=trackPageReads(page,origin)
    engine.readOnlyAction=true
    engine.readOnlyPages.add(page)
    started=true
    if (await gesture()==='moved') {
      guard()
      if (popups.size) throw Error('BROWSER_ACTION_UNKNOWN')
      return {actionStatus:'moved',changed:true}
    }
    await settlePage(page,{minimum:350,timeout:4500,quiet:reads.quiet})
    if (popups.size || !await permittedDocument(page,origin)) throw Error('BROWSER_ACTION_UNKNOWN')
    const moved=page.url()!==observed.url || observed.navigation.revision!==engine.navigation.revision(page)
    let changed=moved
    if (!moved) {
      const after=await captureFrame(page,origin,prior.info.clip,observed)
      try { changed=after.hash!==prior.hash }
      finally { await after.frame.dispose().catch(()=>{}) }
    }
    if (popups.size) throw Error('BROWSER_ACTION_UNKNOWN')
    engine.navigation.record(page,observed,page,origin,tabId)
    return {actionStatus:'dispatched',changed}
  } catch(error) {
    if (started) throw Error('BROWSER_ACTION_UNKNOWN')
    throw error
  } finally {
    if (started) {
      engine.readOnlyAction=false
      page.off('popup',capturePopup)
      reads.stop()
      if (engine.observations.get(tabId)===observed) engine.observations.delete(tabId)
      await release(observed)
      await Promise.all([...popups].map(popup=>popup.close().catch(()=>{})))
    }
    await prior.frame.dispose().catch(()=>{})
    await fresh?.frame.dispose().catch(()=>{})
  }
}

export async function visualWorkflow(engine,request) {
  try {
    return await (request.kind==='visual_capture'?capture(engine,request):dispatch(engine,request))
  } catch(error) {
    if (/^BROWSER_(?:STALE|SITE_PERMISSION|ACTION_BLOCKED|ACTION_UNKNOWN|ARGUMENT)$/.test(error.message)) throw error
    throw Error('BROWSER_STALE')
  }
}
