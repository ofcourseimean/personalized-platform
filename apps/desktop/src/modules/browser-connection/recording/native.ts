import { browserNative } from '../native'
import { configureManagedBrowser } from '../managed/native'
import type { BrowserRecording } from './types'
export async function recordingStatus(){
  const state=await configureManagedBrowser()
  return browserNative<BrowserRecording|null>('managed_browser_record',{command:{action:'status'},expectedEpoch:state.epoch})
}
export async function recordingControl(recordingId:string,action:'pause'|'resume'|'stop'|'cancel'){
  const state=await configureManagedBrowser()
  return browserNative<BrowserRecording|null>('managed_browser_record',{command:{action,recordingId},expectedEpoch:state.epoch})
}
