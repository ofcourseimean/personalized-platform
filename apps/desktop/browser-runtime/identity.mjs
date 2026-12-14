// A provider is not a browsable site. Only a fresh, short-lived page may
// follow this pair. The agent never gets a tab, response body or callback URL.
import { loginEntry, waitForAccount } from './account-evidence.mjs'
import { networkPolicy } from './policy.mjs'
import { protectLoginRedirects } from './login-redirects.mjs'
import { continueLogin } from './login.mjs'
import { settlePage } from './page-readiness.mjs'

const providers = new Map([['https://seat.lib.tsinghua.edu.cn', {
  origin:'https://id.tsinghua.edu.cn',
  path:/^\/do\/off\/ui\/auth\/login\/form\//,
  service:'图书馆座位预约系统',
}]])
export const identityProvider = site => providers.get(site)

export async function identityLogin(engine, site, entry) {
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
    await page.goto(entry,{waitUntil:'domcontentloaded',timeout:8000})
    // The service may expose a login link instead of redirecting directly.
    if (new URL(page.url()).origin===site) {
      const evidence=await waitForAccount(page,site)
      if(evidence==='active')return 'continued'
      if(evidence!=='entry')return 'managed_needs_user'
      const link=loginEntry(page)
      if (await link.count()!==1 || !await link.isVisible())return 'managed_needs_user'
      const href=await link.getAttribute('href')
      if(href && !/^(?:#|javascript:void\(0\);?)$/i.test(href)) {
        const url=new URL(href,page.url())
        if (url.username || url.password || !(url.origin===site && /(?:login|auth|sso)/i.test(url.pathname)
          || url.origin===provider.origin && provider.path.test(url.pathname)))return 'managed_needs_user'
        await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:8000})
      } else {
        // JS-only login entry. Only a safe navigation can leave the site.
        if(await link.evaluate(node=>!!node.closest('form')) ||
          !await link.and(page.getByRole('button',{name:/^登\s*录$/}).or(page.getByRole('link',{name:/^登\s*录$/}))).count())return 'managed_needs_user'
        await link.click({timeout:2500})
        await page.waitForURL(url=>url.origin===provider.origin || url.href!==entry,{timeout:3500})
      }
    }
    await settlePage(page,{timeout:3500})
    const url=new URL(page.url())
    if(url.origin===site)return 'continued'
    if(url.origin!==provider.origin || !provider.path.test(url.pathname))return 'managed_needs_user'
    const expected=()=>page.url()===url.href && page.evaluate(name=>
      document.body.innerText.replace(/\s/g,'').includes('您即将登录'+name),provider.service)
    if(!await expected())return 'managed_needs_user'
    const state=await continueLogin(page,provider.origin,true,attempts,site,expected)
    return state==='continued' && new URL(page.url()).origin!==site ? 'managed_pending' : state??'managed_needs_user'
  } catch {
    return attempts.has(site)?'managed_pending':'managed_needs_user'
  } finally {
    await page.close().catch(()=>{})
  }
}
