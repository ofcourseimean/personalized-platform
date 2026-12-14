import { act,cleanup,renderHook,waitFor } from '@testing-library/react'
import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { useBrowserRecording } from './useBrowserRecording'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { createSeedLibrary } from '../../../domain/seed'
const mock=vi.hoisted(()=>({native:vi.fn(),configure:vi.fn()}))
vi.mock('../native',()=>({browserNative:mock.native,configureBrowser:mock.configure}))
const origin='https://mail.example.com',record={id:'b'.repeat(64),origin,tabId:7,phase:'recording',events:[],remainingSeconds:299}
beforeEach(()=>{
  vi.stubGlobal('__TAURI_INTERNALS__',{});mock.native.mockReset();mock.configure.mockResolvedValue({epoch:3})
  const data=createSeedLibrary();data.companion.browser={enabled:true,sites:[origin]};data.companion.permissions.fullAccess=true;data.settings.trust.externalAiProcessing=false;useLibraryStore.setState({data})
})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
it('opens a dedicated semantic demonstration explicitly, without Edge extension or AI consent',async()=>{
  useLibraryStore.getState().data.companion.browser!.backend='managed'
  mock.native.mockImplementation(async(name,args)=>name==='managed_browser_configure'?{epoch:3}:name==='managed_browser_record'&&args.command.action==='begin'?record:null)
  const {result,unmount}=renderHook(useBrowserRecording)
  await act(async()=>{await result.current.begin(origin)})
  expect(result.current.record?.id).toBe(record.id)
  expect(mock.native).toHaveBeenCalledWith('managed_browser_record',{command:{action:'begin',origin,url:origin},expectedEpoch:3})
  expect(mock.native.mock.calls.some(([name])=>name.startsWith('browser_bridge'))).toBe(false)
  unmount();await waitFor(()=>expect(mock.native).toHaveBeenCalledWith('managed_browser_record',{command:{action:'cancel',recordingId:record.id},expectedEpoch:3}))
})
it('cancels a late begin after leaving rather than orphaning capture',async()=>{
  const {result,unmount}=renderHook(useBrowserRecording)
  let finish!:(value:unknown)=>void;mock.native.mockImplementation((name,args)=>name==='managed_browser_configure'?Promise.resolve({epoch:3}):args?.command.action==='begin'?new Promise(resolve=>{finish=resolve}):Promise.resolve(null))
  let pending!:Promise<void>;act(()=>{pending=result.current.begin(origin)});await waitFor(()=>expect(finish).toBeTypeOf('function'));unmount();finish(record);await pending
  await waitFor(()=>expect(mock.native).toHaveBeenCalledWith('managed_browser_record',{command:{recordingId:record.id,action:'cancel'},expectedEpoch:3}))
})
it('refuses changed authorizations or a different page in a late response',async()=>{
  const {result}=renderHook(useBrowserRecording)
  mock.native.mockImplementation(async (name,args)=>{if(name==='managed_browser_configure')return {epoch:3};if(args.command.action==='begin'){useLibraryStore.getState().data.companion.browser!.sites=[];return record}return null})
  await act(async()=>{await result.current.begin(origin)});expect(result.current.error).toContain('设置已变化');expect(result.current.record).toBeNull()
  await waitFor(()=>expect(mock.native).toHaveBeenCalledWith('managed_browser_record',{command:{recordingId:record.id,action:'cancel'},expectedEpoch:3}))
})
