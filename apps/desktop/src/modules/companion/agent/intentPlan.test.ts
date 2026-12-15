import { beforeEach, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { sendCompanionTurn } from '../companionConversation'
import { createCompanionToolRegistry } from './tools'
import { validateIntent } from './intentPlan'
import type { AgentModelRequest } from './types'
import { resolveDirectAction } from './directActions'

const generate=vi.hoisted(()=>vi.fn())
vi.mock('../../../infrastructure/companionProvider',()=>({createCompanionProvider:()=>({id:'deepseek',generate,testConnection:async()=>''})}))
vi.mock('../../../infrastructure/libraryRepository',()=>({libraryRepository:{save:vi.fn(async()=>{})}}))
const definitions=createCompanionToolRegistry().definitions()
const json=(payload:unknown)=>({type:'text',text:JSON.stringify(payload)})
const route=(mode:string,tools?:string[])=>json({route:{mode,tools}})
const call=(name:string,args={})=>({type:'tool_call',call:{id:crypto.randomUUID(),name,arguments:args}})
const answer=(text:string)=>json({version:1,blocks:[{type:'paragraph',text}]})
const request=(i:number)=>generate.mock.calls[i][0] as AgentModelRequest

beforeEach(()=>{
  generate.mockReset()
  localStorage.clear()
  const data=createSeedLibrary()
  data.companion.provider.providerId='deepseek'
  Object.assign(data.companion.permissions,{todos:true,courses:true,calendar:true,writeActions:true})
  Object.assign(data.settings.trust,{externalAiProcessing:true,outboundReviewMode:'balanced',retainConversationHistory:true,shareRecentConversation:true})
  data.companion.browser={enabled:false,sites:[]}
  useLibraryStore.setState({data,temporaryCompanionWorkIds:[]})
})

it('reads both parts of a compound question, correcting an early answer and suppressing unsupported tools',async()=>{
  const text='打开课表，然后帮我核对一下还有什么待办，合起来说就好'
  expect(resolveDirectAction(text,definitions)).toBeUndefined()
  generate.mockResolvedValueOnce(route('read',['course.list','todo.list']))
    .mockResolvedValueOnce(call('web.search',{query:'课表'}))
    .mockResolvedValueOnce(call('course.list'))
    .mockResolvedValueOnce(answer('还没核对待办'))
    .mockResolvedValueOnce(call('todo.list'))
    .mockResolvedValueOnce(answer('已核对课程与待办。'))
  const result=await sendCompanionTurn(text)
  expect(request(0).context.page).toBe('intent-routing')
  expect(request(0).tools).toEqual([])
  expect(request(1).tools.map(tool=>tool.name).sort()).toEqual(['course.list','todo.list'])
  expect(request(5).messages.filter(m=>m.role==='tool').map(m=>m.toolName)).toEqual(['course.list','todo.list'])
  expect(result).not.toMatch(/本次执行结果|还没核对待办/)
})

it('isolates an informational discussion from writes even if the provider tries one',async()=>{
  const initial=useLibraryStore.getState().data.planner.todos
  generate.mockResolvedValueOnce(route('chat')).mockResolvedValueOnce(call('todo.create',{title:'不应添加'})).mockResolvedValueOnce({type:'text',text:'可以先整理标题。'})
  expect(await sendCompanionTurn('怎么整理待办比较合适')).toBe('可以先整理标题。')
  expect(request(1).tools).toEqual([])
  expect(useLibraryStore.getState().data.planner.todos).toEqual(initial)
})
it('limits a follow-up to a recent read hint, without sending previous results to routing',async()=>{
  generate.mockResolvedValueOnce(route('read',['todo.list'])).mockResolvedValueOnce(call('todo.list')).mockResolvedValueOnce(answer('上一轮的私有内容'))
    .mockResolvedValueOnce(route('read',['todo.list'])).mockResolvedValueOnce(call('todo.list')).mockResolvedValueOnce(answer('请核对日期。'))
  await sendCompanionTurn('手头还挂着哪些事情')
  await sendCompanionTurn('那明天呢')
  expect(request(3).messages[0].content).toContain('上一轮已完成的读取类型（只供追问参考） todo.list')
  expect(JSON.stringify(request(3))).not.toContain('上一轮的私有内容')
})
it('rejects invented targets, extra fields, unregistered capabilities and read-to-write escalation',()=>{
  for(const value of [{mode:'live',subject:'另一个主播'},{mode:'folder',subject:'系统目录'},{mode:'read',tools:['todo.create']},
    {mode:'act',tools:['shell.execute.arbitrary']},{mode:'read',tools:['todo.list'],arguments:{token:'x'}}]){
    expect(validateIntent(value,'查已知对象',definitions)).toBeUndefined()
  }
})
it('a missing city asks once with no public search',async()=>{
  generate.mockResolvedValueOnce(json({route:{mode:'clarify',missing:'city'}}))
  expect(await sendCompanionTurn('明天还会下雨吗')).toContain('城市')
  expect(generate).toHaveBeenCalledOnce()
})
it('does not report an action when the model insists it executed without a tool receipt',async()=>{
  generate.mockResolvedValueOnce(route('act',['todo.create'])).mockResolvedValue({type:'text',text:'已创建散步待办。'})
  expect(await sendCompanionTurn('给我留一条散步的待办')).not.toContain('已创建')
  expect(generate).toHaveBeenCalledTimes(3)
})
it('does not swallow the actual goal after a site or web address',()=>{
  for (const text of ['打开网络学堂看看课表','打开 example.com 找课程','打开设置看看怎么操作','打开学校主页']) {
    expect(resolveDirectAction(text,definitions)).toBeUndefined()
  }
})
it('stops before a dependent write when the required read is denied',async()=>{
  Object.assign(useLibraryStore.getState().data.companion.permissions,{todos:false,fullAccess:false})
  generate.mockResolvedValueOnce(route('act',['todo.list','todo.create'])).mockResolvedValueOnce(call('todo.list'))
    .mockResolvedValueOnce(call('todo.create',{title:'不该发出'}))
  expect(await sendCompanionTurn('核对待办后帮我补上缺的事项')).not.toContain('已创建')
  expect(generate).toHaveBeenCalledTimes(2)
})
it('does not let a model skip the first read or repeat an accepted write',async()=>{
  const todos=useLibraryStore.getState().data.planner.todos.length
  const create=()=>call('todo.create',{title:'去散步'})
  generate.mockResolvedValueOnce(route('act',['todo.list','todo.create']))
    .mockResolvedValueOnce(create()).mockResolvedValueOnce(call('todo.list'))
    .mockResolvedValueOnce(create()).mockResolvedValueOnce(create())
  await sendCompanionTurn('核对待办后帮我补上散步')
  expect(useLibraryStore.getState().data.planner.todos.length).toBe(todos+1)
  expect(request(3).messages.filter(m=>m.role==='tool').map(m=>m.toolName)).toEqual(['todo.list'])
})
it('passes a local clarification hint to the next route without its previous user content',async()=>{
  generate.mockResolvedValueOnce(json({route:{mode:'clarify',missing:'city'}}))
    .mockResolvedValueOnce(route('read',['web.search'])).mockResolvedValue({type:'text',text:'天气尚未核对。'})
  await sendCompanionTurn('明天还会下雨吗')
  await sendCompanionTurn('北京')
  expect(request(1).messages[0].content).toContain('上轮只询问了「你想查哪个城市？」')
  expect(JSON.stringify(request(1))).not.toContain('明天还会下雨吗')
  expect(request(2).messages.some(m=>m.content.includes('明天还会下雨吗'))).toBe(true)
})
it('does not fall back to a broader tool list on a rejected read plan',async()=>{
  generate.mockResolvedValueOnce(route('read',['todo.create'])).mockResolvedValueOnce(call('todo.create',{title:'不该创建'}))
  expect(await sendCompanionTurn('看一下我的待办')).toContain('格式或能力无效')
  expect(generate).toHaveBeenCalledOnce()
})
