import { useEffect } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { libraryRepository } from '../infrastructure/libraryRepository'
import { flushEdits } from './chapterWrites'
import { useLibraryStore } from './useLibraryStore'

export function useSaveBeforeExit(ready:boolean) {
  useEffect(()=>{
    if (!ready || !('__TAURI_INTERNALS__' in window)) return
    let active = true
    let closing = false
    const notify = (action:string)=>invoke('library_exit_state',{action})
    const stop = listen('library:request-exit', async()=>{
      if (!active || closing) return
      closing = true
      const previous = document.body.inert
      document.body.inert = true
      try {
        if (!await flushEdits()) throw new Error()
        const state = useLibraryStore.getState()
        if (state.saveStatus === 'error') {
          if (state.health?.storage === 'unavailable') throw new Error()
          await libraryRepository.save(state.data)
          if (useLibraryStore.getState().data===state.data) useLibraryStore.setState({saveStatus:'saved'})
        }
        await libraryRepository.whenIdle()
        await notify('saved')
      } catch {
        document.body.inert = previous
        closing = false
        await notify('cancel').catch(()=>undefined)
        const main=getCurrentWindow()
        await main.show().catch(()=>undefined)
        await main.setFocus().catch(()=>undefined)
        window.alert('未能确认资料已保存，已取消退出。请保留窗口，检查存储后重试。')
      }
    })
    void stop.then(unlisten=>active ? notify('ready') : unlisten()).catch(()=>undefined)
    return ()=>{ active=false; void stop.then(unlisten=>unlisten()).catch(()=>undefined) }
  },[ready])
}
