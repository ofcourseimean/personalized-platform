import { beforeEach, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { librarySeatOrigin as origin } from '../librarySeats'
import { libraryPreview } from './libraryLogin'
import type { LocalSession } from './local'

const generate=vi.hoisted(()=>vi.fn())
vi.mock('../../../infrastructure/companionProvider',()=>({createCompanionProvider:()=>({id:'deepseek',generate})}))
const required={state:'login',reason:'library_required'}
const pending={state:'login',reason:'managed_pending'}
const request=vi.fn(), observe=vi.fn(), guard=vi.fn()
const session={origin,request,guard} as unknown as LocalSession

beforeEach(()=>{
  vi.resetAllMocks()
  const data=createSeedLibrary()
  data.companion.provider.providerId='deepseek'
  Object.assign(data.settings.trust,{externalAiProcessing:true,outboundReviewMode:'balanced'})
  data.companion.browser={enabled:true,backend:'managed',sites:[origin],interactionSites:[origin],
    cachedLoginSites:[origin],identitySites:[origin],semanticRouting:true}
  useLibraryStore.setState({data})
  request.mockResolvedValue(pending)
  observe.mockResolvedValueOnce(required).mockResolvedValue({state:'existing'})
})

it.each(['recheck','submit'])('limits model recovery to one readback (%s)',async text=>{
  generate.mockResolvedValue({type:'text',text})
  const result=await libraryPreview(session,89,{},observe,guard)
  expect(generate).toHaveBeenCalledOnce()
  const payload=generate.mock.calls[0][0]
  expect(payload.tools).toEqual([])
  expect(JSON.stringify(payload)).not.toMatch(/https|tsinghua|managed_pending|seatLogin|图书馆|统一认证/)
  expect(result).toEqual(text==='recheck'?{state:'existing'}:pending)
  expect(observe).toHaveBeenCalledTimes(text==='recheck'?2:1)
  expect(request).toHaveBeenCalledOnce()
})
it('never resubmits during manual handoff or on loss of authority',async()=>{
  expect(await libraryPreview(session,89,{resumeBrowserTask:true},observe,guard)).toEqual(required)
  observe.mockResolvedValueOnce(required)
  guard.mockImplementation(()=>{throw Error('revoked')})
  await expect(libraryPreview(session,89,{},observe,guard)).rejects.toThrow('revoked')
  expect(request).not.toHaveBeenCalled()
  expect(generate).not.toHaveBeenCalled()
})
