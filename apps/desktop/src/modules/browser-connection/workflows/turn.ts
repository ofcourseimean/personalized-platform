import { queryUnreadTotal } from './unread'
import { queryInbox } from './inbox'
import { mailPlanner } from './mailPlanner'
import { librarySeatOrigin } from '../librarySeats'
import type { CompanionTurnOptions } from '../../companion/companionConversation'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { rememberBrowserTurn, type prepareBrowserTurn } from '../taskSession'
import { localListTask, seatRequest } from './requests'
import { booking } from './booking'
import { localSession } from './local'
import { queryList } from './list'

export function localBrowserTurn(text:string, channel:string, prepared:ReturnType<typeof prepareBrowserTurn>|undefined,
  options:CompanionTurnOptions,selection?:'book'|'preference'|'browser') {
  const { companion }=useLibraryStore.getState().data
  const kind=selection==='browser'?undefined:selection??seatRequest(text)
  const goal=prepared?.message??text
  if (kind==='preference') return () => booking(text,kind,options)
  const browser=companion.browser
  if (selection==='book')return () => booking(text,selection,options,channel)
  if (kind==='book' && browser?.sites.includes(librarySeatOrigin) &&
      browser.interactionSites?.includes(librarySeatOrigin) &&
      (companion.permissions.writeActions || companion.permissions.fullAccess)) return () => booking(text,kind,options,channel)
  const chosen=prepared?.chosenTask
  const query=chosen?.inbox
  if(chosen && (query||chosen.summary) && chosen.objective==='mail' && !chosen.clarification && chosen.origins.length===1 && !chosen.stages && !chosen.downloadAllowed && chosen.intent!=='review_form'){
    return async()=>{
      const session=localSession(goal,chosen,options)
      const result=query?{reply:await queryInbox(session,goal,query)}:await queryUnreadTotal(session,goal)
      session.guard()
      if('unsupported' in result && result.unsupported && companion.provider.providerId!=='mock')
        return {continueWith:chosen,mail:undefined}
      const {reply}=result
      rememberBrowserTurn(chosen,companion,channel,goal)
      return reply
    }
  }
  const task=chosen?.list && chosen.objective==='mail' && chosen.origins.length===1 && !chosen.clarification &&
    !chosen.stages && !chosen.downloadAllowed && chosen.intent!=='review_form' ? chosen :
    selection==='browser' && companion.provider.providerId!=='mock' ? undefined : localListTask(goal,companion,chosen)
  if (!task) return
  return async()=>{
    const session=localSession(goal,task,options)
    const canPlan=task.interactionAllowed && companion.provider.providerId!=='mock'
    if (canPlan && task.objective==='mail') {
      session.guard()
      return {continueWith:task,mail:mailPlanner(session,goal)}
    }
    if (canPlan && task.objective==='page' && browser?.semanticRouting && !task.publicSearch && !options.resumeBrowserTask) {
      // Stable rows on an arbitrary landing page may belong to another list.
      // Let the planner locate the requested section before collecting evidence.
      session.guard()
      return {continueWith:task}
    }
    const result=await queryList(session,goal,task.objective==='mail')
    session.guard()
    rememberBrowserTurn(task,companion,channel,goal)
    return typeof result==='string'?result:result.reply
  }
}
