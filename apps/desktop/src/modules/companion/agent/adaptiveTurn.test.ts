import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {createSeedLibrary} from '../../../domain/seed'
import {useLibraryStore} from '../../../state/useLibraryStore'
import {clearBrowserSessions} from '../../browser-connection/taskSession'
import {sendCompanionTurn} from '../companionConversation'
import {localBrowserFailure} from '../../browser-connection/nativeError'
import {browserNativeError} from '../../browser-connection/nativeError'
import {createCompanionToolRegistry} from './tools'
import {AgentPermissionEngine} from './permission'
import {runAgent} from './runtime'
import {createAgentApplicationServices} from './applicationServices'
import {buildAgentAccess,buildAgentContext} from './context'
import type {AgentModelRequest} from './types'
const {invoke,generate}=vi.hoisted(()=>({invoke:vi.fn(),generate:vi.fn()}))
vi.mock('@tauri-apps/api/core',()=>({invoke}))
vi.mock('../../../infrastructure/libraryRepository',()=>({libraryRepository:{save:vi.fn(async()=>{})}}))
vi.mock('../../../infrastructure/companionProvider',()=>({createCompanionProvider:()=>({id:'deepseek',generate:(req:{context:{page:string}})=>
  req.context.page==='intent-routing'?Promise.resolve({type:'text',text:JSON.stringify({route:{mode:'browser',objective:'mail',list:{ordinal:1,limit:1,unread:true}}})}):generate(req),testConnection:async()=>''})}))
const provider={id:'test',generate,testConnection:async()=>''}
const call=(name:string,args={})=>({type:'tool_call',call:{id:crypto.randomUUID(),name,arguments:args}})
const request=(need:string)=>call('agent.request',{need})
const answer={type:'text',text:JSON.stringify({version:1,blocks:[{type:'paragraph',text:'已核对相关记录。'}]})}
const mail='https://mails.tsinghua.edu.cn'
beforeEach(()=>{
  vi.resetAllMocks()
  vi.stubGlobal('__TAURI_INTERNALS__',{})
  const data=createSeedLibrary()
  Object.assign(data.settings.trust,{externalAiProcessing:true,outboundReviewMode:'balanced'})
  data.companion.provider.providerId='deepseek'
  Object.assign(data.companion.permissions,{internet:true,records:true,fullAccess:false,workIds:[data.works[0].id]})
  data.companion.browser={enabled:true,sites:[mail],interactionSites:[mail],backend:'managed'}
  useLibraryStore.setState({data})
})
afterEach(()=>{clearBrowserSessions();vi.unstubAllGlobals()})

