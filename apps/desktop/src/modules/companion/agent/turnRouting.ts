import type { LibraryData } from '../../../domain/models'
import { createCompanionProvider } from '../../../infrastructure/companionProvider'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { explicitBrowserTargets } from '../../browser-connection/targets'
import { routeBrowserTurn } from '../../browser-connection/semanticSiteRouting'
import { assertExternalAiAllowed } from '../../trust/trustPolicy'
import { createPrivacyProtectedProvider, type PrivacyReviewRequest } from '../../privacy'
import { requestIntent, routeInstruction, checkedPlan, type TurnPlan, type IntentPlan } from './intentPlan'
import type { AgentAuditRecord, AgentContextSnapshot, AgentToolDefinition } from './types'

// Only one recent read per conversation lane. Never retain arguments, output,
// website identity, or a previously granted permission.
const recent = new Map<string,{id:string; expires:number; names:string[]; question?:string}>()
export function rememberTurn(channel:string, id:string, audit:AgentAuditRecord[], tools:AgentToolDefinition[], intent?:IntentPlan) {
  const names=[...new Set(audit.filter(item=>item.resultStatus==='success' && !item.toolName.startsWith('browser.') &&
    tools.some(t=>t.name===item.toolName && t.risk==='read_only')).map(item=>item.toolName))]
  const question=intent?.mode==='clarify' ? intent.question : undefined
  if(names.length || question) recent.set(channel,{id,question,expires:Date.now()+300000,names:names.slice(-6)})
  else recent.delete(channel)
}

type RouteOptions = {
  signal?:AbortSignal
  requestPrivacyReview?:(request:PrivacyReviewRequest)=>Promise<boolean>
  onStart:()=>void
  channel:string
}
export function decideTurn(message:string,data:LibraryData,localTime:AgentContextSnapshot['localTime'],tools:AgentToolDefinition[], options:RouteOptions) {
  const config=data.companion.provider
  const trust=data.settings.trust
  if(config.providerId==='mock'||!trust.externalAiProcessing)return
  const previous=recent.get(options.channel)
  const active=trust.retainConversationHistory && trust.shareRecentConversation && previous && previous.expires>Date.now() &&
    data.companion.messages.at(-1)?.id===previous.id ? previous : undefined
  const instruction=routeInstruction(tools,active?.names,active?.question)
  const assertAllowed=()=>{
    options.signal?.throwIfAborted()
    const current=useLibraryStore.getState().data
    if (current.settings.trust!==trust || current.companion.provider!==config || current.companion.browser!==data.companion.browser || current.companion.computer!==data.companion.computer) throw new Error('模型或隐私设置已变化，本轮已停止。')
    assertExternalAiAllowed(config.providerId,current.settings.trust,'companion')
  }
  let intent:TurnPlan|undefined
  assertAllowed()
  const pending=routeBrowserTurn(message,data,localTime,{
    signal:options.signal,requestPrivacyReview:options.requestPrivacyReview,onStart:options.onStart,
    localPageIntent:true,routeInstruction:instruction,onRoute:value=>{intent=checkedPlan(value,message,tools)},
  })
  if (pending) {
    return pending.then(site=>{
      assertAllowed()
      if(intent && intent.mode!=='browser')return {site:undefined,intent,provider:undefined}
      return {site,intent:site?undefined:intent,provider:undefined}
    })
  }
  const base=createCompanionProvider(config)
  // Catch only transport errors during the tool-free decision. Privacy
  // refusal, revoked permissions and cancellation always stop the turn.
  let choosing=true
  const provider=createPrivacyProtectedProvider({
    id:base.id,testConnection:()=>base.testConnection(),
    async generate(request,args) {
      try { return await base.generate(request,args) }
      catch (error) { if (!choosing) throw error; assertAllowed(); return {type:'text',text:''} }
    },
  },{trust:{...trust,outboundProtection:true},destination:config.providerId,purpose:'理解本轮请求和回答',requestReview:options.requestPrivacyReview,assertAllowed,
    reviewEachRequest:!!data.companion.browser?.enabled && !!data.companion.browser.confirmQueryEgress})
  options.onStart()
  const safeText=explicitBrowserTargets(message).namesOnly.replace(/\0+/g,'[指定站点]')
  return requestIntent(provider,safeText,instruction,localTime,tools,options.signal,message).then(plan=>{
    assertAllowed()
    choosing=false
    return {site:undefined,intent:plan,provider}
  })
}
