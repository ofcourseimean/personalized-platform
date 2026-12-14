import { expect,it } from 'vitest'
import { BrowserQueryFlow } from './queryFlow'
import { BrowserReadBudget } from './budget'
import type { AgentToolCall,AgentToolResult } from '../companion/agent/types'
const origin='https://example.com',task={objective:'page' as const,origins:[origin],candidates:[origin]}
const call:AgentToolCall={id:'act',name:'browser.act',arguments:{origin,tabId:1}}
const failure=(browserCode:string):AgentToolResult=>({success:false,error:{code:'ExecutionFailed',message:'受控诊断',browserCode}})
it('bounds pre-dispatch refresh separately from a single uncertain-action observation',()=>{
  const flow=new BrowserQueryFlow(task,'查看通知')
  expect(flow.advance(call,failure('BROWSER_STALE'))?.nextCall?.name).toBe('browser.observe')
  expect(flow.advance(call,failure('BROWSER_ACTION_BLOCKED'))?.nextCall?.name).toBe('browser.observe')
  expect(flow.advance(call,failure('BROWSER_STALE'))?.reply).toBeTruthy()
  const unknown=new BrowserQueryFlow(task,'查看通知')
  expect(unknown.advance(call,failure('BROWSER_ACTION_UNKNOWN'))?.nextCall?.name).toBe('browser.observe')
  expect(unknown.observationOnly).toBe(true)
  expect(unknown.advance(call,failure('BROWSER_ACTION_UNKNOWN'))?.reply).toBeTruthy()
})
it('follows only a newly returned owned tab ID, then observes before acting',()=>{
  const flow=new BrowserQueryFlow(task,'查看课程公告'),budget=new BrowserReadBudget(true)
  budget.check({id:'tabs',name:'browser.tabs',arguments:{origin}})
  budget.accept({id:'tabs',name:'browser.tabs',arguments:{origin}},{success:true,data:{data:[{tabId:1}]}})
  const result={success:true,data:{verified:true,origin,data:{tabId:1,nextTabId:2,actionStatus:'dispatched'}}}
  budget.accept(call,result)
  expect(flow.advance(call,result)?.nextCall).toMatchObject({name:'browser.observe',arguments:{origin,tabId:2}})
  expect(budget.check({id:'observe',name:'browser.observe',arguments:{origin,tabId:2}})).toBeUndefined()
  expect(budget.check({id:'wrong',name:'browser.observe',arguments:{origin,tabId:3}})).toContain('不能猜测')
})

it('only waits and reobserves while a page is loading, then resets the recovery allowance', () => {
  const flow = new BrowserQueryFlow(task, '查看通知')
  const observe = { id: 'page', name: 'browser.observe', arguments: { origin, tabId: 1 } }
  const loading = { success: true, data: { verified: true, data: { loading: true } } }
  expect(flow.advance(observe, loading)?.nextCall?.name).toBe('browser.observe')
  expect(flow.advance(observe, failure('BROWSER_PAGE_PENDING'))?.nextCall?.name).toBe('browser.observe')
  const step=flow.advance(observe, loading)
  expect(step?.reply).toContain('仍在加载')
  expect(step?.reconsider).toMatchObject({name:'browser.observe',arguments:{origin,tabId:1}})
  expect(flow.advance(observe, loading)?.reconsider).toBeUndefined()
  flow.advance(observe, { success: true, data: { verified: true, data: { observationId: 'ready' } } })
  expect(flow.advance(observe, loading)?.nextCall?.name).toBe('browser.observe')
})

it('checks the authorized tab list when preparation times out without a tab receipt', () => {
  const flow = new BrowserQueryFlow({ ...task, explicitPage: true }, '查看通知')
  const prepare = flow.initialCall!
  expect(prepare.name).toBe('browser.ensure_page')
  const lookup = flow.advance(prepare, failure('BROWSER_PAGE_PENDING'))?.nextCall
  expect(lookup).toMatchObject({ name: 'browser.tabs', arguments: { origin } })
  expect(flow.advance(lookup!, { success: true, data: { verified: true, data: [] } })?.nextCall).toBeUndefined()
})

it('offers a different strategy after a suppressed repeat without starting another request', () => {
  const flow = new BrowserQueryFlow(task, '查看通知')
  expect(flow.advance(call, failure('BROWSER_NO_PROGRESS'))).toEqual({
    instruction: expect.stringContaining('换用其他控件'),
  })
  expect(flow.requiresVerification).toBe(true)
  expect(flow.observationOnly).toBe(false)
})

it('keeps locally verified reads available while denying further actions after a lost receipt', () => {
  const budget = new BrowserReadBudget(true)
  const tabs = { id: 'tabs', name: 'browser.tabs', arguments: { origin } }
  expect(budget.check(tabs)).toBeUndefined()
  budget.accept(tabs, { success: true, data: { data: [{ tabId: 1 }] } })
  budget.accept(call, failure('BROWSER_ACTION_UNKNOWN'))
  for (const name of ['browser.act', 'browser.collect', 'browser.ensure_page']) {
    expect(budget.check({ id: name, name, arguments: { origin, tabId: 1 } })).toContain('只允许')
  }
  expect(budget.check({ id: 'locate', name: 'browser.locate', arguments: { origin, tabId: 2 } })).toContain('不能猜测')
  expect(budget.check({ id: 'verify', name: 'browser.verify', arguments: { origin, tabId: 1 } })).toBeUndefined()
})

it('stops repeated entry redirects without replaying the action or guessing another tab',()=>{
  const flow=new BrowserQueryFlow(task,'查资料')
  const entry={id:'entry',name:'browser.ensure_page',arguments:{origin}}
  expect(flow.advance(entry,failure('BROWSER_PAGE_PENDING'))?.nextCall?.name).toBe('browser.tabs')
  expect(flow.advance(entry,failure('BROWSER_PAGE_PENDING'))).toMatchObject({interruption:'page_pending'})
})

it('never offers a model retry after a permission denial or uncertain dispatch',()=>{
  const observe={...call,name:'browser.observe'}
  const flow=new BrowserQueryFlow(task,'查看状态')
  expect(flow.advance(observe,{success:false,error:{code:'PermissionDenied',message:'拒绝',browserCode:'BROWSER_PAGE_PENDING'}}))
    .toMatchObject({interruption:'permission'})
  flow.advance(call,failure('BROWSER_ACTION_UNKNOWN'))
  for(let i=0;i<4;i++)expect(flow.advance(observe,failure('BROWSER_PAGE_PENDING'))?.reconsider).toBeUndefined()
})
it('resolves a single explicit tab without prefix matches and abstains for duplicate targets',()=>{
  const flow=new BrowserQueryFlow(task,'查看 '+origin+'/catalog')
  const find=(urls:string[])=>flow.advance(flow.initialCall!,{success:true,data:{verified:true,data:urls.map((url,i)=>({url,tabId:i+1}))}})
  expect(find([origin+'/cat',origin+'/catalog',origin+'/'])?.nextCall?.arguments).toEqual({origin,tabId:2})
  expect(find([origin+'/catalog',origin+'/catalog'])?.interruption).toBe('target')
  expect(find([origin+'/cat',origin+'/other'])?.interruption).toBe('target')
})