function reads(tools=['character.search']) {
  const {data}=useLibraryStore.getState()
  const access=buildAgentAccess(data,[])
  const registry=createCompanionToolRegistry()
  const permissions=new AgentPermissionEngine({policy:{autoAllow:['read']},resourcePermissions:data.companion.permissions,access})
  const run=()=>runAgent({context:buildAgentContext(data,access),services:createAgentApplicationServices(data,access),
    permissions,registry,provider,history:[],message:'查一下和外婆有关的人物和地点',intent:{mode:'read',tools}})
  return {registry,run,data}
}
it('recovers a failed read with a model-selected same-scope lookup and requires actual results',async()=>{
  const {registry,run}=reads()
  registry.lookup('character.search')!.execute=()=>{throw Error('暂不可用')}
  generate.mockResolvedValueOnce(call('character.search',{query:'外婆'})).mockResolvedValueOnce(request('read:place.search'))
    .mockResolvedValueOnce(answer).mockResolvedValueOnce(call('place.search',{query:'故乡'})).mockResolvedValueOnce(answer)
  const result=await run()
  expect(result.audit.map(e=>[e.toolName,e.resultStatus])).toEqual([['character.search','error'],['place.search','success']])
  expect(generate.mock.calls[2][0].tools.map((t:{name:string})=>t.name)).toEqual(['place.search','agent.request'])
})
it('cannot expand the scope, gain write access, or replay a failed call',async()=>{
  for (const next of [request('read:todo.list'),request('read:record.update'),call('character.search',{query:'外婆'})]) {
    const {registry,run}=reads()
    const failed=vi.fn(()=>{throw Error('暂不可用')})
    registry.lookup('character.search')!.execute=failed
    generate.mockResolvedValueOnce(call('character.search',{query:'外婆'})).mockResolvedValueOnce(next)
    expect((await run()).audit).toHaveLength(1)
    expect(failed).toHaveBeenCalledOnce()
  }
})
it('checks current permissions again on additional reads',async()=>{
  const {run,data}=reads()
  generate.mockResolvedValueOnce(call('character.search',{query:'外婆'}))
    .mockImplementationOnce(async()=>{data.companion.permissions.records=false;return request('read:place.search')})
    .mockResolvedValueOnce(call('place.search',{query:'故乡'}))
  expect((await run()).audit.at(-1)?.permissionDecision).toBe('denied')
})
it('can request specific missing information after an empty result',async()=>{
  const {run}=reads()
  generate.mockResolvedValueOnce(call('character.search',{query:'未知名字'})).mockResolvedValueOnce(request('filter'))
  expect(await run()).toMatchObject({execution:{phase:'clarifying'},text:expect.stringContaining('筛选条件')})
})
it('keeps both failed reads pending while the model corrects distinct queries',async()=>{
  const names=['character.search','place.search']
  const {registry,run}=reads(names)
  for(const name of names) {
    vi.spyOn(registry.lookup(name)!,'execute').mockImplementationOnce(()=>{throw Error('暂不可用')})
    generate.mockResolvedValueOnce(call(name,{query:'外婆'}))
  }
  for(const name of names)generate.mockResolvedValueOnce(call(name,{query:'故乡'}))
  generate.mockResolvedValueOnce(answer)
  const result=await run()
  expect(result.audit.map(e=>[e.toolName,e.resultStatus])).toEqual([
    ['character.search','error'],['place.search','error'],['character.search','success'],['place.search','success'],
  ])
})
function installMail(pending=0) {
  let moved=false,revision=0
  const actions:string[]=[]
  invoke.mockImplementation(async(command,{request:r})=>{
    if(command==='managed_browser_configure')return {enabled:true,epoch:4,mode:'background'}
    if(command==='managed_browser_workflow')return {rows:moved?[{title:'内部模拟主题',sender:'测试发件人',unread:true}]:[]}
    if(r.kind==='act'){actions.push(r.interaction.elementId);moved=true}
    const page=()=>({url:mail,tabId:3,observationId:'view'+(++revision),loading:revision<=pending,text:'未读 59 收件箱\n私人信息',
      controls:[{id:'inbox',name:'邮件中心',operation:'invoke',region:'sidebar',cell:1},{id:'item',name:'私人信息',operation:'invoke'}]})
    return {verified:true,privateBrowser:true,origin:mail,data:['ensure','tabs'].includes(r.kind)?[{tabId:3}]:
      r.kind==='act'?{actionStatus:'dispatched'}:page()}
  })
  return actions
}
it('uses fresh layout to find the list, then verifies the actual row locally',async()=>{
  const actions=installMail()
  generate.mockResolvedValueOnce(request('layout')).mockResolvedValueOnce(request('rescan'))
    .mockResolvedValueOnce(call('browser.act',{origin:mail,tabId:3,observationId:'view2',elementId:'inbox',operation:'invoke'}))
  const result=await sendCompanionTurn('查一下我邮箱里第一封未读邮件是什么')
  expect(result).toContain('测试发件人 · 内部模拟主题')
  expect(actions).toEqual(['inbox'])
  expect(JSON.stringify(generate.mock.calls)).not.toMatch(/内部模拟主题|测试发件人|私人信息/)
  expect(JSON.stringify(generate.mock.calls[1][0])).toContain('sidebar')
  const req=generate.mock.calls[0][0] as AgentModelRequest
  expect(req.tools.map(t=>t.name)).not.toContain('browser.verify')
  expect(JSON.stringify(useLibraryStore.getState().data.companion.messages)).not.toContain('内部模拟主题')
})
it('refuses a fabricated proof of mail or a click on a message',async()=>{
  for(const next of [call('browser.verify',{answer:'59 收件箱'}),call('browser.act',{origin:mail,tabId:3,observationId:'view1',elementId:'item',operation:'invoke'})]){
    const actions=installMail()
    generate.mockResolvedValueOnce(next)
    expect(await sendCompanionTurn('查一下我邮箱里第一封未读邮件是什么')).toContain('没有核实')
    expect(actions).toHaveLength(0)
  }
})
it('preserves diagnostic codes but never prints arbitrary exception messages',()=>{
  for(const code of ['BROWSER_PAGE_PENDING','BROWSER_PAGE_OPEN'])expect(localBrowserFailure(browserNativeError(code+':'))).toContain(code)
  expect(localBrowserFailure(Error('登录 private password'))).not.toContain('password')
})

