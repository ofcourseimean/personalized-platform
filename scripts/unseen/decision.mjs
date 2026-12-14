// Isolated sites only. The decision maker never receives fixture IDs, hidden
// states, DOM source, grading keys, profiles, API credentials or a browser handle.
import { workflow } from '../../apps/desktop/browser-runtime/workflow.mjs'

export function modelDriver(decide){
  return async (engine,{origin,goal},metrics,staging)=>{
    const request=async(kind,args={})=>{
      metrics.steps++
      return engine.request({kind,origin,...args})
    }
    const tabs=await request('ensure')
    if(tabs.length!==1)throw Error('AMBIGUOUS_TAB')
    let tabId=tabs[0].tabId,receipt,previous=''
    const history=[]
    for(let round=1;round<=9;round++){
      const view=await request('observe',{tabId})
      const ref={origin,tabId,observationId:view.observationId}
      const controls=view.controls.map(({operation,name},i)=>({number:i+1,operation,name}))
      let shot
      if(view.visual?.canvases){
        metrics.steps++
        shot=await workflow(engine,{kind:'visual_capture',...ref})
      }
      const state={goal,round,text:view.text.slice(0,4500),controls,receipt,previous,history:[...history],
        ...(shot?{image:{width:shot.width,height:shot.height,base64:shot.imageBase64}}:{})}
      const {decision,usage,source}=await decide(state,staging,metrics)
      if(source==='interactive')metrics.interactiveDecisions=(metrics.interactiveDecisions??0)+1
      if(usage&&[usage.prompt_tokens,usage.completion_tokens].every(n=>Number.isSafeInteger(n)&&n>=0)){
        metrics.inputTokens=(metrics.inputTokens??0)+usage.prompt_tokens
        metrics.outputTokens=(metrics.outputTokens??0)+usage.completion_tokens
        metrics.measuredCalls=(metrics.measuredCalls??0)+1
      }
      if(!decision||typeof decision!=='object')throw Error('BAD_DECISION')
      const {op,number,query,x,y,answer}=decision
      if(op==='finish'&&typeof answer==='string')return answer.slice(0,500)
      if(op==='handoff'){metrics.human++;return ''}
      if(op==='wait'){await new Promise(resolve=>setTimeout(resolve,700));previous='waited';continue}
      if(view.loading){previous='loading';continue}
      if(op==='point'&&shot&&[x,y].every(n=>Number.isFinite(n)&&n>0&&n<1)){
        metrics.steps++
        metrics.simulatedConfirmations++
        const act=await workflow(engine,{kind:'visual_act',...ref,ticket:shot.ticket,confirmed:true,action:'click',x,y})
        if(act.actionStatus!=='dispatched')throw Error('UNKNOWN_ACTION')
        previous=act.changed?'changed':'unchanged'
      }else if(op==='use'&&Number.isSafeInteger(number)&&view.controls[number-1]){
        const {operation,id}=view.controls[number-1]
        if(query!==undefined&&(typeof query!=='string'||query.length>160))throw Error('INVALID_PARAMETER')
        const result=await request('act',{tabId,interaction:{observationId:view.observationId,elementId:id,operation,query}})
        if(result.actionStatus==='downloaded')receipt={name:result.attachment.name,bytes:result.attachment.bytes}
        else if(result.actionStatus!=='dispatched')throw Error('UNKNOWN_ACTION')
        tabId=result.nextTabId??tabId
        previous=result.actionStatus
      }else throw Error('INVALID_TARGET')
      history.push({op,number,previous})
    }
    throw Error('STEP_LIMIT')
  }
}
