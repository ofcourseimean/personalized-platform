import type { LibraryData } from '../../../domain/models'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { browserContext,forgetBrowserTurn } from '../../browser-connection/taskSession'
import { cancelBrowserHandoff } from '../../browser-connection/managed/handoff'
import { clearLiveStatusTarget,hasLiveStatusTarget } from '../liveStatusSession'
import { clearFolderChoice,folderChoiceCount } from './folderFlow'
import { clearTransferTurn,pending } from './transferChoices'
import { forgetRecentTurn } from './turnRouting'

import { forgetDeviceTurn } from './remoteDeviceTurn'

const identities = new Map<string,{signature:string}>()
type ScheduleDraft = { ids:string[]; expires:number }
const schedules = new Map<string,ScheduleDraft>()
const signatureOf = ({companion,settings}:LibraryData) =>
  JSON.stringify([companion.provider,companion.permissions,companion.computer,companion.browser,settings.trust])

// Keep only references to this lane's local user turns. A time answer is
// never enough to authorize a task after history or the draft disappears.
function scheduleMessages(data:LibraryData,channel:string,draft?:ScheduleDraft) {
  const {trust}=data.settings
  if (!draft || draft.expires<=Date.now() || !trust.retainConversationHistory || !trust.shareRecentConversation) return
  const scope=channel.endsWith(':private')?'local':'ordinary-local'
  const rows=draft.ids.map(id=>data.companion.messages.find(item=>
    item.id===id && item.role==='user' && item.syncScope===scope && item.localOnly))
  if(rows.every(row=>row!==undefined))return rows.map(row=>row.content)
}

export function clearTurnContext(channel:string) {
  forgetDeviceTurn(channel)
  identities.delete(channel)
  schedules.delete(channel)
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
  const {companion}=data
  const identity=signatureOf(data)
  if(identities.has(channel)&&identities.get(channel)?.signature!==identity)clearTurnContext(channel)
  const generation={signature:identity}
  identities.set(channel,generation)
  const browser=browserContext(companion,channel)
  const transfer=pending.get(channel)
  const folder=folderChoiceCount(channel)
  const live=hasLiveStatusTarget(channel)
  const draft=schedules.get(channel)
  const schedule=!!scheduleMessages(data,channel,draft)
  if(!schedule)schedules.delete(channel)
  const current=transfer && transfer.expires>Date.now()?transfer:undefined
  const labels=current?.files?.map(f=>f.name)??current?.devices.map(d=>d.name)??[]
  const slots={
    browser,folder:folder||undefined,live:live||undefined,schedule:schedule||undefined,
    transfer:current?{kind:current.files?'file':'device',count:labels.length}:undefined,
  }
  const text=labels.map((label,index)=>({label,index})).sort((a,b)=>b.label.length-a.label.length)
    .reduce((text,{label,index})=>label?text.replace(new RegExp(label.replace(/[.*+?^$()|[\]\\{}]/gu,'\\$&'),'giu'),'[候选'+(index+1)+']'):text,message)
  const instruction=browser||folder||live||current||schedule?
    '\n本会话可续接的任务摘要 '+JSON.stringify(slots)+
    '\n若本轮补充条件、选择候选或继续先前任务，返回 {"mode":"continue","task":"browser"}，task 只能选摘要中的 browser、transfer、folder、live 或 schedule。选网站、补充楼层属于 browser。选择列出的文件、设备或目录时在 continue 内增加 choice（从 1 开始，仅依据本轮明确序号或候选占位符，不能猜）。同一个主播再次查询用 continue 和 live，换人或补充昵称用新 live 并引用原话。若有待补充的定时任务，本轮仅回答执行时间或周期时用 {"mode":"continue","task":"schedule"}。明确放弃待续任务用 {"mode":"cancel"}。普通插话、独立新问题按新请求判断，不要擅自续接。': ''
  const active=()=>identities.get(channel)===generation
  function scheduleTurn(resume:boolean) {
    const previous=resume?draft:undefined
    const current=()=>useLibraryStore.getState().data
    const messages=scheduleMessages(current(),channel,previous)
    if(resume && !messages)return
    schedules.delete(channel)
    const assertAllowed=()=>{
      if(!active() || signatureOf(current())!==identity || previous && !scheduleMessages(current(),channel,previous))
        throw Error('定时任务的上下文已变化或过期，请重新说明安排。')
    }
    return {
      messages,
      assertAllowed,
      remember(id:string) {
        assertAllowed()
        const next={ids:[...(previous?.ids??[]),id],expires:previous?.expires??Date.now()+300_000}
        if(next.ids.length<=4 && scheduleMessages(current(),channel,next))schedules.set(channel,next)
      },
    }
  }
  return {text,instruction,slots,active,scheduleTurn}
}
