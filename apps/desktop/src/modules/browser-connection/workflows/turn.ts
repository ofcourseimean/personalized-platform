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
  const task=localListTask(goal,companion,prepared?.chosenTask)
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
