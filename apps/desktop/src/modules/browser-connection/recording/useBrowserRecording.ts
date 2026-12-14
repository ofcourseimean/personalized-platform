import { useCallback,useEffect,useRef,useState } from 'react'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { browserConnectionEnabled } from '../authority'
import { browserNative } from '../native'
import type { BrowserRecording } from './types'
import { isBrowserRecording } from './validation'
import { recordingStatus,recordingControl } from './native'
import { configureManagedBrowser } from '../managed/native'
export function useBrowserRecording() {
  const [record,setRecord]=useState<BrowserRecording|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const generation=useRef(0),active=useRef<BrowserRecording|null>(null),mounted=useRef(false),working=useRef(false)
  const apply=(value:BrowserRecording|null)=>{active.current=value;setRecord(value)}
  const discardActive=useCallback(()=>{const current=active.current;if(current)void recordingControl(current.id,'cancel').catch(()=>undefined)},[])
  const stopLifecycle=useCallback(()=>{mounted.current=false;generation.current++;discardActive()},[discardActive])
  useEffect(()=>{
    mounted.current=true
    const refresh=()=>{if(working.current||!('__TAURI_INTERNALS__' in window))return;const version=generation.current;void recordingStatus().then(value=>{if(mounted.current&&version===generation.current){if(value!==null&&!isBrowserRecording(value)){setError('示范状态无法核验，没有读取页面或保存步骤。');return}if(active.current&&!value)setError('示范已停止或权限已变化；未保存步骤已清除。');apply(value)}}).catch(()=>undefined)}
    refresh();const timer=setInterval(refresh,1500)
    return ()=>{clearInterval(timer);stopLifecycle()}
  },[stopLifecycle])
  const run=async(action:()=>Promise<void>)=>{
    if(working.current)return
    working.current=true;setBusy(true);setError('');generation.current++
    try{await action()}catch(reason){if(mounted.current)setError(reason instanceof Error?reason.message:'示范操作未完成')}finally{working.current=false;if(mounted.current)setBusy(false)}
  }
  const begin=(origin:string)=>run(async()=>{
    if(!browserConnectionEnabled()||!useLibraryStore.getState().data.companion.browser?.sites.includes(origin))throw new Error('请选择本次已核验的目标页面。')
    const identity=JSON.stringify(useLibraryStore.getState().data.companion.browser)
    const state=await configureManagedBrowser()
    const url=useLibraryStore.getState().data.companion.browser?.profiles?.find(profile=>profile.origin===origin)?.entryUrl??origin
    const value=await browserNative<BrowserRecording>('managed_browser_record',{command:{action:'begin',origin,url},expectedEpoch:state.epoch})
    if(!isBrowserRecording(value)||value.origin!==origin){void browserNative('managed_browser_cancel').catch(()=>undefined);throw new Error('录制回执无法核验，已停止本次示范。')}
    if(!browserConnectionEnabled()||identity!==JSON.stringify(useLibraryStore.getState().data.companion.browser)){void recordingControl(value.id,'cancel').catch(()=>undefined);throw new Error('网站设置已变化，本次示范已停止。')}
    if(mounted.current)apply(value);else void recordingControl(value.id,'cancel').catch(()=>undefined)
  })
  const control=(action:'pause'|'resume'|'stop'|'cancel')=>run(async()=>{
    const current=active.current;if(!current)return
    const value=await recordingControl(current.id,action)
    if(value!==null&&!isBrowserRecording(value))throw new Error('录制控制回执无法核验，请停止读取后重试。')
    if(mounted.current)apply(value)
  })
  return {record,error,busy,begin,control,done:()=>apply(null)}
}
