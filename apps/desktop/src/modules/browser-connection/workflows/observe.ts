import type { BrowserReadRequest, BrowserSnapshot } from '../native'
import { BrowserQueryFlow } from '../queryFlow'
import type { BrowserTaskGoal } from '../taskGoal'
import type { LocalSession } from './local'

// Local adapters use the same tab selection, re-observation and interruption
// rules as the model loop. Only fresh, verified observations reach a parser.
export function observationLoop(session:LocalSession, task:BrowserTaskGoal, goal:string) {
  const flow=new BrowserQueryFlow(task,goal)
  const origin=session.origin
  let tabId:number|undefined
  return async function next() {
    let request:BrowserReadRequest=tabId===undefined?{kind:'ensure',origin}:{kind:'observe',origin,tabId}
    for(let step=0;step<8;step++){
      const name=request.kind==='ensure'?'browser.ensure_page':request.kind==='tabs'?'browser.tabs':'browser.observe'
      const call={id:crypto.randomUUID(),name,arguments:{origin,tabId:request.tabId}}
      let result:BrowserSnapshot|undefined
      let failure:unknown
      try {result=await session.read(request)}
      catch(error){failure=error}
      session.guard()
      const decision=flow.advance(call,result?{success:true,data:result}:{
        success:false,error:{code:'ExecutionFailed',message:'页面未就绪',browserCode:(failure as {browserCode?:string})?.browserCode},
      })
      if(decision?.interruption==='login') return session.login((result?.data as {loginState?:string})?.loginState)
      if(decision?.reply)return decision.reply
      if(decision?.nextCall){
        const next=decision.nextCall
        const id=(next.arguments as {tabId?:number}).tabId
        if(next.name==='browser.tabs')request={kind:'tabs',origin}
        else if(next.name==='browser.ensure_page')request={kind:'ensure',origin}
        else if(id!==undefined && ['browser.observe','browser.read_page'].includes(next.name)){
          if(request.kind==='observe' && id===tabId)await new Promise(resolve=>setTimeout(resolve,350))
          request={kind:'observe',origin,tabId:id}
        }else break
        continue
      }
      if(!result?.verified || !result.data || request.kind!=='observe' || request.tabId===undefined)break
      tabId=request.tabId
      return {tabId,data:result.data,move:(target:number)=>{tabId=target}}
    }
    return '页面还在变化，暂时无法核实列表。'
  }
}
