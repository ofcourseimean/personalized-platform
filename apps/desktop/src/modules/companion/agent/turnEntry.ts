import { namedLiveTurn } from '../../browser-connection/workflows/namedLive'
import { parseLiveStatusIntent } from '../../../domain/liveStatusIntent'
import type { LibraryData } from '../../../domain/models'
import type { CompanionTurnOptions } from '../companionConversation'
import { consumeLiveTarget,continueLiveStatusTurn } from '../liveStatusSession'
import { forgetBrowserTurn,prepareBrowserTurn } from '../../browser-connection/taskSession'
import { localBrowserTurn } from '../../browser-connection/workflows/turn'
import { isFloorAnswer } from '../../browser-connection/workflows/requests'
import { parseBrowserDelivery } from '../../browser-connection/deliveryPlan'
import { prepareFolderFlow } from './folderFlow'
import { clearTurnContext,turnContext } from './turnContext'
import { askForSite } from './modelBrowserTask'
import type { BrowserTaskGoal } from '../../browser-connection/taskGoal'
import { cancelBrowserHandoff } from '../../browser-connection/managed/handoff'
import { lookupLocalFile } from './localFileLookup'
import { ordinalIndex,prepareTransferTurn } from './transferTurn'
import { isScheduledRequest } from './scheduledIntent'
import { decideTurn } from './turnRouting'
import type { AgentContextSnapshot, AgentToolDefinition } from './types'
import type { IntentPlan } from './intentPlan'
import { deviceBinding,forgetDeviceTurn } from './remoteDeviceTurn'

interface Entry {
  data:LibraryData
  channel:string
  resuming?:BrowserTaskGoal
  userText:string
  directText:string
  options:CompanionTurnOptions
  definitions:AgentToolDefinition[]
  localTime:AgentContextSnapshot['localTime']
}

