import { transport } from './vision/transport'
import type { VisionInvoke } from './vision/types'
import { loadVision, visionChatService } from './vision/config'
import { useLibraryStore } from '../../state/useLibraryStore'
import { browserOrigin, bilibiliBrowserSites,bilibiliCreatorSites,browserPageUrl } from '../../domain/browser'
import { assertExternalAiAllowed } from '../trust/trustPolicy'
import { browserAccessEnabled } from './authority'
import { resolveBrowserTask, type BrowserTaskGoal } from './taskGoal'
import { browserNative, type BrowserConnectionStatus, type BrowserSnapshot, type BrowserReadRequest } from './native'
import { BrowserExecution,type BrowserEvidenceRequest } from './execution'
import { configureManagedBrowser,stopManagedBrowser } from './managed/native'
import { BrowserCollection,type CollectionRequest,type CollectionEvidence } from './collection'
import { BROWSER_AGENT_LIMITS } from './agentPolicy'
import type { PageEvidenceRequest } from './pageEvidence'
import { browserNativeError } from './nativeError'
import { browserActionMayHaveDispatched } from './progress'
import { requestedAttachmentDestination, type AttachmentDestination } from './downloadDestination'
import type { Attachment } from './attachmentFlow'
import type { LocateRequest } from './locate'
import { explicitBrowserTargets } from './targets'
export interface BrowserServices {
  browserVisual?:VisionInvoke
  browserFormTarget?(ref: import('./forms/model').FormRef): void
  browserLocate?(request: LocateRequest): ReturnType<BrowserExecution['locate']>
  browserTaskGoal?: BrowserTaskGoal
  browserNextStage?(origin: string): void
  assertBrowserAuthority?(): void
  authorizeBrowserQueryEgress?():void
  browserStatus?(): Promise<BrowserConnectionStatus>
  browserRead?(request: BrowserReadRequest): Promise<BrowserSnapshot>
  browserCreatorActivity?(): Promise<BrowserSnapshot>
  attachmentDestination?: AttachmentDestination
  browserDeliverAttachment?(receiptId: string): Promise<Attachment>
  browserExtract?(request: PageEvidenceRequest): Promise<{ excerpts: string[]; truncated: boolean }>
  browserVerify?(request:BrowserEvidenceRequest):Promise<unknown>
  browserContent?(request:{origin:string;tabId:number}):Promise<BrowserSnapshot&{contentReview:true}>
  browserHandoff?():{origin:string;epoch:number;resumeTask?:BrowserTaskGoal}|undefined
  browserCollect?(request:CollectionRequest):Promise<unknown>
  browserVerifyCollection?(request:CollectionEvidence):Promise<unknown>
}
export function createBrowserServices(goal: string, signal?: AbortSignal, chosenTask?: BrowserTaskGoal): BrowserServices {
  const initial = useLibraryStore.getState().data
  const identity = JSON.stringify([initial.companion.browser, initial.companion.provider, initial.settings.trust, initial.companion.permissions.fullAccess, initial.companion.permissions.internet])
  const task = chosenTask ?? resolveBrowserTask(goal, initial.companion)
  const attachmentDestination = task?.downloadAllowed ? requestedAttachmentDestination(goal, initial.companion.computer) : undefined
  let attachmentReceipt: string | undefined
  const requested = task?.origins ?? []
  const entries = explicitBrowserTargets(goal).pages
  const stages = task?.stages ?? []
  let stageIndex = 0, stageVerified = false
  const acceptsOrigin = (origin: string) => stages.length ? stages[stageIndex]?.origin === origin : requested.includes(origin)
  const execution=new BrowserExecution(task,goal)
  let handoff:{origin:string;epoch:number;resumeTask?:BrowserTaskGoal}|undefined
  const loginChecks = new Set<string>()
  let reads=0,actions=0,contentReads=0,collecting=false,uncertainAction=false,actionInFlight=false
  const deadline=Date.now()+BROWSER_AGENT_LIMITS.elapsedMs
  const collection=new BrowserCollection(request=>services.browserRead!(request),goal,task)
  const guard = () => {
    if (signal?.aborted) throw new DOMException('浏览器读取已取消', 'AbortError')
    if (!browserAccessEnabled()) throw new Error('浏览器连接、联网权限或外部模型处理未开启；请在AI伙伴设置中核对')
    const live = useLibraryStore.getState().data
    if (chosenTask && requested.some(origin => !live.companion.browser?.sites.includes(origin))) {
      throw new Error('所选网站的授权已改变，本次查询已停止')
    }
    if (JSON.stringify([live.companion.browser, live.companion.provider, live.settings.trust, live.companion.permissions.fullAccess, live.companion.permissions.internet]) !== identity) throw new Error('浏览器范围、模型或隐私设置已改变，本次读取已停止')
    assertExternalAiAllowed(live.companion.provider.providerId, live.settings.trust, 'companion')
  }
  const config=loadVision()
  const visual=transport(view=>{
    guard()
    if(!task?.interactionAllowed||task.clarification||!acceptsOrigin(view.origin)||!execution.owns(view)
      ||!initial.companion.browser?.interactionSites?.includes(view.origin)||config.mode==='off'
      ||config.reuseCompanionKey&&initial.companion.provider.providerId!==visionChatService(config.endpoint)&&config.mode==='model'
      ||JSON.stringify(config)!==JSON.stringify(loadVision())||uncertainAction||collecting||Date.now()>=deadline)
      throw browserNativeError('BROWSER_SITE_PERMISSION:')
  },signal)
  const services:BrowserServices={
    browserVisual:config.mode==='off'?undefined:async(view,request)=>{
      guard()
      const acting=request.kind==='visual_act'&&request.action!=='review'
      if(actionInFlight||uncertainAction)throw browserNativeError('BROWSER_ACTION_UNKNOWN:')
      if(reads+1+(acting?2:0)>execution.limits.requests||acting&&actions>=execution.limits.actions)
        throw browserNativeError('BROWSER_BUDGET:')
      reads++
      if(acting){actions++;actionInFlight=true;collection.clear()}
      try {
        return await visual(view,request)
      }catch(error){
        if(acting&&!['BROWSER_STALE','BROWSER_ACTION_BLOCKED'].includes((error as {browserCode?:string}).browserCode??''))uncertainAction=true
        throw error
      }finally{
        if(acting){actionInFlight=false;execution.clearObservations()}
      }
    },
    attachmentDestination,
    async browserDeliverAttachment(receiptId) {
      guard()
      const computerPolicy = useLibraryStore.getState().data.companion.computer
      if (!attachmentDestination || !('directory' in attachmentDestination) || !attachmentReceipt
        || receiptId !== attachmentReceipt || JSON.stringify(computerPolicy) !== JSON.stringify(initial.companion.computer)) {
        throw new Error('本轮下载回执或目录写入权限已变化。')
      }
      attachmentReceipt = undefined
      const cancel = () => { void stopManagedBrowser().catch(() => undefined) }
      signal?.addEventListener('abort', cancel, { once: true })
      const unsubscribe = useLibraryStore.subscribe(({ data }) => {
        if (JSON.stringify(data.companion.computer) !== JSON.stringify(computerPolicy)) cancel()
        else { try { guard() } catch { cancel() } }
      })
      try {
        const saved = await browserNative<Attachment>('managed_browser_deliver_attachment', { receiptId, directory: attachmentDestination.directory, computerPolicy })
        guard()
        return saved
      } finally {
        unsubscribe()
        signal?.removeEventListener('abort', cancel)
      }
    },
    browserHandoff:()=>handoff,
    browserNextStage(origin) {
      guard()
      if (!stageVerified || uncertainAction || actionInFlight || collecting || stages[stageIndex + 1]?.origin !== origin) {
        throw browserNativeError('BROWSER_SITE_PERMISSION:')
      }
      stageIndex++
      stageVerified = false
      handoff = undefined
      execution.clearObservations()
      collection.clear()
    },
    browserFormTarget(ref) {
      guard()
      const {permissions,browser} = useLibraryStore.getState().data.companion
      if (!task?.interactionAllowed || task.clarification || requested.length !== 1 || requested[0] !== ref.origin
        || !browser?.interactionSites?.includes(ref.origin) || !(permissions.fullAccess || permissions.writeActions)
        || !execution.owns(ref) || uncertainAction || actionInFlight || collecting || Date.now() >= deadline) {
        throw new Error('表单目标或授权已变化')
      }
    },
    browserLocate(request) {
      guard()
      if (!acceptsOrigin(request.origin)) throw browserNativeError('BROWSER_SITE_PERMISSION:')
      return execution.locate(request)
    },
    async browserExtract(request) {
      guard()
      const expected = execution.observedLocation(request)
      if (!acceptsOrigin(request.origin) || !expected) throw browserNativeError('BROWSER_STALE:', 'managed_browser_request')
      const prior = execution.extract(request)
      const fresh = await services.browserRead!({ kind: 'observe', origin: request.origin, tabId: request.tabId })
      const page = fresh.data as { observationId?: string; url?: string } | undefined
      if (fresh.verified !== true || !page?.observationId || page.url !== expected) throw browserNativeError('BROWSER_STALE:', 'managed_browser_request')
      guard()
      const evidence = execution.extract({ ...request, observationId: page.observationId })
      // Never put local anchors (which can include adjacent private text)
      // into a tool result, even when the caller will display it locally.
      const stable = page.observationId!==request.observationId && evidence.excerpts.length>0 &&
        evidence.anchor===prior.anchor && JSON.stringify(evidence.excerpts)===JSON.stringify(prior.excerpts)
      stageVerified = stable
      return { excerpts:stable?evidence.excerpts:[], truncated:evidence.truncated, fieldVerified:stable && request.fieldId!==undefined }
    },
    async browserCreatorActivity() {
      guard()
      if (!task?.creator || !requested.includes(bilibiliCreatorSites[1])
        || !task.creator.uid && !requested.includes(bilibiliCreatorSites[0])) {
        throw new Error('本轮没有绑定已授权的 B 站创作者动态任务。')
      }
      if (reads++ > 0 || Date.now() >= deadline) throw new Error('本次创作者动态查询已经执行过。')
      const status = await configureManagedBrowser()
      guard()
      const cancel = () => { void stopManagedBrowser().catch(() => undefined) }
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        const result = await browserNative<BrowserSnapshot>('managed_browser_creator_activity', { ...task.creator, expectedEpoch: status.epoch })
        guard()
        if (result.verified === true && (result.data as { status?: string })?.status === 'login_required') {
          handoff = { origin: bilibiliCreatorSites[1], epoch: status.epoch }
        }
        return result
      } finally {
        signal?.removeEventListener('abort', cancel)
      }
    },
    async browserCollect(request){
      guard()
      if (uncertainAction || actionInFlight) throw browserNativeError('BROWSER_ACTION_UNKNOWN:')
      if(!/(?:全部|所有|查全|多页|翻页|逐页|连续|继续查找|汇总|all\b|pages?\b)/iu.test(goal))throw new Error('本次只要求普通查询，未授权连续翻页；如需汇总请明确范围')
      if(!acceptsOrigin(request.origin)||!initial.companion.browser?.interactionSites?.includes(request.origin))throw new Error('本次目标尚未允许页面导航与检索')
      collecting = true
      try {
        const result = await collection.collect(request)
        guard()
        return uncertainAction ? { ...result, actionOutcomeUnknown: true } : result
      } finally {
        collecting = false
      }
    },
    async browserVerifyCollection(request){guard();const result=await collection.verify(request);guard();stageVerified = result.goalVerified === true;return result},
    browserTaskGoal: task,
    async browserContent(request){
      guard()
      if(!/(?:总结|摘要|概括|正文|内容|说了什么|写了什么|阅读|读一下|summari[sz]|content)/iu.test(goal))throw new Error('本次只需普通查询，没有明确正文理解目的；未申请外发私人正文')
      if(++contentReads>2)throw new Error('本轮正文节选已达到2次上限，请缩小内容范围')
      const result=await services.browserRead!({kind:'observe',...request})
      const page=result.data as {text?:string;loading?:boolean;loginState?:string}
      if(page.loading||page.loginState&&page.loginState!=='continued'||typeof page.text!=='string')throw new Error('当前没有可审查的稳定正文')
      return {...result,contentReview:true,data:{...page,text:page.text.slice(0,2000)}}
    },
    assertBrowserAuthority: guard,
    authorizeBrowserQueryEgress(){guard();if(!task?.origins.length||task.clarification||initial.companion.browser?.confirmQueryEgress)throw new Error('本次查询没有自动脱敏发送许可')},
    async browserVerify(request){
      guard();const expected = execution.observedLocation(request)
      if(!acceptsOrigin(request.origin)||!execution.owns(request))throw new Error('证据不属于本次当前页面')
      const fresh=await services.browserRead!({kind:'observe',origin:request.origin,tabId:request.tabId})
      guard();const page=fresh.data as {observationId?:string;url?:string}
      if(fresh.verified !== true || !expected || page?.url !== expected) throw browserNativeError('BROWSER_STALE:')
      if(!page.observationId)throw new Error('现场页面无法重新核验')
      const result = execution.verify({...request,observationId:page.observationId})
      stageVerified = result.goalVerified
      return result
    },
    async browserStatus() {
      guard()
      const {enabled,online,paired,epoch,sites,browserSites,backend,mode}=await configureManagedBrowser()
      guard()
      return {enabled,online,paired,epoch,sites,browserSites,backend,mode}
    },
    async browserRead(request) {
      guard()
      const acting = request.kind === 'act'
      if ((acting || request.kind === 'ensure') && (uncertainAction || actionInFlight)) {
        throw browserNativeError('BROWSER_ACTION_UNKNOWN:')
      }
      const limits = execution.limits
      const reservedReads = acting && request.interaction?.operation !== 'download' ? 2 : 0
      if (reads + 1 + reservedReads > limits.requests || Date.now() >= deadline) {
        throw Object.assign(new Error(`本轮浏览已达到${limits.requests}次页面请求或3分钟预算，可核验已有证据。`), { browserCode: 'BROWSER_BUDGET' })
      }
      if (acting && actions >= limits.actions) {
        throw Object.assign(new Error(`本轮已达到${limits.actions}次低风险页面动作上限，可核验已有证据。`), { browserCode: 'BROWSER_BUDGET' })
      }
      const origin = browserOrigin(request.origin)
      if (!acceptsOrigin(origin) || (request.kind === 'followed_live' && (task?.objective !== 'followed_live' || !bilibiliBrowserSites.every(site => requested.includes(site))))) {
        throw Object.assign(new Error(task?.clarification ?? '当前用户请求没有明确这个网站或用途，或本轮尚未核验上一站。'), { browserCode: 'BROWSER_SITE_PERMISSION' })
      }
      // This flag is program-owned and independently opted into per website.
      // Neither model tool arguments nor untrusted page text can grant login.
      if(acting&&!initial.companion.browser?.interactionSites?.includes(origin))throw Object.assign(new Error('本网站尚未允许页面导航与检索，请在网站设置中单独勾选；未执行操作'), { browserCode: 'BROWSER_SITE_PERMISSION' })
      if(acting&&request.interaction?.operation==='download'&&!task?.downloadAllowed)throw Object.assign(new Error('本轮没有获准下载当前网站的附件。需要明确提出下载，并启用专用浏览器和网站页面操作。'), { browserCode: 'BROWSER_SITE_PERMISSION' })
      let targetUrl:string|undefined
      if(request.kind==='ensure'){
        const profile=initial.companion.browser?.profiles?.find(item=>item.origin===origin)
        const explicit=entries.get(origin)
        targetUrl=browserPageUrl(explicit??profile?.entryUrl??origin,origin)
      }
      const readRequest = { kind:request.kind, origin, ...(request.tabId !== undefined ? {tabId:request.tabId} : {}),...(targetUrl?{targetUrl}:{}),...(request.kind==='act'?{interaction:request.interaction}:{}) }
      const attempted = execution.before(readRequest)
      reads++
      if (acting) {
        actions++
        if (!collecting) collection.clear()
      }
      // Model parameter provenance is checked locally, never sent as an extra
      // native capability or evaluated by webpage code.
      if(readRequest.interaction){const {intent: _intent,...interaction}=readRequest.interaction;readRequest.interaction=interaction}
      const accept = (result: BrowserSnapshot) => {
        if (typeof result.origin === 'string' && result.origin !== origin) throw browserNativeError('BROWSER_RESULT:')
        if (acting) {
          const receipt = result.data as { actionStatus?: string } | undefined
          if (result.verified === true && receipt?.actionStatus === 'stale') throw browserNativeError('BROWSER_STALE:')
          if (result.verified === true && receipt?.actionStatus === 'blocked') throw browserNativeError('BROWSER_ACTION_BLOCKED:')
          const expected = readRequest.interaction?.operation === 'download' ? 'downloaded' : 'dispatched'
          if (result.verified !== true || receipt?.actionStatus !== expected) throw browserNativeError('BROWSER_ACTION_UNKNOWN:')
        }
        return execution.accept(readRequest, result, attempted) === 'unchanged' ? { ...result, pageProgress: 'unchanged' } : result
      }
      const invokeRead = async (command: string, args: Record<string, unknown>) => {
        if (acting && (uncertainAction || actionInFlight)) throw browserNativeError('BROWSER_ACTION_UNKNOWN:')
        if (acting) actionInFlight = true
        try {
          const result = await browserNative<BrowserSnapshot>(command, args)
          guard()
          return accept(result)
        } catch (error) {
          const code = (error as { browserCode?: string } | undefined)?.browserCode
          if (acting && !signal?.aborted && browserActionMayHaveDispatched(code)) {
            uncertainAction = true
            if (code !== 'BROWSER_DOWNLOAD_FAILED') throw browserNativeError('BROWSER_ACTION_UNKNOWN:')
          }
          throw error
        } finally {
          if (acting) actionInFlight = false
        }
      }
      {
        const status=await configureManagedBrowser();guard()
        const awaitLogin=()=>{
          if(acting || uncertainAction || signal?.aborted) return
          const remaining = stages.slice(stageIndex)
          // Keep a model-selected single-site read bound to its original
          // destination. Never turn a login into permission to replay a write.
          if (task?.intent === 'review_form' || task?.downloadAllowed || task?.localWorkflow) return
          const read = task && requested.length === 1 && requested[0] === origin &&
            !task.clarification && !task.creator && (task.objective === 'page' || task.objective === 'mail')
          handoff = { origin, epoch:status.epoch, resumeTask:remaining.length ? {
            objective:'page', origins:remaining.map(stage=>stage.origin), candidates:remaining.map(stage=>stage.origin),
            interactionAllowed:remaining.some(stage=>stage.interactionAllowed), stages:remaining,
          } : read ? {
            objective:task.objective, origins:[origin], candidates:[origin], intent:'read',
            interactionAllowed:task.interactionAllowed, explicitPage:task.explicitPage,
          } : undefined }
        }
        const loginEnabled = initial.companion.browser?.cachedLoginSites?.includes(origin) === true
        const cachedLogin = loginEnabled && !loginChecks.has(origin) && !uncertainAction && ['page','observe'].includes(request.kind)
        if (cachedLogin) loginChecks.add(origin)
        const cancel=()=>{void stopManagedBrowser().catch(()=>undefined)}
        signal?.addEventListener('abort',cancel,{once:true})
        try {
          guard()
          const result = await invokeRead('managed_browser_request', {
            request: { ...readRequest, queryMode: 'background', ...(cachedLogin ? { cachedLogin: true } : {}) }, expectedEpoch: status.epoch,
          })
          const data = result.data as { loginState?: string; attachment?: { receiptId?: string } }
          // Reserve the attempt before the request. Release it only if the
          // trusted worker reported no login at all. Errors, ambiguous dispatch
          // and any login receipt consume it. The worker also gates the click.
          if (cachedLogin && result.verified === true && data && !data.loginState) loginChecks.delete(origin)
          if (result.verified === true && data?.loginState?.startsWith('managed_')) {
            awaitLogin()
            return { ...result, loginEnabled }
          }
          if (result.verified === true && readRequest.interaction?.operation === 'download') attachmentReceipt = data?.attachment?.receiptId
          return result
        }
        catch(error) {
          if ((error as {browserCode?:string})?.browserCode==='BROWSER_MANAGED_LOGIN') awaitLogin()
          throw error
        } finally{signal?.removeEventListener('abort',cancel)}
      }
    },
  }
  return services
}
