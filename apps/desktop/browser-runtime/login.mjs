import { inspectLogin } from './login-dom.mjs'
import { protectLoginRedirects } from './login-redirects.mjs'

// One attempt per site in this owned context, including ambiguous dispatch.
// Re-observation/replanning must not turn into repeated authentication POSTs.
export async function continueLogin(page,site,allowed,attempts,service=site,expected,libraryDeadline) {
  const url=page.url()
  const check=()=>{if(page.isClosed()||page.url()!==url||new URL(page.url()).origin!==site)throw new Error('BROWSER_TAB_CHANGED')}
  const library=!!libraryDeadline && !!expected && service!==site
  const inspect=()=>page.evaluateHandle(inspectLogin,library?'library-identity':undefined)
  const remaining=()=>library?libraryDeadline-performance.now():Infinity
  let inspected=await inspect(),button
  const status=handle=>handle.evaluate(value=>value.status)
  try{
    let current=await status(inspected)
    if(current==='none'&&!library)return
    if(!allowed)return 'managed_login'
    if(attempts.has(service))return 'managed_pending'
    const until=performance.now()+6000
    for(let index=0;library ? performance.now()<until && remaining()>500 : index<6;index++) {
      const retry=current==='unfilled'||library&&(current==='none'||current==='needs_user'&&
        ['control','button_obscured'].includes(await inspected.evaluate(value=>value.reason)))
      if(!retry)break
      await new Promise(resolve=>setTimeout(resolve,250));check();await inspected.dispose()
      inspected=await inspect();current=await status(inspected)
    }
    if(current==='none')return library?'library_no_form':undefined
    if(current==='unfilled')return 'managed_unfilled'
    if(current!=='ready') {
      if(!library)return 'managed_needs_user'
      const reason=await inspected.evaluate(value=>value.reason)
      return 'library_'+(reason??'form')
    }
    if(remaining()<3500)return 'library_budget'
    try{await protectLoginRedirects(page,site)}catch{return 'managed_needs_user'}
    // Recheck document, form policy and exact button identity immediately before
    // Playwright's trusted click. No model script/selectors/credentials involved.
    button=(await inspected.getProperty('button')).asElement()
    if(!button)return 'managed_needs_user'
    check()
    const fresh=await inspect()
    try{
      if(await status(fresh)!=='ready'||!await fresh.evaluate((value,button)=>value.button===button,button))return 'managed_needs_user'
    }finally{await fresh.dispose()}
    if(expected && !await expected())return 'managed_needs_user'
    check()
    if(remaining()<3500)return 'library_budget'
    attempts.add(service)
    if(library) {
      // Subscribe before the single click. A click timeout can mean a navigation
      // was already sent. Only observe from this point on, never click again.
      const returned=page.waitForURL(u=>u.origin===service,{waitUntil:'domcontentloaded',timeout:Math.min(10000,remaining())})
        .then(()=>true,()=>false)
      await button.click({timeout:3000,noWaitAfter:true}).catch(()=>{})
      if(!await returned || page.isClosed() || new URL(page.url()).origin!==service)return 'managed_pending'
      return 'continued'
    }
    try{await button.click({timeout:3000})}catch{return 'managed_pending'}
    // This is only a continuation hint, never proof of account/query success.
    // The caller must still obtain a new observation and business evidence.
    for(let index=0;index<16;index++){
      await new Promise(resolve=>setTimeout(resolve,250))
      if(service!==site && !page.isClosed() && new URL(page.url()).origin===service)return 'continued'
      if(page.isClosed()||new URL(page.url()).origin!==site)return 'managed_needs_user'
      if(service!==site)continue
      try{
        const after=await page.evaluate(inspectLogin)
        if(after.status==='none')return 'continued'
        if(after.status==='needs_user')return 'managed_needs_user'
      }catch{/* navigation may replace the execution context; never click again */}
    }
    return 'managed_pending'
  }finally{await button?.dispose().catch(()=>{});await inspected.dispose().catch(()=>{})}
}
