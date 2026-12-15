import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { sendCompanionTurn } from '../companionConversation'
import { setPrivateConversation } from '../conversationPrivacy'
import { clearConversationContexts } from './turnContext'
import type { AgentModelRequest } from './types'

const {generate,invoke}=vi.hoisted(()=>({generate:vi.fn(),invoke:vi.fn()}))
vi.mock('../../../infrastructure/companionProvider',()=>({createCompanionProvider:()=>({id:'deepseek',generate,testConnection:async()=>''})}))
vi.mock('../../../infrastructure/libraryRepository',()=>({libraryRepository:{save:vi.fn(async()=>{})}}))
vi.mock('@tauri-apps/api/core',()=>({invoke}))

const goal='每天检查网络学堂未交作业，忽略补交和迟交'
const time='每天早上八点'
const route=(value:unknown)=>({type:'text',text:JSON.stringify({route:value})})
const ask=route({mode:'clarify',missing:'time'})
const resume=route({mode:'continue',task:'schedule'})
const create={type:'tool_call',call:{name:'task.create',id:'task',arguments:{
  title:'每天检查作业',goal,schedule:{repeat:'daily',at:'2099-01-01T08:00:00+08:00'},
  steps:[{title:'检查作业',action:'browser.query',text:'检查网络学堂未交作业，忽略补交和迟交'}],
}}}
const request=(index:number)=>generate.mock.calls[index][0] as AgentModelRequest
const permission=vi.fn()
const options={requestPermission:permission,requestPrivacyReview:async()=>true}

beforeEach(()=>{
  vi.resetAllMocks()
  localStorage.clear()
  vi.stubGlobal('__TAURI_INTERNALS__',{})
  const data=createSeedLibrary()
  data.companion.provider.providerId='deepseek'
  Object.assign(data.companion.permissions,{internet:true,writeActions:true,todos:true})
  Object.assign(data.settings.trust,{externalAiProcessing:true,shareRecentConversation:true,retainConversationHistory:true})
  data.companion.browser={enabled:true,backend:'managed',semanticRouting:true,sites:['https://learn.tsinghua.edu.cn']}
  useLibraryStore.setState({data,temporaryCompanionWorkIds:[]})
  permission.mockResolvedValue(true)
})
afterEach(()=>{clearConversationContexts();vi.unstubAllGlobals();vi.useRealTimers();localStorage.clear()})

it.each([true,false])('retains the goal locally through a chat until the model binds the time (private %s)',async local=>{
  setPrivateConversation(local)
  generate.mockResolvedValueOnce(ask).mockResolvedValueOnce(route({mode:'chat'}))
    .mockResolvedValueOnce({type:'text',text:'欢迎回来！'}).mockResolvedValueOnce(resume).mockResolvedValueOnce(create)
  expect(await sendCompanionTurn(goal,options)).toContain('什么时候')
  expect(permission).not.toHaveBeenCalled()
  expect(useLibraryStore.getState().data.companion.tasks).toHaveLength(0)
  await sendCompanionTurn('中途闲聊',options)
  expect(await sendCompanionTurn(time,options)).toContain('已安排')
  for(const i of [1,2,3])expect(JSON.stringify(request(i))).not.toContain('忽略补交和迟交')
  expect(request(3).messages[0].content).toContain('"schedule":true')
  expect(request(3).tools).toEqual([])
  const planning=request(4)
  expect(planning.tools.map(tool=>tool.name)).toEqual(['task.create'])
  const content=planning.messages.filter(m=>m.role==='user').map(m=>m.content).join('')
  expect(content).toContain(goal)
  expect(content).toContain(time)
  expect(content).not.toContain('中途闲聊')
  expect(permission).toHaveBeenCalledOnce()
  const {messages,tasks}=useLibraryStore.getState().data.companion
  expect(tasks).toMatchObject([{schedule:{repeat:'daily'}}])
  expect(messages.filter(item=>item.role==='user').map(item=>item.content)).toEqual([goal,'中途闲聊',time])
  expect(messages[0].localOnly).toBe(true)
  expect(invoke).not.toHaveBeenCalled()
  generate.mockResolvedValueOnce(resume)
  expect(await sendCompanionTurn(time,options)).toContain('待续任务')
  expect(permission).toHaveBeenCalledOnce()
})

it('also resumes an explicit question by the schedule planner',async()=>{
  const question={type:'text',text:'几点检查？'}
  generate.mockResolvedValueOnce(route({mode:'schedule'})).mockResolvedValueOnce(question).mockResolvedValueOnce(question)
  expect(await sendCompanionTurn(goal,options)).toContain('几点检查')
  generate.mockResolvedValueOnce(resume).mockResolvedValueOnce(create)
  expect(await sendCompanionTurn(time,options)).toContain('已安排')
  expect(JSON.stringify(request(4))).toContain('忽略补交和迟交')
})

it.each(['cancel','expired','other channel','switched lane','history removed','sharing off','permission changed','cleared'])(
  'does not plan from a missing or invalid draft (%s)',async reason=>{
    generate.mockResolvedValueOnce(ask)
    await sendCompanionTurn(goal,options)
    if(reason==='cancel'){
      generate.mockResolvedValueOnce(route({mode:'cancel'}))
      await sendCompanionTurn('不用了',options)
    }
    if(reason==='expired'){vi.useFakeTimers();vi.setSystemTime(Date.now()+301000)}
    if(reason==='switched lane')setPrivateConversation(false)
    if(reason==='history removed')useLibraryStore.getState().clearCompanionMessages()
    if(reason==='sharing off')useLibraryStore.getState().data.settings.trust.shareRecentConversation=false
    if(reason==='permission changed')useLibraryStore.getState().data.companion.permissions.writeActions=false
    if(reason==='cleared')clearConversationContexts()
    generate.mockResolvedValueOnce(resume)
    expect(await sendCompanionTurn(time,{...options,conversationChannel:reason==='other channel'?'desktop':'main'})).toContain('待续任务')
    expect(permission).not.toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalled()
  })

it('never combines an independent scheduled request with a pending one',async()=>{
  generate.mockResolvedValueOnce(ask).mockResolvedValueOnce(route({mode:'schedule'}))
    .mockResolvedValue({type:'text',text:'几点提醒？'})
  await sendCompanionTurn(goal,options)
  await sendCompanionTurn('每天给我念一段话',options)
  expect(JSON.stringify(request(2))).not.toContain('忽略补交和迟交')
})

it.each(['shareRecentConversation','retainConversationHistory'] as const)(
  'asks for the whole request without retaining a pending goal when %s is disabled',async setting=>{
    useLibraryStore.getState().data.settings.trust[setting]=false
    generate.mockResolvedValueOnce(ask).mockResolvedValueOnce(resume)
    expect(await sendCompanionTurn(goal,options)).toContain('同一条消息')
    expect(await sendCompanionTurn(time,options)).toContain('待续任务')
    expect(JSON.stringify(request(1))).not.toContain('忽略补交和迟交')
    expect(permission).not.toHaveBeenCalled()
  })

it('drops late planning output after the conversation is cleared',async()=>{
  generate.mockResolvedValueOnce(ask).mockResolvedValueOnce(resume)
    .mockImplementationOnce(async()=>{clearConversationContexts();return create})
  await sendCompanionTurn(goal,options)
  await expect(sendCompanionTurn(time,options)).rejects.toThrow(/上下文/)
  expect(permission).not.toHaveBeenCalled()
  expect(useLibraryStore.getState().data.companion.tasks).toHaveLength(0)
})
