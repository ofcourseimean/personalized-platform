import type { AgentMessage, AgentToolCall, AgentToolDefinition } from './types'
import { withCancellation, type modelLoop } from './runtimeControl'
import { validateArguments } from './toolRegistry'

const choice:AgentToolDefinition={
  name:'agent.request',scope:'none',capability:'read',risk:'read_only',
  description:'当前观察遇到阻碍。选择 wait 延迟后只读复查，rescan 立即重新观察，或 handoff 请用户接手。',
  inputSchema:{type:'object',properties:{need:{type:'string',enum:['wait','rescan','handoff']}},
    required:['need'],additionalProperties:false},
}

// This decision is part of the normal protected model loop and uses its
// remaining turn budget. The model cannot name a tab, tool or prior action.
export async function reconsiderObservation(
  call:AgentToolCall,pending:boolean,messages:AgentMessage[],generate:ReturnType<typeof modelLoop>,signal?:AbortSignal,
) {
  messages.push({role:'assistant',content:'',toolCallId:call.id,toolName:call.name,toolCall:call},
    {role:'tool',toolCallId:call.id,toolName:call.name,content:JSON.stringify({verified:false,reason:pending?'loading':'stale'})})
  const result=await generate([choice],true,true,
    '常规观察未取得有效页面。仅通过 agent.request 选择是否再核对一次原标签页，不能重发动作、猜测结果或改变目标。')
  if(!('response' in result)||result.response.type!=='tool_call')return false
  const decision=result.response.call
  if(decision.name!==choice.name)return false
  const args=validateArguments(choice,decision.arguments)
  if(!args||Object.keys(args).length!==1||!['wait','rescan'].includes(String(args.need)))return false
  if(args.need==='wait')await withCancellation(new Promise(resolve=>setTimeout(resolve,900)),signal)
  messages.push({role:'assistant',content:'',toolCallId:decision.id,toolName:decision.name,toolCall:decision},
    {role:'tool',toolCallId:decision.id,toolName:decision.name,content:'{"refresh":true,"verified":false}'})
  return true
}
