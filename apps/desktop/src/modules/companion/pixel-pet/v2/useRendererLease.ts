import { invoke } from '@tauri-apps/api/core'
import { useEffect } from 'react'

export function useRendererLease(desktop:boolean, active:boolean) {
  useEffect(()=>{
    if(!desktop)return
    const lease=crypto.randomUUID()
    const publish=()=>{void invoke('pixel_pet_activation',{lease,active:active&&!document.hidden}).catch(()=>{})}
    publish();document.addEventListener('visibilitychange',publish)
    return()=>{document.removeEventListener('visibilitychange',publish);void invoke('pixel_pet_activation',{lease,active:false}).catch(()=>{})}
  },[desktop,active])
}