it('asks once for a bounded fresh observation, then requires a real row',async()=>{
  const actions=installMail(3)
  generate.mockResolvedValueOnce(request('rescan'))
    .mockResolvedValueOnce(call('browser.act',{origin:mail,tabId:3,observationId:'view4',elementId:'inbox',operation:'invoke'}))
  const result=await sendCompanionTurn('查一下我邮箱里第一封未读邮件是什么')
  expect(result).toContain('测试发件人 · 内部模拟主题')
  expect(actions).toEqual(['inbox'])
  expect(generate.mock.calls[0][0].tools.map((t:{name:string})=>t.name)).toEqual(['agent.request'])
  expect(JSON.stringify(generate.mock.calls[0][0])).not.toContain('私人信息')
})
it('cannot act, switch targets or loop from the recovery decision',async()=>{
  for(const next of [request('rescan'),request('handoff'),call('browser.act',{origin:mail,tabId:3}),request('read:place.search')]) {
    const actions=installMail(12)
    generate.mockClear().mockResolvedValueOnce(next)
    expect(await sendCompanionTurn('查一下我邮箱里第一封未读邮件是什么')).toContain('仍在加载')
    expect(actions).toHaveLength(0)
    expect(generate).toHaveBeenCalledOnce()
  }
})

it.each(['第一封未读邮件是？','清华邮箱第一封未读邮件是？'])('uses the count control without delegating a message click: %s',async question=>{
  let moved=false, observations=0
  const steps:string[]=[]
  invoke.mockImplementation(async(cmd,{request:r})=>{
    if(cmd==='managed_browser_configure')return {enabled:true,epoch:4,mode:'background'}
    if(cmd==='managed_browser_workflow')return {rows:moved?[{title:'内部模拟主题',sender:'测试发件人',unread:true}]:[]}
    if(r.kind==='act'){steps.push(r.interaction.elementId);moved=true}
    const page=()=>({url:mail,tabId:3,observationId:'view'+(++observations),loading:false,
      ...(observations===1?{loginState:'continued'}:{}),text:'92 封未读邮件',
      controls:observations===1?[]:[{id:'inbox',name:'92 收件箱',operation:'invoke'},
        {id:'filter',name:'92 封未读邮件',operation:'invoke'},{id:'message',name:'私人邮件',operation:'invoke'}]})
    return {verified:true,privateBrowser:true,origin:mail,data:['ensure','tabs'].includes(r.kind)?[{tabId:3}]:
      r.kind==='act'?{actionStatus:'dispatched'}:page()}
  })
  const result=await sendCompanionTurn(question)
  expect(result).toContain('测试发件人 · 内部模拟主题')
  expect(steps).toEqual(['filter'])
  expect(generate).not.toHaveBeenCalled()
})
