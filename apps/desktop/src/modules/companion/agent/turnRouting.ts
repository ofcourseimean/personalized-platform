import type { LibraryData } from '../../../domain/models'
import { createCompanionProvider } from '../../../infrastructure/companionProvider'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { explicitBrowserTargets } from '../../browser-connection/targets'
import { modelBrowserTask } from './modelBrowserTask'
import { routeBrowserTurn } from '../../browser-connection/semanticSiteRouting'
import { assertExternalAiAllowed } from '../../trust/trustPolicy'
import { createPrivacyProtectedProvider, type PrivacyReviewRequest } from '../../privacy'
import { requestIntent, routeInstruction, checkedPlan, type TurnPlan, type IntentPlan } from './intentPlan'
import type { AgentAuditRecord, AgentContextSnapshot, AgentToolDefinition } from './types'

// Only one recent read per conversation lane. Never retain arguments, output,
// website identity, or a previously granted permission.
const recent = new Map<string,{id:string; expires:number; names:string[]; question?:string}>()
export function forgetRecentTurn(channel:string) { recent.delete(channel) }
export function rememberTurn(channel:string, id:string, audit:AgentAuditRecord[], tools:AgentToolDefinition[], intent?:IntentPlan) {
  const names=[...new Set(audit.filter(item=>item.resultStatus==='success' && !item.toolName.startsWith('browser.') &&
    tools.some(t=>t.name===item.toolName && t.risk==='read_only')).map(item=>item.toolName))]
  const question=intent?.mode==='clarify' && (intent.missing || !/模型|未执行/u.test(intent.question)) ? intent.question : undefined
  if(names.length || question) recent.set(channel,{id,question,expires:Date.now()+300000,names:names.slice(-6)})
  else if(intent?.mode!=='chat')recent.delete(channel)
}

type RouteOptions = {
  signal?:AbortSignal
  requestPrivacyReview?:(request:PrivacyReviewRequest)=>Promise<boolean>
  onStart:()=>void
  context?:string
  floorReply?:boolean
  channel:string
}

// A floor is a value supplied by the user, never an ordinal picked by the
// model. An invalid response cannot select a site or dispatch tools.
const floorInstruction = [
  '本会话正在预约图书馆座位，刚刚询问了楼层。只判断本轮是否在回答该问题。',
  '补充楼层或区域仅返回 {"route":{"mode":"continue","task":"browser"}}。不要填写 choice、楼层、网址或其他参数。',
  '明确放弃用 {"route":{"mode":"cancel"}}，闲聊用 {"route":{"mode":"chat"}}，不确定用 {"route":{"mode":"clarify","missing":"target"}}。',
].join('\n')

