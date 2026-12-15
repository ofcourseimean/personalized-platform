import type { LibraryData } from '../../../domain/models'
import type { CompanionTurnOptions } from '../companionConversation'
import { clearLiveStatusTarget,continueLiveStatusTurn } from '../liveStatusSession'
import { forgetBrowserTurn,prepareBrowserTurn } from '../../browser-connection/taskSession'
import { localBrowserTurn } from '../../browser-connection/workflows/turn'
import { parseBrowserDelivery } from '../../browser-connection/deliveryPlan'
import { clearFolderChoice,prepareFolderFlow } from './folderFlow'
import { clearTransferTurn } from './transferChoices'
import { lookupLocalFile } from './localFileLookup'
import { ordinalIndex,prepareTransferTurn } from './transferTurn'
import { isScheduledRequest } from './scheduledIntent'
import { decideTurn } from './turnRouting'
import type { AgentContextSnapshot, AgentToolDefinition } from './types'
import type { IntentPlan } from './intentPlan'

interface Entry {
  data:LibraryData
  channel:string
  resumeBooking:boolean
  userText:string
  directText:string
  options:CompanionTurnOptions
  definitions:AgentToolDefinition[]
  localTime:AgentContextSnapshot['localTime']
}

// Only continuations backed by local session state can claim a turn before
// routing. A fresh utterance goes to the tool-free model before any matcher.
export function enterTurn({data,channel,resumeBooking,userText,directText,options,definitions,localTime}:Entry) {
  const {companion}=data
  const bound=!!options.operation || !!options.resumeBrowserTask
  if(bound){
    clearTransferTurn(channel)
    clearFolderChoice(channel)
    forgetBrowserTurn(channel)
    clearLiveStatusTarget(channel)
  }
  const choice=bound?undefined:prepareTransferTurn(directText,channel,options,null)
  let folderFlow=bound||choice?undefined:prepareFolderFlow(userText,companion.computer,channel,null)
  const resolvedText=bound||choice||folderFlow?userText:continueLiveStatusTurn(userText,companion.name,channel)
  const prepared=bound||choice||folderFlow?undefined:prepareBrowserTurn(resolvedText,companion,channel)
  const clean=prepared?.message??userText
  const continuing=!!prepared?.chosenTask || !!prepared?.booking || clean!==userText
  const ordinal=!bound && !continuing && !choice && !folderFlow &&
    ordinalIndex(directText)!==undefined && directText.includes('第')
  const request=bound||choice||folderFlow||continuing||ordinal?undefined:
    decideTurn(directText,data,localTime,definitions,{
      signal:options.signal,channel,requestPrivacyReview:options.requestPrivacyReview,
      onStart:()=>options.onStatus?.({phase:'thinking'}),
    })
  return request?request.then(dispatch).finally(()=>options.onStatus?.(undefined)):dispatch()

  function dispatch(routing?:Awaited<ReturnType<typeof decideTurn>>) {
    options.signal?.throwIfAborted()
    // Absence of a valid answer from an enabled model must not authorize
    // a legacy shortcut. Only a genuinely local turn may use the fallback.
    const plan=routing?.intent ?? (routing&&!routing.site
      ?{mode:'clarify' as const,question:'模型回复中缺少有效的任务信息，尚未执行操作。请重试。'}:undefined)
    const fallback=!plan && !routing?.site && !bound && !choice && !folderFlow && !ordinal
    const scheduled=plan?.mode==='schedule'||(fallback&&!continuing&&isScheduledRequest(userText))
    const transfer=choice??(plan?.mode==='file_lookup' ? ()=>lookupLocalFile(plan,options.signal) : plan?.mode==='transfer'
      ?prepareTransferTurn(directText,channel,options,plan.target)
      :fallback&&!continuing&&!scheduled?prepareTransferTurn(directText,channel,options):undefined)
    if(transfer){
      forgetBrowserTurn(channel)
      clearFolderChoice(channel)
      clearLiveStatusTarget(channel)
    }else if(plan?.mode==='folder'||plan?.mode==='count'){
      folderFlow=prepareFolderFlow(userText,companion.computer,channel,plan)
    }else if(fallback&&!continuing&&!scheduled)folderFlow=prepareFolderFlow(userText,companion.computer,channel)
    if(scheduled||folderFlow)forgetBrowserTurn(channel)
    const browser=!!routing?.site||plan?.mode==='browser'
    const selection=prepared?.booking||resumeBooking?'book':plan?.mode==='seat'?plan.action:browser?'browser':undefined
    const localBrowser=!options.operation&&!transfer&&!folderFlow&&!scheduled&&(fallback||selection||options.resumeBrowserTask)
      ?localBrowserTurn(prepared?.booking?clean:directText,channel,
        routing?.site?{message:clean,resolvedFromClarification:false,chosenTask:routing.site}:prepared,options,selection)
      :undefined
    const requestedDelivery=!bound&&!transfer&&!scheduled&&!folderFlow&&(fallback||browser)?parseBrowserDelivery(clean):undefined
    let intent:IntentPlan|undefined
    if(ordinal)intent={mode:'chat'}
    else if(plan?.mode==='browser_status')intent={mode:'read',tools:['browser.status']}
    else if(plan?.mode!=='file_lookup'&&plan?.mode!=='transfer'&&plan?.mode!=='count'&&plan?.mode!=='seat')intent=plan
    return {transfer,scheduled,folderFlow,localBrowser,prepared,resolvedText,clean,requestedDelivery,
      intent,site:routing?.site,provider:routing?.provider}
  }
}
