import { bilibiliBrowserSites } from '../../../domain/browser'
import type { CompanionTurnOptions } from '../../companion/companionConversation'
import { liveStatusReply } from '../../companion/agent/liveStatusReply'
import { rememberLiveStatusTarget } from '../../companion/liveStatusSession'
import { requestsQuerySources } from '../../companion/replies/queryAnswer'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { browserAccessEnabled } from '../authority'
import { localSession } from './local'

type LiveResult =
  | {state:'ambiguous'; candidates:Array<{label:string;uid:number}>}
  | {state:'missing'|'unknown'|'incomplete'}
  | {state:'verified';anchorName:string;uid:number;roomId:number;status:string;fetchedAtEpochMs:number}

const cleanName=(value:string)=>value.replace(/[\p{C}\\*_~<>[\]#\x60]/gu,'').slice(0,80).trim()
const validId=(value:number)=>Number.isSafeInteger(value)&&value>0

export function namedLiveTurn(name:string, message:string, channel:string, options:CompanionTurnOptions) {
  const {companion}=useLibraryStore.getState().data
  const subject=name.normalize('NFKC').trim()
  if(!browserAccessEnabled() || !bilibiliBrowserSites.every(site=>companion.browser?.sites.includes(site)))return
  return async()=>{
    if (!/^[\p{L}\p{N}_· -]{2,40}$/u.test(subject))return '请提供完整的 B 站主播昵称或直播间链接。'
    const session=localSession(message,{
      objective:'followed_live',origins:bilibiliBrowserSites,candidates:bilibiliBrowserSites,
    },options)
    const result=await session.request<LiveResult>({kind:'namedLive',name:subject})
    session.guard()
    if(result.state==='ambiguous'){
      const choices=result.candidates.slice(0,5).flatMap(c=>{
        const label=cleanName(c.label)
        return label && validId(c.uid) ? [label+'（UID '+c.uid+'）'] : []
      })
      if(!choices.length)return '暂时无法核实匹配的主播昵称，请提供直播间链接。'
      return '有多位主播匹配，请告诉我完整昵称。'+choices.join('、')
    }
    if(result.state==='incomplete')return '这次没能读取完整的 B 站关注列表，无法确认昵称是否唯一。请稍后再查或给我直播间链接。'
    if(result.state==='missing')return '没有在 B 站核实这个昵称。若使用简称，请确认专用浏览器已登录关注该主播的账号，或告诉我完整昵称。'
    if(result.state!=='verified' || !validId(result.uid) || !validId(result.roomId) ||
      !cleanName(result.anchorName) ||
      !result.anchorName.normalize('NFKC').toLowerCase().includes(subject.toLowerCase()))
      return '暂时无法核实主播身份和实时开播状态。'
    rememberLiveStatusTarget(message,companion.name,channel,subject)
    const anchorName=cleanName(result.anchorName)
    return liveStatusReply({success:true,data:{...result,anchorName}},anchorName,'https://live.bilibili.com/'+result.roomId,requestsQuerySources(message))
  }
}
