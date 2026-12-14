import type { LibraryData } from '../../../domain/models'
import { createCompanionProvider } from '../../../infrastructure/companionProvider'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { resolveBrowserTask } from '../../browser-connection/taskGoal'
import { isBrowserConnectionCheck } from '../../browser-connection/taskIntent'
import { routeBrowserTurn } from '../../browser-connection/semanticSiteRouting'
import { assertExternalAiAllowed } from '../../trust/trustPolicy'
import { createPrivacyProtectedProvider, type PrivacyReviewRequest } from '../../privacy'
import { detectActionIntent } from './directActions'
import { requestIntent, routeInstruction, checkedPlan, type IntentPlan } from './intentPlan'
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
  const previous=recent.get(options.channel)
  const active=trust.retainConversationHistory && trust.shareRecentConversation && previous && previous.expires>Date.now() &&
    data.companion.messages.at(-1)?.id===previous.id ? previous : undefined
  const instruction=routeInstruction(tools,active?.names,active?.question)
  let intent:IntentPlan|undefined
  const pending=routeBrowserTurn(message,data,localTime,{
    signal:options.signal,requestPrivacyReview:options.requestPrivacyReview,onStart:options.onStart,
    localPageIntent:true,routeInstruction:instruction,onRoute:value=>{intent=checkedPlan(value,message,tools)},
  })
  if (pending) {
    return pending.then(site=>({site,intent:site ? undefined : intent,provider:undefined}))
  }
  const direct=detectActionIntent(message,tools,data.companion.name)
  if (config.providerId==='mock'||direct.liveStatusName||direct.liveRoomName||direct.requiresTaskPlan||
      isBrowserConnectionCheck(message)||resolveBrowserTask(message,data.companion)) return
  const assertAllowed=()=>{
    options.signal?.throwIfAborted()
    const current=useLibraryStore.getState().data
    if (current.settings.trust!==trust || current.companion.provider!==config) throw new Error('模型或隐私设置已变化，本轮已停止。')
    assertExternalAiAllowed(config.providerId,current.settings.trust,'companion')
  }
  const base=createCompanionProvider(config)
  // A routing outage can fall back to normal tool selection. User refusal and
  // privacy failures must propagate, so catch only inside the transport.
  let choosing=true
  const provider=createPrivacyProtectedProvider({
    id:base.id,testConnection:()=>base.testConnection(),
    async generate(request,args) {
      try { return await base.generate(request,args) }
      catch (error) { if (!choosing) throw error; assertAllowed(); return {type:'text',text:''} }
    },
  },{trust:{...trust,outboundProtection:true},destination:config.providerId,purpose:'理解本轮请求和回答',requestReview:options.requestPrivacyReview,assertAllowed})
  options.onStart()
  return requestIntent(provider,message,instruction,localTime,tools,options.signal).then(plan=>{
    assertAllowed()
    choosing=false
    return {site:undefined,intent:plan,provider}
  })
}
