import { networkPolicy } from './policy.mjs'
import { protectLoginRedirects } from './login-redirects.mjs'
import { continueLogin } from './login.mjs'
import { inspectLogin } from './login-dom.mjs'

export const learningSite = 'https://learn.tsinghua.edu.cn'
const provider = 'https://id.tsinghua.edu.cn'
const formPath = '/do/off/ui/auth/login/form/bb5df85216504820be7bba2b0ae1535b/0'
const formUrl = provider + formPath
const single = '/do/off/ui/auth/login/checkSingle'
const check = '/do/off/ui/auth/login/check'
const callback = '/f/j_spring_security_thauth_roaming_entry'

export function learningAuthorized(engine) {
  return [engine.sites, engine.interactions, engine.logins, engine.identities].every(sites => sites?.includes(learningSite))
}

// A previously confirmed sign-in may offer an explicit single sign-on form.
// It cannot accept a password, account choice or interactive challenge here.
function sessionButton() {
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden'
  const candidates = [...document.forms].filter(form =>
    form.method === 'post' && form.action === 'https://id.tsinghua.edu.cn/do/off/ui/auth/login/checkSingle'
    && !form.target && ![...form.elements].some(el => visible(el) && !['hidden','submit','button','checkbox'].includes(el.type)))
  if (candidates.length !== 1) return null
  const buttons = [...candidates[0].querySelectorAll('button,input[type=submit],a')].filter(node =>
    visible(node) && !node.matches(':disabled,[formaction],[formmethod],[formtarget],[href],[target],[aria-disabled=true]') &&
    /^(?:登录|继续登录|确认登录)$/.test((node.innerText || node.getAttribute('aria-label') || '').replace(/\s/g,'')))
  return buttons.length === 1 ? buttons[0] : null
}

async function confirmSession(page, attempts, expected, budget) {
  const handle = await page.evaluateHandle(sessionButton)
  try {
    const button = handle.asElement()
    if (!button) return 'managed_needs_user'
    await button.click({trial:true,timeout:budget(1500)})
    if (!await expected() || (await page.evaluate(inspectLogin)).status !== 'none') return 'managed_needs_user'
    const fresh = await page.evaluateHandle(sessionButton)
    try {
      if (!await fresh.evaluate((current, prior) => current === prior, button)) return 'managed_needs_user'
    } finally { await fresh.dispose() }
    attempts.add(learningSite)
    const arrival = page.waitForURL(url => url.origin === learningSite,
      {timeout:budget(8000),waitUntil:'domcontentloaded'}).then(()=>true,()=>false)
    await button.click({timeout:budget(2200),noWaitAfter:true}).catch(()=>{})
    return await arrival ? 'continued' : 'managed_pending'
  } finally { await handle.dispose().catch(()=>{}) }
}

// The service and destination are fixed, never derived from a model or a link.
// Return only an outcome; the caller must still read the authorized course page.
export async function learningIdentity(engine, deadline) {
  if (!learningAuthorized(engine)) return 'managed_login'
  const attempts = engine.loginAttempts
  if (attempts.has(learningSite)) return 'managed_pending'
  const page = await engine.newTaskPage()
  const budget = ms => Math.max(1, Math.min(ms, Math.floor(deadline - performance.now())))
  let dispatched = false, returned = false
  const navigation = (target, method) => {
    if (target.username || target.password) return false
    if (target.origin === provider) {
      if (returned) return false
      if (method === 'GET') return target.href === formUrl
      if (method !== 'POST' || dispatched || !attempts.has(learningSite) ||
        page.url() !== formUrl || ![check, single].includes(target.pathname)) return false
      dispatched = true
      return true
    }
    if (target.origin !== learningSite || method !== 'GET') return false
    if (!returned && target.pathname !== callback) return false
    returned = true
    return true
  }
  try {
    const policy = networkPolicy([learningSite, provider])
    await protectLoginRedirects(page, learningSite, provider, navigation)
    await page.route('**/*', route => {
      const request = route.request()
      if (request.isNavigationRequest() || !['GET','HEAD','OPTIONS'].includes(request.method())) {
        if (request.frame() !== page.mainFrame() || !navigation(new URL(request.url()), request.method()))
          return route.abort('blockedbyclient')
      }
      return policy(route)
    })
    await page.goto(formUrl,{waitUntil:'domcontentloaded',timeout:budget(9000)})
    const resumed = () => returned && new URL(page.url()).origin === learningSite
    if (resumed()) return 'continued'
    const expected = async () => page.url() === formUrl && page.evaluate(() =>
      [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')].some(el =>
        el.getClientRects().length && el.innerText.replace(/\s+/g,'') === '您即将登录网络学堂2018'))
    const until = performance.now() + budget(2500)
    while (!await expected()) {
      if (resumed()) return 'continued'
      if (performance.now() >= until) return 'managed_needs_user'
      await page.waitForTimeout(120)
    }
    const state = await continueLogin(page,provider,true,attempts,learningSite,expected,deadline)
    const outcome = state === 'library_no_form' && !attempts.has(learningSite)
      ? await confirmSession(page,attempts,expected,budget) : state
    if (resumed() && outcome === 'continued') return 'continued'
    return attempts.has(learningSite) ? 'managed_pending' : 'managed_needs_user'
  } catch {
    return attempts.has(learningSite) ? 'managed_pending' : 'managed_needs_user'
  } finally {
    await page.close().catch(()=>{})
  }
}