function unavailable(error:unknown):IntentPlan {
  const reason=String(error)
  const issue=/MODEL_KEY_MISSING|MODEL_HTTP_ERROR:401/.test(reason)?'请检查模型密钥。':
    /MODEL_HTTP_ERROR:402/.test(reason)?'请检查模型账户余额。':
    /MODEL_HTTP_ERROR:429/.test(reason)?'模型请求过于频繁，请稍后重试。':
    /TimeoutError|AGENT_CANCELLED/.test(reason)?'模型响应超时，请稍后重试。':'模型服务暂时不可用，请检查连接。'
  return {mode:'clarify',question:'这次未能识别请求，尚未执行操作。'+issue}
}
export function decideTurn(message:string,data:LibraryData,localTime:AgentContextSnapshot['localTime'],tools:AgentToolDefinition[], options:RouteOptions) {
  const config=data.companion.provider
  const trust=data.settings.trust
  if(config.providerId==='mock')return
  assertExternalAiAllowed(config.providerId,trust,'companion')
  const previous=recent.get(options.channel)
  const active=trust.retainConversationHistory && trust.shareRecentConversation && previous && previous.expires>Date.now() &&
    data.companion.messages.slice(-8).some(item=>item.id===previous.id) ? previous : undefined
  const instruction=routeInstruction(tools,active?.names,active?.question)+(options.context??'')
  const assertAllowed=()=>{
    options.signal?.throwIfAborted()
    const current=useLibraryStore.getState().data
    if (current.settings.trust!==trust || current.companion.provider!==config || current.companion.browser!==data.companion.browser || current.companion.computer!==data.companion.computer) throw new Error('模型或隐私设置已变化，本轮已停止。')
    assertExternalAiAllowed(config.providerId,current.settings.trust,'companion')
  }
  let intent:TurnPlan|undefined
  assertAllowed()
  const resolve = (plan?:TurnPlan, site?:ReturnType<typeof modelBrowserTask>) => {
    if(plan && plan.mode!=='browser')return {site:undefined,intent:plan}
    if(plan?.mode==='browser' && plan.creator && site)
      return {site:undefined,intent:{mode:'clarify' as const,question:'请确认要查的 B 站创作者昵称。'}}
    const chosen=site??(plan?.mode==='browser'?modelBrowserTask(message,data.companion,plan.objective,plan.creator):undefined)
    if(plan?.mode==='browser' && plan.objective==='mail' && chosen && chosen.objective!=='mail')
      return {site:undefined,intent:{mode:'clarify' as const,question:'所选网站不是邮箱，请指定要查询的邮箱。'}}
    if(plan?.mode==='browser' && (plan.objective==='followed_live'||plan.objective==='updates') && chosen && chosen.objective!==plan.objective)
      return {site:undefined,intent:{mode:'clarify' as const,question:'网站与查询目标不一致，请明确要查看的列表。'}}
    if(plan?.mode==='browser' && (plan.inbox||plan.list||plan.summary) && chosen) {
      if(chosen.objective!=='mail'||chosen.stages||chosen.downloadAllowed||chosen.intent==='review_form')
        return {site:undefined,intent:{mode:'clarify' as const,question:'请指定要查询的邮箱。'}}
      return {site:{...chosen,summary:plan.summary,inbox:plan.inbox,list:plan.list},intent:undefined}
    }
    return {site:chosen,intent:chosen?undefined:plan}
  }
  const pending=options.floorReply?undefined:routeBrowserTurn(message,data,localTime,{
    onTransportFailure:error=>{intent=unavailable(error)},
    signal:options.signal,requestPrivacyReview:options.requestPrivacyReview,onStart:options.onStart,
    localPageIntent:true,routeInstruction:instruction,onRoute:value=>{intent=checkedPlan(value,message,tools)},
  })
  if (pending) {
    return pending.then(site=>{
      assertAllowed()
      return {...resolve(intent,site),provider:undefined}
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
      catch (error) { if (!choosing) throw error; assertAllowed(); intent=unavailable(error); return {type:'text',text:''} }
    },
  },{trust:{...trust,outboundProtection:true},destination:config.providerId,purpose:'理解本轮请求和回答',requestReview:options.requestPrivacyReview,assertAllowed,
    reviewEachRequest:!!data.companion.browser?.enabled && !!data.companion.browser.confirmQueryEgress})
  options.onStart()
  const safeText=explicitBrowserTargets(message).namesOnly.replace(/\0+/g,'[指定站点]')
  if(options.floorReply) {
    const answer=async():Promise<TurnPlan>=>{
      for(const suffix of ['', '\n上次格式不符。请重新判断，只返回上述四种完整 JSON 之一。']){
        assertAllowed()
        const plan=await requestIntent(provider,safeText,floorInstruction+suffix,localTime,[],options.signal,message)
        assertAllowed()
        if(intent)return intent // transport failure
        if(plan?.mode==='chat'||plan?.mode==='cancel'||
          plan?.mode==='continue'&&plan.task==='browser'&&!plan.list&&!plan.repeat)return plan
        if(plan?.mode==='clarify'&&plan.missing)break
      }
      return {mode:'clarify',question:'刚才的预约还在等你确认楼层。请把分馆和楼层一起告诉我，尚未提交预约。'}
    }
    return answer().then(plan=>{
      choosing=false
      return {...resolve(plan),provider}
    })
  }
  return requestIntent(provider,safeText,instruction,localTime,tools,options.signal,message).then(plan=>{
    assertAllowed()
    choosing=false
    return {...resolve(plan??intent),provider}
  })
}