// Only explicit operation buttons and validated login handoff tickets are
// already bound. A typed reply, including an ordinal, goes through the router.
export function enterTurn({data,channel,resuming,userText,directText,options,definitions,localTime}:Entry) {
  const {companion}=data
  const bound=!!options.operation || !!resuming
  const context=turnContext(data,channel,directText)
  const floorReply=context.slots.browser?.awaiting==='floor' && context.text===directText && isFloorAnswer(directText)
  const remote=!bound && context.text===directText && definitions.some(tool=>tool.name==='device.run') ?
    deviceBinding(directText,channel,data.settings.trust.retainConversationHistory && data.settings.trust.shareRecentConversation):undefined
  const decide=(repair='')=>decideTurn(context.text,data,localTime,definitions,{
    signal:options.signal,channel,floorReply,context:context.instruction+(remote?.instruction??'')+repair,
    requestPrivacyReview:options.requestPrivacyReview,onStart:()=>options.onStatus?.({phase:'thinking'}),
  })
  const request=bound?undefined:decide()
  if(!request)return dispatch()
  return request.then(async result=>{
    options.signal?.throwIfAborted()
    if(!context.active())throw Error('会话已变化，本次请求已停止。')
    if(remote?.repair(result.intent,!!result.site)) {
      const revised=await decide('\n上次路由与已有设备或传输方向冲突。复核原话，取回对端文件、打开对端应用和在其中操作都只用 device.run。')
      if(revised)return dispatch(revised)
    }
    return dispatch(result)
  }).finally(()=>options.onStatus?.(undefined))

  function dispatch(routing?:Awaited<ReturnType<typeof decideTurn>>) {
    options.signal?.throwIfAborted()
    if(!context.active())throw Error('会话已变化，本次请求已停止。')
    const fallback=!routing && !bound && companion.provider.providerId==='mock'
    const device=routing ? remote?.resolve(routing.intent,!!routing.site) : undefined
    if(!device)forgetDeviceTurn(channel)
    const plan=device ?? routing?.intent ?? (routing&&!routing.site
      ?{mode:'clarify' as const,question:'模型回复中缺少有效的任务信息，尚未执行操作。请重试。'}:undefined)
    const next=plan?.mode==='continue'?plan.task:undefined
    const canResume=next && context.slots[next]
    const scheduleTurn=(plan?.mode==='schedule' || plan?.mode==='clarify' && plan.missing==='time' ||
      next==='schedule' && canResume) ? context.scheduleTurn(next==='schedule') : undefined
    const follow=plan?.mode==='continue'?plan:undefined
    const selected=follow?.task==='folder'||follow?.task==='transfer'?follow.choice:undefined
    const liveSubject=next==='live'&&canResume?consumeLiveTarget(channel):undefined
    const choice=fallback||next==='transfer'&&canResume ? prepareTransferTurn(directText,channel,options,null,selected):undefined
    let folderFlow=!choice&&(fallback||next==='folder'&&canResume)?prepareFolderFlow(userText,companion.computer,channel,null,selected):undefined
    const resolvedText=scheduleTurn?.messages ? [...scheduleTurn.messages,userText].join('\n补充执行条件：') :
      !choice&&!folderFlow&&fallback
      ?continueLiveStatusTurn(userText,companion.name,channel):userText
    const selectingSite=!device && !!context.slots.browser?.choices && (plan?.mode==='browser'||!!routing?.site)
    const prepared=resuming?{message:userText,resolvedFromClarification:false,chosenTask:resuming}:
      !choice&&!folderFlow&&(fallback||selectingSite||next==='browser'&&canResume)
        ?prepareBrowserTurn(resolvedText,companion,channel,selectingSite?'choice':next?'continue':'local',follow?.task==='browser'?follow:undefined):undefined
    const clean=prepared?.message??resolvedText
    const continuing=!!prepared?.chosenTask || !!prepared?.booking || clean!==userText
    const ordinal=fallback && !continuing && !choice && !folderFlow &&
      ordinalIndex(directText)!==undefined && directText.includes('第')
    const scheduled=!!scheduleTurn?.messages||plan?.mode==='schedule'||(fallback&&!continuing&&!choice&&!folderFlow&&!ordinal&&isScheduledRequest(userText))
    let transfer=choice??(plan?.mode==='file_lookup' ? ()=>lookupLocalFile(plan,options.signal) : plan?.mode==='transfer'
      ?prepareTransferTurn(directText,channel,options,plan.target)
      :fallback&&!continuing&&!scheduled&&!folderFlow&&!ordinal?prepareTransferTurn(directText,channel,options):undefined)
    if(plan?.mode==='cancel'){
      clearTurnContext(channel)
      transfer=async()=>'已清除本次对话的待续任务。已发出的操作请在任务记录中核对。'
    }else if(!fallback && context.text!==directText && next!=='transfer'){
      transfer=async()=>'文件候选仍保留在本机。要继续发送，请回复对应的序号。'
    }else if(next && !choice && !folderFlow && !continuing && !liveSubject && !scheduleTurn?.messages){
      transfer=async()=>'没有能与这条回复对应的待续任务。请补充原目标或重新选择。'
    }else if(plan?.mode==='folder'||plan?.mode==='count'){
      folderFlow=prepareFolderFlow(userText,companion.computer,channel,plan)
    }else if(fallback&&!folderFlow&&!transfer&&!continuing&&!scheduled&&!ordinal)folderFlow=prepareFolderFlow(userText,companion.computer,channel)
    const ask=(plan?.mode==='browser' && !routing?.site || plan?.mode==='clarify' && (plan.missing==='site'||plan.missing==='target'&&/邮箱|邮件|收件箱/iu.test(directText)))
      ?askForSite(directText,companion):undefined
    const site=device?undefined:prepared?.resolvedFromClarification && prepared.chosenTask ? prepared.chosenTask : routing?.site??ask
    const browser=!!site||plan?.mode==='browser'||next==='browser'&&continuing
    const selection=prepared?.booking||resuming?.localWorkflow==='booking'?'book':plan?.mode==='seat'?plan.action:browser?'browser':undefined
    if((selection||site)&&!resuming&&!transfer){
      cancelBrowserHandoff(options.conversationChannel??'main')
      forgetBrowserTurn(channel)
    }
    let localBrowser=!options.operation&&!transfer&&!folderFlow&&!scheduled&&!ordinal&&(fallback||selection||resuming)
      ?localBrowserTurn(prepared?.booking?clean:directText,channel,
        site?{message:clean,resolvedFromClarification:false,chosenTask:site}:prepared,options,selection)
      :undefined
    const requestedDelivery=!bound&&!transfer&&!scheduled&&!folderFlow&&(fallback||browser)?parseBrowserDelivery(clean):undefined
    let intent:IntentPlan|undefined
    if(scheduleTurn?.messages)intent={mode:'schedule'}
    else if(plan?.mode==='clarify' && plan.missing==='time' &&
      (!data.settings.trust.retainConversationHistory || !data.settings.trust.shareRecentConversation)){
      intent={...plan,question:'当前未开启历史对话续接。请把要做的事和具体执行时间写在同一条消息里。'}
    }else if(next==='live'){
      const subject=liveSubject
      intent=subject?{mode:'live',subject}:{mode:'clarify',question:'请补充要查询的主播昵称。'}
    }else if(ordinal)intent={mode:'chat'}
    else if(plan?.mode==='browser_status')intent={mode:'read',tools:['browser.status']}
    else if(plan && (plan.mode==='chat'||plan.mode==='clarify'||plan.mode==='read'||plan.mode==='act'||plan.mode==='plan'||
      plan.mode==='schedule'||plan.mode==='live'||plan.mode==='live_room'||plan.mode==='browser'))intent=plan
    const named=intent?.mode==='live'?intent.subject:fallback?parseLiveStatusIntent(resolvedText):undefined
    if(named && !bound && !transfer && !scheduled && !folderFlow && !site && !localBrowser){
      localBrowser=namedLiveTurn(named,resolvedText,channel,options)
    }
    return {transfer,scheduled,scheduleTurn,folderFlow,localBrowser,prepared,resolvedText,clean,requestedDelivery,
      intent,site,provider:routing?.provider}
  }
}
