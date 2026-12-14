import type { AgentMessage,AgentToolCall,AgentToolDefinition } from './types'
import type { IntentExecution } from './intentPlan'
import { type AdaptiveTurn,requestName } from './adaptiveTurn'
import { withCancellation } from './runtimeControl'
import { visualName } from '../../browser-connection/vision/policy'
import type { browserAdvisor } from '../../browser-connection/vision/session'

type DecisionResult={stop?:string;ask?:string;verified?:string;uncertain?:boolean;next?:AgentToolCall}
type Advisor=Awaited<ReturnType<typeof browserAdvisor>>

// Virtual tools are scoped to one invocation. They must never enter the
// registry used for persisted plans, automatic replay or remote dispatch.
export async function controlDecision(
  call:AgentToolCall,context:{adaptive:AdaptiveTurn;intent:IntentExecution;advisor:Advisor;allowRequest:boolean;observeOnly:boolean;
    tools:AgentToolDefinition[];messages:AgentMessage[];signal?:AbortSignal}
):Promise<DecisionResult|undefined>{
  const {adaptive,intent,advisor,tools,messages,signal}=context
  if(call.name===visualName){
    if(!advisor||context.observeOnly)return {stop:'本轮没有可用的视觉操作。'}
    const result=await advisor.execute(call,adaptive.view)
    if(result.next)adaptive.resetPage()
    return result
  }
  if(call.name!==requestName)return
  if(!context.allowRequest)return {stop:'本轮无法再请求其他能力。'}
  const step=adaptive.respond(call,tools,messages)
  if(step.reply)return {ask:step.reply}
  const need=String((call.arguments as {need?:string})?.need)
  advisor?.hints?.observe(need,true)
  if(step.verify)messages.push({role:'system',content:'请使用当前页面证据实际调用 '+step.verify+'。若证据缺失则继续定位或请求用户补充。'})
  if(step.add){
    if(step.replace){
      const index=tools.findIndex(t=>t.name===step.replace)
      if(index>=0)tools.splice(index,1)
    }
    intent.requireRead(step.add.name,step.replace)
    tools.push(step.add)
    messages.push({role:'system',content:intent.instruction})
  }
  if(step.wait)await withCancellation(new Promise(resolve=>setTimeout(resolve,600)),signal)
  return {next:step.next}
}
