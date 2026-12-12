import { describeElement } from './dom.mjs'
import { currentDocument, visibleFrame } from './observe.mjs'
import { interaction, origin, pageUrl } from './policy.mjs'
export async function act(page, observation, raw, download, createTab = () => page.context().newPage()) {
  const action=interaction(raw)
  if(!observation || observation.value?.loading || observation.value?.loginState&&observation.value.loginState!=='continued' || observation.observationId!==action.observationId || observation.url!==page.url() || Date.now()-observation.created>60000)throw new Error('BROWSER_STALE')
  const ref=observation.refs.get(action.elementId)
  if(!ref)throw new Error('BROWSER_STALE')
  const site = origin(observation.url)
  const current = async () => observation.url === page.url() && ref.frame.url() === ref.url
    && await currentDocument(ref.document, site) && await visibleFrame(ref.frame, site)
  if(!await current())throw new Error('BROWSER_STALE')
  if (ref.scroll) {
    if (action.operation !== 'scroll' || action.query != null) throw new Error('BROWSER_ARGUMENT')
    const result = await ref.handle.evaluate(describeElement, { mode: 'scroll', site, ...ref.scroll })
      .catch(() => { throw new Error('BROWSER_ACTION_UNKNOWN') })
    if (result === 'stale') throw new Error('BROWSER_STALE')
    if (result !== 'moved') throw new Error('BROWSER_ACTION_BLOCKED')
    return
  }
  const live=await ref.handle.evaluate(describeElement).catch(()=>null)
  if(!live || JSON.stringify(live)!==JSON.stringify(ref.info) || live.operation!==action.operation)throw new Error('BROWSER_STALE')
  if(action.operation==='download'){
    if(!download)throw new Error('BROWSER_ARGUMENT')
    return { attachment:await download(ref) }
  }
  if (action.operation === 'navigate') {
    const target = pageUrl(live.href, site)
    const destination = live.opensTab ? await createTab() : page
    try {
      if (!await current()
        || JSON.stringify(await ref.handle.evaluate(describeElement).catch(() => null)) !== JSON.stringify(live)) throw new Error('BROWSER_STALE')
      await destination.goto(target, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => { throw new Error('BROWSER_ACTION_UNKNOWN') })
      if (origin(destination.url()) !== site) throw new Error('BROWSER_ACTION_UNKNOWN')
      return live.opensTab ? destination : undefined
    } catch (error) {
      if (destination !== page) await destination.close().catch(() => {})
      throw error
    }
  }
  if(action.operation==='invoke') {
    // Trial dispatch cannot submit. Once real dispatch starts a timeout may
    // still mean the page received the action: never classify that as stale.
    await ref.handle.click({trial:true,timeout:3000}).catch(()=>{throw new Error('BROWSER_ACTION_BLOCKED')})
    if(!await current()||JSON.stringify(await ref.handle.evaluate(describeElement).catch(()=>null))!==JSON.stringify(live))throw new Error('BROWSER_STALE')
    const popup=live.opensTab?page.waitForEvent('popup',{timeout:3000}).catch(()=>null):null
    try{await ref.handle.click({timeout:5000})}catch{throw new Error('BROWSER_ACTION_UNKNOWN')}
    return popup?await popup:undefined
  }
  else if(action.operation==='select') {
    if(!live.options.includes(action.query))throw new Error('BROWSER_ARGUMENT')
    try{
      await ref.handle.selectOption({label:action.query},{timeout:5000})
      if(!await ref.handle.evaluate((node,label)=>Array.from(node.selectedOptions).some(option=>option.textContent.trim()===label),action.query))throw new Error('selection not reflected')
    }catch{throw new Error('BROWSER_ACTION_UNKNOWN')}
  } else {
    try{
      await ref.handle.fill(action.query,{timeout:5000})
      // Compare only the fixed, non-credential filter field to the value just
      // supplied by this task. Return a boolean, never extract field contents.
      if(!await ref.handle.evaluate((node,value)=>node.value===value,action.query))throw new Error('input not reflected')
    }catch{throw new Error('BROWSER_ACTION_UNKNOWN')}
    if(action.operation==='search') {
      const safe = await ref.handle.evaluate(element => {
        const form = element.form
        if (form) return form.method.toLowerCase() === 'get' && new URL(form.action, location.href).origin === location.origin && !form.querySelector('input[type="password"]')
        return element.type === 'search' || element.getAttribute('role') === 'searchbox' || Boolean(element.closest('[role="search"]'))
      })
      if(safe)try{await ref.handle.press('Enter',{timeout:5000})}catch{throw new Error('BROWSER_ACTION_UNKNOWN')}
    }
  }
}
