import type { CompanionTurnOptions } from '../../companion/companionConversation'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { rememberBrowserTurn, type prepareBrowserTurn } from '../taskSession'
import { librarySeatOrigin } from '../librarySeats'
import { localListTask, seatRequest } from './requests'
import { usesManaged } from '../backend'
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
  if (kind==='book' && usesManaged(browser,librarySeatOrigin) &&
    browser?.sites.includes(librarySeatOrigin) && browser.interactionSites?.includes(librarySeatOrigin)
    && (companion.permissions.writeActions || companion.permissions.fullAccess)) {
    return async()=>{
      const reply=await booking(text,kind,options)
      if (/^想去|^想坐|^请指定今天|^请告诉我具体/u.test(reply)) {
        rememberBrowserTurn({objective:'page',origins:[librarySeatOrigin],candidates:[librarySeatOrigin]},
          companion,channel,text,'booking')
      }
      return reply
    }
  }
  const task=localListTask(goal,companion,prepared?.chosenTask)
  if (!task) return
  return async()=>{
    const session=localSession(goal,task,options)
    const result=await queryList(session,goal,task.objective==='mail')
    session.guard()
    rememberBrowserTurn(task,companion,channel,goal)
    return result
  }
}
