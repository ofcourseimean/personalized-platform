import type { RunAgentInput } from './runtime'
import type { AgentMessage, AgentModelResponse, AgentToolDefinition, AgentErrorCode } from './types'
import { safeError } from '../replies/safety'

function modelErrorMessage(error: unknown) {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return '模型请求失败'
}

export class AgentRuntimeError extends Error {
  readonly code: AgentErrorCode
  constructor(code: AgentErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

function cancellationError() {
  return new AgentRuntimeError('AgentCancelled', '已中止本轮回答')
}

export function throwIfCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw cancellationError()
}

export function withCancellation<T>(operation: Promise<T>, signal?: AbortSignal) {
  if (!signal) return operation
  throwIfCancelled(signal)
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(cancellationError())
    signal.addEventListener('abort', cancel, { once: true })
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
  })
}

type ModelStep = {response:AgentModelResponse;streamed:boolean} | {stop:string} | {repair:true}

export function modelLoop(input:RunAgentInput, messages:AgentMessage[], limit:number) {
  let rounds=0, repaired=false
  return async (tools:AgentToolDefinition[], buffer:boolean, partial:boolean, instruction?:string):Promise<ModelStep>=>{
    let streamed=false
    let prefix=''
    try {
      if (++rounds > limit) throw new AgentRuntimeError('AgentStepLimit', '已达到'+limit+'次模型轮次上限，本轮安全停止')
      const response=await withCancellation(input.provider.generate({
        messages:instruction ? [...messages,{role:'system',content:instruction}] : messages,
        context:input.context, tools,
      },{
        onTextDelta:buffer ? undefined : delta=>{
          if(!streamed){
            prefix+=delta
            // Hold possible presentation envelopes until ReplySession validates them.
            if(!prefix.trim() || /^\s*(?:\{|\x60)/u.test(prefix))return
            delta=prefix
          }
          streamed=true
          input.onTextDelta?.(delta)
        },
        signal:input.signal,
      }),input.signal)
      return {response,streamed}
    } catch(error) {
      if (error instanceof AgentRuntimeError) {
        if (error.code==='AgentStepLimit' && partial) return {stop:error.message}
        throw error
      }
      const message=modelErrorMessage(error)
      if (message.startsWith('MODEL_TOOL_ARGUMENTS_INVALID:') && !repaired) {
        repaired=true
        if (streamed) input.onTextReset?.()
        messages.push({role:'system',content:'上一条 Tool Call 的 arguments 不是完整有效的 JSON，应用没有执行任何动作。请重新生成一次 Tool Call：只输出符合目标 Tool schema 的参数，不要使用 Markdown 代码块、注释或尾随逗号；字符串中的换行和引号必须正确转义。'})
        return {repair:true}
      }
      input.onStatus?.({phase:'error',message})
      if (partial) return {stop:'后续模型说明未生成：'+safeError(message)+'。'}
      throw new AgentRuntimeError('ModelError',message)
    }
  }
}
