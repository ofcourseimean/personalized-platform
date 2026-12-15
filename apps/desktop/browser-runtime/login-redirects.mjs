import { networkPolicy } from './policy.mjs'

// Playwright route handlers do not re-run for HTTP redirects. An internal
// response-stage guard checks Location BEFORE the browser can forward a login
// POST (307/308) or navigate elsewhere. No response bodies/credentials are read.
const installed=new WeakMap()
const redirectObservers = new WeakMap()

export function observeManagedRedirects(page, observer) {
  redirectObservers.set(page, observer)
  return () => { if (redirectObservers.get(page) === observer) redirectObservers.delete(page) }
}

export async function protectLoginRedirects(page,site,provider,allowNavigation) {
  if(installed.has(page))return installed.get(page)
  const start=(async()=>{
    const session=await page.context().newCDPSession(page),policy=networkPolicy(provider?[site,provider]:[site])
    session.on('Fetch.requestPaused',event=>{
      void (async()=>{
        const params={requestId:event.requestId}
        try{
          const location=event.responseHeaders?.find(header=>header.name.toLowerCase()==='location')?.value
          if(event.responseStatusCode>=300&&event.responseStatusCode<400&&location){
            const next=new URL(location,event.request.url).href
            if(provider && !['GET','HEAD'].includes(event.request.method)
              && new URL(next).origin!==new URL(event.request.url).origin
              && ![302,303].includes(event.responseStatusCode))
              return await session.send('Fetch.failRequest',{...params,errorReason:'BlockedByClient'})
            if (allowNavigation && event.resourceType === 'Document' &&
                !allowNavigation(new URL(next), [301,302,303].includes(event.responseStatusCode) ? 'GET' : event.request.method))
              return await session.send('Fetch.failRequest',{...params,errorReason:'BlockedByClient'})
            redirectObservers.get(page)?.({ main:event.resourceType==='Document', url: event.request.url, method: event.request.method, status: event.responseStatusCode, location: next })
            return await policy({
              request:()=>({url:()=>next,isNavigationRequest:()=>event.resourceType==='Document'||!['GET','HEAD','OPTIONS'].includes(event.request.method)}),
              continue:()=>session.send('Fetch.continueResponse',params),
              abort:()=>session.send('Fetch.failRequest',{...params,errorReason:'BlockedByClient'}),
            })
          }
          await session.send('Fetch.continueResponse',params)
        }catch{await session.send('Fetch.failRequest',{...params,errorReason:'BlockedByClient'}).catch(()=>{})}
      })()
    })
    try{await session.send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Response'}]})}
    catch(error){await session.detach().catch(()=>{});throw error}
  })()
  installed.set(page,start);return start
}

// Only classify a blocked entry navigation. Never carry the redirect URL,
// parameters or account across the boundary into a task or login window.
export async function openEntry(page,site,target,timeout=15000) {
  await protectLoginRedirects(page,site)
  let authentication=false
  const release=observeManagedRedirects(page,event=>{
    const url=new URL(event.location)
    if(event.main && url.protocol==='https:' && url.origin!==site &&
      /(?:^|[./_-])(?:auth|oauth2?|login|signin|sso|cas|id)(?:[./_-]|$)/i.test(url.hostname+url.pathname)) authentication=true
  })
  try {
    await page.goto(target,{waitUntil:'domcontentloaded',timeout})
  } catch {
    throw Error(authentication?'BROWSER_MANAGED_LOGIN':'BROWSER_PAGE_OPEN')
  } finally { release() }
}
