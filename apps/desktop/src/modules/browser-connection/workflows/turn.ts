import { librarySeatOrigin } from '../librarySeats'
import type { CompanionTurnOptions } from '../../companion/companionConversation'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { rememberBrowserTurn, type prepareBrowserTurn } from '../taskSession'
import { localListTask, seatRequest } from './requests'
import { booking } from './booking'
import { localSession } from './local'
import { queryList } from './list'

export function localBrowserTurn(text:string, channel:string, prepared:ReturnType<typeof prepareBrowserTurn>|undefined,
  options:CompanionTurnOptions) {
  const { companion }=useLibraryStore.getState().data
  const kind=seatRequest(text)
  const goal=prepared?.message??text
  if (kind==='preference') return () => booking(text,kind,options)
  const browser=companion.browser
  if (kind==='book' && browser?.sites.includes(librarySeatOrigin) &&
      browser.interactionSites?.includes(librarySeatOrigin) &&
      (companion.permissions.writeActions || companion.permissions.fullAccess)) return () => booking(text,kind,options,channel)
  const task=localListTask(goal,companion,prepared?.chosenTask)
  if (!task) return
  return async()=>{
    const session=localSession(goal,task,options)
    const result=await queryList(session,goal,task.objective==='mail')
    session.guard()
    if(typeof result!=='string' && task.objective==='page' && browser?.semanticRouting && companion.provider.providerId!=='mock'
      && task.interactionAllowed && !task.publicSearch && !options.resumeBrowserTask) {
      // Only a read with no attempted action can delegate. No previous page
      // content or references cross into the model session.
      return {continueWith:task}
    }
    rememberBrowserTurn(task,companion,channel,goal)
    return typeof result==='string'?result:result.reply
  }
}
