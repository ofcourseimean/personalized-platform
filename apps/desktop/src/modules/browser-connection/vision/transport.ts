import { browserNative } from '../native'
import { configureManagedBrowser,stopManagedBrowser } from '../managed/native'
import type { View, VisionInvoke, VisualRequest } from './types'

export function transport(guard:(view:View)=>void, signal?:AbortSignal):VisionInvoke {
  let epoch:number|undefined
  return async <T>(view:View, request:VisualRequest)=>{
    guard(view)
    const status=await configureManagedBrowser()
    guard(view)
    if(!status.enabled||status.mode!=='background'||epoch!==undefined&&epoch!==status.epoch)throw Error('会话已改变')
    epoch=status.epoch
    const cancel=()=>{void stopManagedBrowser().catch(()=>undefined)}
    signal?.addEventListener('abort',cancel,{once:true})
    try {
      const {kind,...args}=request
      const result=await browserNative<T>(kind==='analyze'?'managed_browser_vision':'managed_browser_workflow',
        {request:kind==='analyze'?{...args,...view}:{...request,...view},expectedEpoch:epoch})
      guard(view)
      return result
    } finally { signal?.removeEventListener('abort',cancel) }
  }
}
