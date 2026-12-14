// A provider is not a browsable site. Only a fresh, short-lived page may
// follow this pair. The agent never gets a tab, response body or callback URL.
import { loginEntry, waitForAccount } from './account-evidence.mjs'
import { networkPolicy } from './policy.mjs'
import { protectLoginRedirects } from './login-redirects.mjs'
import { continueLogin } from './login.mjs'

const providers = new Map([['https://seat.lib.tsinghua.edu.cn', {
  origin:'https://id.tsinghua.edu.cn',
  path:/^\/do\/off\/ui\/auth\/login\/form\//,
  service:'图书馆座位预约系统',
}]])
export const identityProvider = site => providers.get(site)

// Browser observations still use the existing protocol's restricted state vocabulary.
export async function identityLogin(engine,site,entry) {
  const result=await libraryIdentity(engine,site,entry,performance.now()+24000)
  return result.startsWith('library_')?'managed_needs_user':result
}

export async function libraryIdentity(engine,site,entry,deadline) {
  const budget=limit=>Math.max(1,Math.min(limit,Math.floor(deadline-performance.now())))
  let stage='entry'
  const provider=identityProvider(site)
  if (!provider || !engine.identities?.includes(site) || !engine.logins?.includes(site)
      || !engine.interactions.includes(site)) return 'managed_login'
  const attempts=engine.loginAttempts
  if (attempts.has(site)) return 'managed_pending'
  const page=await (engine.newTaskPage?.() ?? engine.context.newPage())
  try {
    const origins=[site,provider.origin]
    const policy=networkPolicy(origins)
    await protectLoginRedirects(page,site,provider.origin)
    let submitted=false
    await page.route('**/*',route=>{
      const request=route.request()
      const target=new URL(request.url())
      const read=['GET','HEAD','OPTIONS'].includes(request.method())
      if (!read && (submitted || request.method()!=='POST' || target.origin!==provider.origin ||
          new URL(page.url()).origin!==provider.origin || request.frame()!==page.mainFrame() || !attempts.has(site)))
        return route.abort('blockedbyclient')
      if(request.isNavigationRequest() && request.frame()!==page.mainFrame())return route.abort('blockedbyclient')
      if (!read)submitted=true
      return policy(route)
    })
    await page.goto(entry,{waitUntil:'domcontentloaded',timeout:budget(15000)})
    if (new URL(page.url()).origin===site) {
      const evidence=await waitForAccount(page,site)
      if(evidence==='active')return 'continued'
      if(evidence==='conflict')return 'library_conflict'
      if(evidence==='challenge'||evidence==='form')return 'library_form'
      if(evidence!=='entry')return 'library_unknown'
      const link=loginEntry(page)
      const count=await link.count()
      if(count!==1 || !await link.isVisible())return count>1?'library_multiple':'library_missing'
      const href=await link.getAttribute('href',{timeout:budget(1500)})
      stage='navigation'
      if(href && !/^(?:#|javascript:void\(0\);?)$/i.test(href)) {
        const url=new URL(href,page.url())
        if (url.username || url.password || !(url.origin===site && /(?:login|auth|sso)/i.test(url.pathname)
          || url.origin===provider.origin && provider.path.test(url.pathname)))return 'library_destination'
        await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:budget(20000)})
      } else {
        const button=await link.elementHandle({timeout:budget(1500)})
        if(!button || !await button.evaluate(node=>!node.closest('form') && /^登\s*录$/.test(
          (node.getAttribute('aria-label')??node.innerText).trim()) &&
          /^(?:#|javascript:void\(0\);?)?$/i.test(node.getAttribute('href')??'')))return 'library_destination'
        // Try actionability without dispatching. Once the real click has begun,
        // a timeout is not evidence that nothing happened.
        stage='obscured'
        await button.click({trial:true,timeout:budget(8500)})
        if(await link.count()!==1 || !await link.evaluate((n,b)=>n===b && !n.closest('form'),button,{timeout:budget(1200)})
          || await button.getAttribute('href')!==href || page.url()!==entry)return 'library_changed'
        stage='navigation'
        const arrival=page.waitForURL(url=>url.origin===provider.origin || url.href!==entry,
          {waitUntil:'domcontentloaded',timeout:budget(20000)}).then(()=>true,()=>false)
        await button.click({timeout:budget(2500),noWaitAfter:true}).catch(()=>{})
        if(!await arrival)return 'library_navigation'
      }
    }
    stage='provider'
    const url=new URL(page.url())
    if(url.origin===site)return 'continued'
    if(url.origin!==provider.origin || !provider.path.test(url.pathname))return 'library_destination'
    const expected=()=>page.url()===url.href && page.evaluate(name=>
      document.body?.innerText.replace(/\s/g,'').includes('您即将登录'+name)===true,provider.service)
    const until=performance.now()+budget(3000)
    while(!await expected()){
      if(performance.now()>=until || page.url()!==url.href)return 'library_service'
      await page.waitForTimeout(150)
    }
    stage='form'
    const state=await continueLogin(page,provider.origin,true,attempts,site,expected,deadline)
    if(attempts.has(site) && (state!=='continued'||new URL(page.url()).origin!==site))return 'managed_pending'
    return state==='managed_needs_user'?'library_changed':state??'library_no_form'
  } catch {
    return attempts.has(site)?'managed_pending':'library_'+stage
  } finally {
    await page.close().catch(()=>{})
  }
}
