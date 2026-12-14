import { useLibraryStore } from '../../../state/useLibraryStore'
import { browserConnectionEnabled } from '../authority'
import { browserNative,type BrowserConnectionStatus } from '../native'
import { cancelBrowserHandoff,resumeAfterLogin,waitingBrowserHandoff } from './handoff'
export interface ManagedBrowserStatus extends BrowserConnectionStatus {backend:'managed';mode:'login'|'background'|'recording'}
let queue=Promise.resolve()
export function configureManagedBrowser(invalidate=false):Promise<ManagedBrowserStatus>{
  const next=queue.catch(()=>undefined).then(async()=>{
    if(invalidate)await browserNative('managed_browser_cancel')
    const settings=useLibraryStore.getState().data.companion.browser
    return browserNative<ManagedBrowserStatus>('managed_browser_configure',{enabled:browserConnectionEnabled(),sites:settings?.sites??[],interactionSites:settings?.interactionSites??[],cachedLoginSites:settings?.cachedLoginSites??[],...(settings?.identitySites?.length?{identitySites:settings.identitySites}:{})})
  })
  queue=next.then(()=>undefined,()=>undefined);return next
}
export function stopManagedBrowser(){cancelBrowserHandoff();return browserNative<void>('managed_browser_cancel')}
export async function finishManagedBrowserLogin(){
  const status=await configureManagedBrowser()
  const result=await browserNative<{origin?:string}>('managed_browser_finish_login',{expectedEpoch:status.epoch})
  const resumed=resumeAfterLogin(result.origin,status.epoch)
  return {status:{...status,mode:'background' as const},resumed,waiting:waitingBrowserHandoff()}
}
