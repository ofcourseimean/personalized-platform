import { NavigationMemory } from './navigationMemory'
import type { RunAgentInput } from '../../companion/agent/runtime'
import type { AgentAuditRecord, AgentMessage, AgentToolCall } from '../../companion/agent/types'
import { withCancellation } from '../../companion/agent/runtimeControl'
import { RouteHints } from './experience'
import { VisualTurn } from './turn'
import { visionInstruction, visualName } from './policy'
import type { View } from './types'

export async function browserAdvisor(input:RunAgentInput,messages:AgentMessage[],guard:()=>void,sessionId:string,audit:AgentAuditRecord[]){
  const task=input.services.browserTaskGoal
  if(!task||task.clarification||task.origins.length!==1||task.stages||task.creator||input.mail||input.operation||
    input.context.page!=='browser-query'||input.browserDelivery)return
  const hints=await RouteHints.open(task.origins[0],task.objective)
  guard()
  const instruction=hints?.instruction()
  if(instruction)messages.push({role:'system',content:instruction})
  const ask=input.requestPermission,invoke=input.services.browserVisual
  const vision=task.interactionAllowed && invoke && ask && !task.downloadAllowed ?
    new VisualTurn(input.message,invoke,request=>{
      input.onStatus?.({phase:'waiting_permission',toolName:visualName})
      return ask(request)
    },guard):undefined
  if(vision)messages.push({role:'system',content:visionInstruction})
  return {
    hints,vision,navigation:hints?new NavigationMemory(hints):undefined,
    async execute(call:AgentToolCall,view?:View){
      if(!vision||!view||!vision.tool(view))return {stop:'当前页面没有可用的视觉授权或观察，未派发动作。'}
      input.onStatus?.({phase:'using_tool',toolName:visualName})
      const start=performance.now()
      const result=await withCancellation(vision.run(view,call),input.signal)
      guard()
      const operation=String((call.arguments as {operation?:unknown})?.operation)
      const error=!!result.stop||!!(result.data as {stale?:boolean})?.stale
      const feedback=result.data as {requiresNewPreview?:boolean;dispatched?:boolean;changed?:boolean}|undefined
      const progressed=!feedback?.requiresNewPreview&&!(feedback?.dispatched&&!feedback.changed)
      if(!result.denied)hints?.observe(operation,!error&&progressed)
      const record:AgentAuditRecord={
        id:'agent-audit-'+crypto.randomUUID(),timestamp:new Date().toISOString(),sessionId,toolName:visualName,
        arguments:{browserRead:true},resultStatus:error?'error':'success',permissionDecision:result.denied?'denied':'allowed',
        durationMs:Math.round(performance.now()-start),
        ...(error?{errorCode:result.denied?'PermissionDenied':'ExecutionFailed'}:{}),
      }
      audit.push(record)
      input.onAudit?.(record)
      if(result.data)messages.push({role:'assistant',content:'',toolCallId:call.id,toolName:call.name,toolCall:call},
        {role:'tool',toolCallId:call.id,toolName:call.name,content:JSON.stringify(result.data)})
      return result
    },
  }
}
