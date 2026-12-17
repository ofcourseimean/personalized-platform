import { namedLive } from './named-live.mjs'
import { libraryIdentity } from './identity.mjs'
import { visualWorkflow } from './visual-workflow.mjs'
import { readRows } from './structured-rows.mjs'
import { checkLibrarySession, prepareSeats, submitSeat, disposeSeat } from './seat-workflow.mjs'

export async function workflow(engine, request) {
  if (engine.mode==='login' || engine.mode==='recording') throw Error('BROWSER_LOGIN_ACTIVE')
  if (request.kind==='visual_capture' || request.kind==='visual_act') return visualWorkflow(engine,request)
  if (request.kind==='namedLive') return namedLive(engine,request.name)
  if (request.kind==='rows') return readRows(engine,request)
  const site='https://seat.lib.tsinghua.edu.cn'
  if (!engine.sites.includes(site) || !engine.interactions.includes(site)) throw Error('BROWSER_SITE_PERMISSION')
  if (request.kind==='seatLogin'||request.kind==='seatLoginCheck') {
    if(!engine.logins?.includes(site)||!engine.identities?.includes(site))throw Error('BROWSER_SITE_PERMISSION')
    if(![35,64,89,6,19,29].includes(request.venue))throw Error('BROWSER_ARGUMENT')
    const deadline=performance.now()+32000
    await engine.launch('background',site)
    engine.taskSite=site
    if(request.kind==='seatLoginCheck')return checkLibrarySession(engine,site,request.venue)
    const reason=await libraryIdentity(engine,site,site+'/home/web/seat/area/'+request.venue,deadline)
    return reason==='continued'?{state:'verify'}:{state:'login',reason}
  }
  if (request.kind==='seats') {
    await disposeSeat(engine)
    await engine.launch('background',site)
    engine.taskSite=site
    return prepareSeats(engine,site,request)
  }
  if (!engine.booking?.ticket || engine.booking.ticket!==request.ticket) throw Error('BROWSER_STALE')
  if (request.kind==='discard') { await disposeSeat(engine); return {state:'discarded'} }
  if (request.kind!=='reserve' || request.confirmed!==true) throw Error('BROWSER_ARGUMENT')
  return submitSeat(engine)
}
