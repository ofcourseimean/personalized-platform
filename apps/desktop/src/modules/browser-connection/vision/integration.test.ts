import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {createSeedLibrary} from '../../../domain/seed'
import {useLibraryStore} from '../../../state/useLibraryStore'
import {clearBrowserSessions} from '../taskSession'
import {sendCompanionTurn} from '../../companion/companionConversation'
import {defaultConfig,saveVision} from './config'
import {hintCount} from './experience'
import type {AgentPermissionRequest} from '../../companion/agent/types'

const {invoke,generate}=vi.hoisted(()=>({invoke:vi.fn(),generate:vi.fn()}))
vi.mock('@tauri-apps/api/core',()=>({invoke}))
vi.mock('../../../infrastructure/libraryRepository',()=>({libraryRepository:{save:vi.fn(async()=>{})}}))
vi.mock('../../../infrastructure/companionProvider',()=>({createCompanionProvider:()=>({id:'deepseek',generate:(req:{context:{page:string}})=>
  req.context.page==='intent-routing'?Promise.resolve({type:'text',text:JSON.stringify({route:{mode:'browser'}})}):generate(req),testConnection:async()=>''})}))
const origin='https://atlas.example.org'
const goal='在 '+origin+' 查看蓝色区域的编号'
const call=(operation:string,other={})=>({type:'tool_call',call:{name:'browser.visual',id:crypto.randomUUID(),arguments:{operation,...other}}})
beforeEach(()=>{
  vi.resetAllMocks()
  vi.stubGlobal('__TAURI_INTERNALS__',{})
  const data=createSeedLibrary()
  Object.assign(data.settings.trust,{externalAiProcessing:true,outboundReviewMode:'balanced'})
  data.companion.provider.providerId='deepseek'
  Object.assign(data.companion.permissions,{internet:true,fullAccess:false})
  data.companion.browser={enabled:true,sites:[origin],interactionSites:[origin],backend:'managed'}
  useLibraryStore.setState({data})
  saveVision({...defaultConfig,mode:'model',reuseCompanionKey:true,learn:true})
  let revision=0,clicked=false
  invoke.mockImplementation(async(cmd,{request:r})=>{
    if(cmd==='managed_browser_configure')return {enabled:true,epoch:44,mode:'background'}
    if(cmd==='managed_browser_workflow'&&r.kind==='visual_capture')return {observationId:r.observationId,ticket:'PRIVATE-TICKET',mime:'image/png',
      imageBase64:'PRIVATE-IMAGE',masked:1,changed:clicked,candidates:[]}
    if(cmd==='managed_browser_vision')return {targets:[{label:'PRIVATE-LABEL',x:.44,y:.62}],evidence:clicked?'区域编号 Z128':'蓝色区域'}
    if(cmd==='managed_browser_workflow'&&r.kind==='visual_act'){
      if(r.action==='review')return {actionStatus:'reviewed',changed:false}
      clicked=true
      return {actionStatus:'dispatched',changed:true}
    }
    if(cmd!=='managed_browser_request')throw Error('unexpected')
    return {verified:true,privateBrowser:true,origin,data:['ensure','tabs'].includes(r.kind)?[{tabId:3}]:
      {url:origin,origin,tabId:3,observationId:'v'+(++revision),text:'区域',visual:{canvases:1},controls:[]}}
  })
  generate.mockResolvedValueOnce(call('model')).mockResolvedValueOnce(call('click',{frame:1,target:1}))
    .mockResolvedValueOnce(call('model')).mockResolvedValueOnce(call('review',{frame:2}))
})
afterEach(()=>{clearBrowserSessions();localStorage.clear();vi.unstubAllGlobals()})
it('uses fresh page references and isolated recognition, then requires a reviewed visual answer',async()=>{
  const requestPermission=vi.fn(async(_ask:AgentPermissionRequest)=>true)
  const text=await sendCompanionTurn(goal,{requestPermission})
  expect(text).toContain('Z128')
  expect(requestPermission.mock.calls.filter(([req])=>req.visualPreview)).toHaveLength(4)
  const commands=invoke.mock.calls.filter(([name])=>name==='managed_browser_vision')
  expect(commands.map(([,args])=>args.request.observationId)).toEqual(['v1','v2'])
  expect(commands[0][1].request).toMatchObject({reuseCompanionKey:true,endpoint:defaultConfig.endpoint,model:'deepseek-flash',goal})
  expect(JSON.stringify(generate.mock.calls)).not.toMatch(/PRIVATE-|Z128/)
  expect(JSON.stringify(useLibraryStore.getState().data.companion)).not.toMatch(/PRIVATE-|Z128/)
  expect(hintCount()).toBe(1)
})
it('revocation between the screenshot and review blocks the image and all actions',async()=>{
  const requestPermission=async(request:AgentPermissionRequest)=>{
    if(request.visualPreview)useLibraryStore.getState().data.companion.permissions.internet=false
    return true
  }
  await sendCompanionTurn(goal,{requestPermission}).catch(()=>undefined)
  expect(invoke.mock.calls.some(([,args])=>args.request?.kind==='visual_capture')).toBe(true)
  expect(invoke.mock.calls.some(([cmd,args])=>cmd==='managed_browser_vision'||args.request?.kind==='visual_act')).toBe(false)
})
