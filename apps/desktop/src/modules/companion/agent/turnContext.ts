import type { LibraryData } from '../../../domain/models'
import { browserContext,forgetBrowserTurn } from '../../browser-connection/taskSession'
import { cancelBrowserHandoff } from '../../browser-connection/managed/handoff'
import { clearLiveStatusTarget,hasLiveStatusTarget } from '../liveStatusSession'
import { clearFolderChoice,folderChoiceCount } from './folderFlow'
import { clearTransferTurn,pending } from './transferChoices'
import { forgetRecentTurn } from './turnRouting'

const identities = new Map<string,{signature:string}>()
export function clearTurnContext(channel:string) {
  identities.delete(channel)
  forgetRecentTurn(channel)
  clearFolderChoice(channel)
  forgetBrowserTurn(channel)
  clearTransferTurn(channel)
  clearLiveStatusTarget(channel)
  cancelBrowserHandoff(channel.startsWith('desktop:')?'desktop':'main')
}
export function clearConversationContexts() {
  for (const window of ['main','desktop']) for(const lane of ['ordinary','private']) clearTurnContext(window+':'+lane)
}

// Route hints describe references, never previous text, page data, device keys,
// filenames, paths or grants. Local owners revalidate every reference on use.
export function turnContext(data:LibraryData,channel:string,message:string) {
  const {companion,settings}=data
  const identity=JSON.stringify([companion.provider,companion.permissions,companion.computer,companion.browser,settings.trust])
  if(identities.has(channel)&&identities.get(channel)?.signature!==identity)clearTurnContext(channel)
  const generation={signature:identity}
  identities.set(channel,generation)
  const browser=browserContext(companion,channel)
  const transfer=pending.get(channel)
  const folder=folderChoiceCount(channel)
  const live=hasLiveStatusTarget(channel)
  const current=transfer && transfer.expires>Date.now()?transfer:undefined
  const labels=current?.files?.map(f=>f.name)??current?.devices.map(d=>d.name)??[]
  const slots={
    browser,folder:folder||undefined,live:live||undefined,
    transfer:current?{kind:current.files?'file':'device',count:labels.length}:undefined,
  }
  const text=labels.map((label,index)=>({label,index})).sort((a,b)=>b.label.length-a.label.length)
    .reduce((text,{label,index})=>label?text.replace(new RegExp(label.replace(/[.*+?^$()|[\]\\{}]/gu,'\\$&'),'giu'),'[候选'+(index+1)+']'):text,message)
  const instruction=browser||folder||live||current?
    '\n本会话可续接的任务摘要 '+JSON.stringify(slots)+
    '\n若本轮补充条件、选择候选或继续先前任务，返回 {"mode":"continue","task":"browser"}，task 只能选摘要中的 browser、transfer、folder 或 live。选网站、补充楼层属于 browser。明确放弃待续任务用 {"mode":"cancel"}。普通插话、独立新问题按新请求判断，不要擅自续接。': ''
  return {text,instruction,slots,active:()=>identities.get(channel)===generation}
}
