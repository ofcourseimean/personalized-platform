import { unreadListGrant } from './mail-list-read.mjs'
import { clearVisual } from './visual-workflow.mjs'
import { parkLogin } from './login-handoff.mjs'
import { disposeSeat } from './seat-workflow.mjs'
import { chromium } from 'playwright-core'
import { origin, pageUrl, networkPolicy } from './policy.mjs'
import { observe, release, safePageUrl } from './observe.mjs'
import { act } from './actions.mjs'
import { followed } from './followed.mjs'
import { authenticatePage, openTaskEntry } from './authentication.mjs'
import { learningSite } from './learning-identity.mjs'
import { identityProvider } from './identity.mjs'
import { protectLoginRedirects } from './login-redirects.mjs'
import { ManagedRecorder } from './recording.mjs'
import { resolve } from 'node:path'
import { saveDocument } from './download.mjs'
import { BrowserJourney } from './journey.mjs'
import { creatorSites, readCreatorActivity } from './creator-activity.mjs'
import { onSite, ordinaryPage, ReturnNavigation } from './return-navigation.mjs'
import { pageReadiness, settleAction, settlePage, trackPageReads } from './page-readiness.mjs'
import { BrowserForms, validateFormRequest } from './forms.mjs'

export class BrowserEngine {
  constructor(profile, launcher=options=>chromium.launchPersistentContext(profile,options)) {
    this.launcher=launcher;this.context=null;this.mode='idle';this.sites=[];this.interactions=[]
    this.downloadDirectory=resolve(profile,'..','attachments')
    this.pages=new Map();this.observations=new Map();this.sequence=0;this.taskSite=null;this.logins=[];this.loginAttempts=new Set()
    this.readOnlyPages = new WeakSet()
    this.navigation = new ReturnNavigation()
    this.forms = new BrowserForms()
  }
  async close() {
    await clearVisual(this)
    await disposeSeat(this)
    await this.forms.clear()
    await this.recorder?.stop();this.recorder=undefined
    const context=this.context;this.handoff=undefined;this.context=null;this.mode='idle';this.taskSite=null
    for(const observation of this.observations.values())await release(observation)
    this.observations.clear();this.pages.clear();this.loginAttempts.clear();await context?.close()
  }
  async configure(value) {
    if(!Array.isArray(value.sites) || value.sites.length>32 || !Array.isArray(value.interactions))throw new Error('BROWSER_ARGUMENT')
    const sites=[...new Set(value.sites.map(site=>{if(origin(site)!==site)throw new Error('BROWSER_SITE');return site}))]
    if(value.interactions.some(site=>!sites.includes(site)))throw new Error('BROWSER_SITE')
    const logins=value.logins??[]
    if(!Array.isArray(logins)||logins.some(site=>!sites.includes(site)))throw new Error('BROWSER_SITE')
    const identities=value.identities??[]
    if(!Array.isArray(identities)||identities.some(site=>!logins.includes(site)||!value.interactions.includes(site)||!(identityProvider(site)||site===learningSite)))throw new Error('BROWSER_SITE')
    if(JSON.stringify(identities)!==JSON.stringify(this.identities??[]))await this.close()
    this.identities=identities
    if(JSON.stringify([sites,value.interactions,logins])!==JSON.stringify([this.sites,this.interactions,this.logins]))await this.close()
    this.sites=sites;this.interactions=value.interactions;this.logins=logins;return {mode:this.mode}
  }
  async launch(mode, site) {
    if(this.context && this.mode===mode && (!this.handoff ||
      this.handoff.site===site && await this.handoff.safe().catch(()=>false)))return
    await this.close()
    const context=await this.launcher({channel:'msedge',chromiumSandbox:true,headless:mode==='background',viewport:{width:1280,height:900},acceptDownloads:false,serviceWorkers:'block',permissions:[],timeout:20000})
    this.context=context;this.mode=mode
    const restricted=networkPolicy(this.sites)
    const manual=mode==='login'?networkPolicy(this.sites,{manualLogin:true}):undefined
    await context.route('**/*',async route=>{
      const request = route.request()
      if(this.context!==context || this.mode==='sealing')return route.abort('blockedbyclient')
      if(this.handoff){
        try { if(!this.handoff.owns(request.frame().page()))return route.abort('blockedbyclient') }
        catch { return route.abort('blockedbyclient') }
      }
      const network=this.mode==='login' && manual ? manual : restricted
      const guardedForm = this.forms.route(route, network)
      if (guardedForm) return guardedForm
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
        let readOnly = this.readOnlyAction
        try { readOnly ||= this.readOnlyPages.has(request.frame().page()) } catch { /* A new navigation may not have a frame yet. */ }
        if (readOnly && !this.unreadGrant?.(request)) return route.abort('blockedbyclient')
      }
      if(route.request().isNavigationRequest() && this.mode!=='login' && new URL(route.request().url()).origin!==this.taskSite)return route.abort('blockedbyclient')
      return network(route)
    })
    context.on('page',page=>{if(this.context===context&&!this.handoff&&this.mode!=='sealing')this.register(page)})
    context.on('close',()=>{if(this.context===context){this.handoff=undefined;this.context=null;this.mode='idle';this.pages.clear();this.observations.clear()}})
    for(const page of context.pages())this.register(page)
  }
  register(page) {
    if([...this.pages.values()].includes(page))return
    const id=++this.sequence;this.pages.set(id,page)
    this.navigation.track(page)
    page.on('download',download=>void download.cancel());page.on('dialog',dialog=>void dialog.dismiss())
    page.on('close',()=>{this.pages.delete(id);const previous=this.observations.get(id);this.observations.delete(id);void release(previous)})
  }
  async login(site,url) {
    if(this.recorder||this.mode==='recording')throw new Error('BROWSER_BUSY')
    if(!this.sites.includes(site))throw new Error('BROWSER_SITE_PERMISSION')
    const target=pageUrl(url,site);await this.launch('login')
    const page=this.context.pages()[0]??await this.context.newPage()
    this.loginSite=site;await page.goto(target,{waitUntil:'domcontentloaded',timeout:15000});return {mode:'login'}
  }
  async finishLogin(){
    if(this.mode!=='login')throw new Error('BROWSER_ARGUMENT')
    const site=this.loginSite, context=this.context
    this.mode='sealing'
    this.loginSite=undefined
    const handoff=await parkLogin(context,site).catch(()=>undefined)
    if(handoff && this.context===context){
      this.pages.clear()
      this.handoff=handoff
      this.mode='background'
    } else await this.close()
    return {mode:this.mode,origin:site}
  }
  async newTaskPage(){
    if(!this.handoff)return this.context.newPage()
    const page=await this.handoff.newPage()
    this.register(page)
    return page
  }
  async record(command){
    if(command.action==='begin'){
      if(this.mode==='login'||this.recorder)throw new Error('BROWSER_BUSY')
      const site=origin(command.origin)
      if(!this.sites.includes(site))throw new Error('BROWSER_SITE_PERMISSION')
      const target=pageUrl(command.url,site);await this.launch('recording');this.taskSite=site
      const page=this.context.pages()[0]??await this.context.newPage()
      await protectLoginRedirects(page,site)
      await page.goto(target,{waitUntil:'domcontentloaded',timeout:15000})
      this.recorder=new ManagedRecorder(page,site,[...this.pages.entries()].find(([,value])=>value===page)[0])
      return this.recorder.start()
    }
    if(!this.recorder)return command.action==='status'?null:Promise.reject(new Error('BROWSER_STALE'))
    if(command.action!=='status'&&command.recordingId!==this.recorder.id)throw new Error('BROWSER_STALE')
    const result=command.action==='status'?await this.recorder.poll():await this.recorder.control(command.action)
    if(result===null)await this.close()
    return result
  }
  async creatorActivity(name, uid) {
    const sites = uid ? [creatorSites[1]] : creatorSites
    if (!sites.every(site => this.sites.includes(site))) throw new Error('BROWSER_SITE_PERMISSION')
    if (this.recorder || this.mode === 'login' || this.mode === 'recording') throw new Error('BROWSER_LOGIN_ACTIVE')
    await this.launch('background')
    const page = await this.context.newPage()
    this.readOnlyPages.add(page)
    const previousSite = this.taskSite
    const journey = new BrowserJourney(page, sites, site => { this.taskSite = site })
    try { return await readCreatorActivity(journey, name, uid) }
    finally {
      await page.close().catch(() => {})
      this.taskSite = previousSite
    }
  }
  async request(request) {
    const site=origin(request.origin)
    if(!this.sites.includes(site))throw new Error('BROWSER_SITE_PERMISSION')
    if(this.recorder||this.mode==='login'||this.mode==='recording')throw new Error('BROWSER_LOGIN_ACTIVE')
    await this.launch('background',request.kind==='followed_live'?undefined:site);this.taskSite=site
    if(request.kind==='followed_live')return followed(this.context,this.sites)
    const matching=()=>[...this.pages.entries()].filter(([,page])=>onSite(page, site))
    const tab=async([tabId,page])=>({tabId,origin:site,title:(await page.title()).slice(0,200),url:safePageUrl(page.url(),site)})
    if(request.kind==='tabs')return Promise.all(matching().slice(0,20).map(tab))
    if(request.kind==='ensure') {
      const target=pageUrl(request.targetUrl??site,site)
      const candidates=matching(),exact=candidates.filter(([,page])=>page.url()===target)
      const existing=exact.length===1?exact[0]:target===site+'/'&&candidates.length===1?candidates[0]:undefined
      if(existing){await protectLoginRedirects(existing[1],site);return [await tab(existing)]}
      const page=await this.newTaskPage()
      try{if(await openTaskEntry(this,page,site,target))throw Error('BROWSER_MANAGED_LOGIN');return [await tab([...this.pages.entries()].find(([,value])=>value===page))]}
      catch(error){await page.close();throw error}
    }
    const page=this.pages.get(request.tabId)
    if(!page || !onSite(page,site))throw new Error('BROWSER_TAB_CHANGED')
    if(request.kind==='page'||request.kind==='observe') {
      await release(this.observations.get(request.tabId));this.observations.delete(request.tabId)
      await settlePage(page)
      const login=await authenticatePage(this,page,site,request.cachedLogin===true)
      if(login==='continued')await settlePage(page)
      const revision=this.navigation.revision(page),allowActions=this.interactions.includes(site)
      const result=await observe(page,request.tabId,site,allowActions)
      if(login){
        result.value.loginState=login==='continued'&&result.value.loginState?'managed_pending':login
        if(result.value.loginState!=='continued'){await release(result);result.refs.clear();result.value.controls=[];result.value.text='';result.value.links=[]}
      }
      try { await this.navigation.observe(page,result,site,allowActions,revision) }
      catch(error) { await release(result);throw error }
      this.observations.set(request.tabId,result);return result.value
    }
    if(request.kind==='act') {
      if(!this.interactions.includes(site))throw new Error('BROWSER_SITE_PERMISSION')
      return this.act(page, request, site)
    }
    throw new Error('BROWSER_ARGUMENT')
  }

  async form(request) {
    validateFormRequest(request)
    const site = origin(request.origin)
    if (request.origin !== site || !this.sites.includes(site) || !this.interactions.includes(site)) throw new Error('BROWSER_SITE_PERMISSION')
    if (this.recorder || this.mode === 'login' || this.mode === 'recording') throw new Error('BROWSER_LOGIN_ACTIVE')
    const page = this.pages.get(request.tabId)
    if (this.mode !== 'background' || this.taskSite !== site || !page || !onSite(page, site)) throw new Error('BROWSER_STALE')
    if (request.kind === 'commit') {
      const result = await this.forms.commit(page, request)
      const seen = this.observations.get(request.tabId)
      this.observations.delete(request.tabId)
      await release(seen)
      return result
    }
    const observation = this.observations.get(request.tabId)
    const stillCurrent = () => Boolean(observation && this.observations.get(request.tabId) === observation
      && observation.observationId === request.observationId && Date.now() - observation.created <= 90000
      && !observation.value.loading && (!observation.value.loginState || observation.value.loginState === 'continued')
      && observation.navigation?.revision === this.navigation.revision(page) && observation.url === page.url() && onSite(page, site))
    return this.forms.preview(page, request, stillCurrent)
  }

  async act(page, request, site) {
    const { tabId, interaction } = request
    const observation = this.observations.get(tabId)
    this.observations.delete(tabId)
    const popups = new Set()
    const capture = popup => popups.add(popup)
    const receipt = nextTabId => ({ tabId, origin: site, actionStatus: 'dispatched', ...(nextTabId ? { nextTabId } : {}) })
    const protect = candidate => protectLoginRedirects(candidate, site)
    const createTab = async () => {
      const candidate = await this.newTaskPage()
      try { await protect(candidate); return candidate }
      catch { await candidate.close().catch(() => {}); throw new Error('BROWSER_ACTION_BLOCKED') }
    }
    const operation = interaction?.operation
    let reads
    this.readOnlyAction = true
    if (['navigate', 'search'].includes(operation)) this.readOnlyPages.add(page)
    page.on('popup', capture)
    try {
      if (observation?.navigation?.revision !== this.navigation.revision(page)) throw new Error('BROWSER_STALE')
      await protect(page).catch(() => { throw new Error('BROWSER_ACTION_BLOCKED') })
      if (observation?.returnControl && observation.returnControl.id === interaction?.elementId) {
        const returned = await this.navigation.back(page, observation, interaction, site)
        await settlePage(returned.page).catch(() => { throw new Error('BROWSER_ACTION_UNKNOWN') })
        if (popups.size || !await ordinaryPage(returned.page, site, returned.url)) throw new Error('BROWSER_ACTION_UNKNOWN')
        if (returned.page !== page) await page.close().catch(() => { throw new Error('BROWSER_ACTION_UNKNOWN') })
        const previous = this.observations.get(returned.tabId)
        this.observations.delete(returned.tabId)
        await release(previous)
        return receipt(returned.tabId)
      }
      const grace = ['invoke', 'search', 'fill', 'select'].includes(operation) ? 1250 : 0
      const before = grace ? await pageReadiness(page) : undefined
      if (grace) reads = trackPageReads(page, site)
      this.unreadGrant = unreadListGrant(page, site, observation, interaction)
      const popup = await act(page, observation, interaction, ref => saveDocument(ref, this.downloadDirectory), createTab)
      if (popup?.attachment) return { tabId, origin: site, actionStatus: 'downloaded', attachment: popup.attachment }
      if (popup) popups.add(popup)
      const minimum = operation === 'invoke' ? 750 : 0
      const destination = await settleAction(page, popups, candidate => onSite(candidate, site), protect, { before, grace, minimum, quiet: reads?.quiet })
      if (destination !== page && this.readOnlyAction) this.readOnlyPages.add(destination)
      this.navigation.record(page, observation, destination, site, tabId)
      const nextTabId = destination === page ? undefined : [...this.pages.entries()].find(([, value]) => value === destination)?.[0]
      return receipt(nextTabId)
    } catch (error) {
      await Promise.all([...popups].map(popup => popup.close().catch(() => {})))
      throw error
    } finally {
      reads?.stop()
      page.off('popup', capture)
      this.unreadGrant = undefined
      this.readOnlyAction = false
      await release(observation)
    }
  }
}
