import { loginEntry, waitForAccount } from './account-evidence.mjs'
import { continueLogin } from './login.mjs'
import { identityLogin, identityProvider } from './identity.mjs'
import { openEntry } from './login-redirects.mjs'
import { settlePage } from './page-readiness.mjs'

// A login is never a task receipt. Always return to the authorized business
// page and obtain fresh evidence, even when an identity service accepted us.
export async function authenticatePage(engine,page,site,requested,requiresAccount=false) {
  const allowed=requested && engine.logins?.includes(site)===true
  const state=await continueLogin(page,site,allowed,engine.loginAttempts)
  if (state || !identityProvider(site)) return state
  if(!requiresAccount) {
    if(!await loginEntry(page).count())return
    const evidence=await waitForAccount(page,site)
    if(evidence==='active'||evidence==='unknown')return
    if(evidence!=='entry')return 'managed_needs_user'
  }
  if(!allowed || !engine.identities?.includes(site))return 'managed_login'
  const url=new URL(page.url())
  if(url.origin!==site || url.search || url.hash)return 'managed_needs_user'
  const login=await identityLogin(engine,site,url.href)
  if(login==='continued')await openEntry(page,site,url.href,7000)
  return login
}

export async function openTaskEntry(engine,page,site,target,timeout) {
  try {await openEntry(page,site,target,timeout)}
  catch(error) {
    if(error.message!=='BROWSER_MANAGED_LOGIN' || !engine.identities?.includes(site))throw error
    const state=await identityLogin(engine,site,target)
    if(state!=='continued')return state
    try{await openEntry(page,site,target,7000)}catch{return 'managed_pending'}
  }
}

export async function requireAccount(engine,page,site,target) {
  // The authorized library SSO runs in its own IPC call. Every seat observation
  // (including retries and handoff) must be incapable of redispatching it.
  const separate=engine.identities?.includes(site)
  const open=separate?openEntry(page,site,target,14000):openTaskEntry(engine,page,site,target,10000)
  const blocked=await open.catch(error=>{
    if(error.message==='BROWSER_MANAGED_LOGIN')return separate?'library_required':'managed_login'
    throw error
  })
  if(blocked)return blocked
  await settlePage(page)
  const evidence=await waitForAccount(page,site)
  if(evidence==='active')return
  if(evidence==='challenge')return 'account_verification'
  if(evidence==='unknown'||evidence==='conflict')return 'account_'+evidence
  if(separate)return evidence==='entry'?'library_required':'library_form'
  const state=await authenticatePage(engine,page,site,true,evidence==='entry')
  if(state && state!=='continued')return state
  await settlePage(page)
  const after=await waitForAccount(page,site)
  if(after==='active')return
  if(after==='challenge')return 'account_verification'
  return state==='continued'?'managed_pending':'account_unknown'
}
