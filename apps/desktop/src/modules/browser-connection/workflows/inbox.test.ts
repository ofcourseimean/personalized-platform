import {afterEach,expect,it,vi} from 'vitest'
import { BrowserRecovery } from '../taskRecovery'
import type { LocalSession } from './local'
import { queryInbox } from './inbox'
import { parseInboxQuery, receivedDay, type InboxQuery } from './mailDate'

const now=Date.parse('2026-12-16T00:30:00+08:00')
const origin='https://mail.example.org'
const query:InboxQuery={start:'2026-12-15',end:'2026-12-15',answer:'exists',unread:false}
const row={sender:'教务',title:'通知',stamp:'昨天 11:08',mail:true,unread:false,knownRead:true}
function setup(pages:{rows:unknown[];text?:string;title?:string;control?:string}[],allowed=true){
  vi.useFakeTimers({toFake:['Date']})
  vi.setSystemTime(now)
  let i=0,n=0
  const read=vi.fn(async({kind,interaction}:{kind:string;interaction?:{observationId:string}})=>{
    const page=pages[i]
    if(kind==='act'){
      expect(interaction?.observationId).toBe('obs'+n)
      i++
    }
    return {verified:true,origin,data:kind==='ensure'?[{tabId:1}]:kind==='act'?{actionStatus:'dispatched'}:{
      text:page.text??'',title:page.title??'收件箱',url:origin,observationId:'obs'+(++n),
      controls:page.control?[{operation:'invoke',id:'c1',name:page.control}]:[]}}
  })
  const session={origin,read,request:async()=>({rows:pages[i].rows}),task:{objective:'mail',origins:[origin],interactionAllowed:allowed},
    guard:vi.fn(),recovery:new BrowserRecovery()} as unknown as LocalSession
  return {run:(q:InboxQuery=query)=>queryInbox(session,'模拟查询',q),read}
}
afterEach(()=>vi.useRealTimers())

it('handles Beijing calendar dates and rejects ambiguous timestamps',()=>{
  expect(receivedDay('2026-12-14T16:01:00Z',now)).toBe(query.start)
  expect(receivedDay('12月15日 周二 08:30',now)).toBe(query.start)
  expect(receivedDay('12-31',Date.parse('2026-01-01T01:00+08:00'))).toBe('2025-12-31')
  for(const invalid of ['10:33','2026-02-30','通知 12-15','12-15 至 12-16'])expect(receivedDay(invalid,now)).toBeUndefined()
})
it('validates condition types and literal user filters, refusing arbitrary executable parameters',()=>{
  const goal='教务发过来的信'
  expect(parseInboxQuery({...query,sender:'教务'},goal)?.sender).toBe('教务')
  for(const extra of [{sender:'财务'},{origin},{start:'2026-02-30'},{end:'2026-12-14'},{unread:'false'},{answer:'send'}])
    expect(parseInboxQuery({...query,...extra},goal)).toBeUndefined()
})
it('navigates only folder and next page controls and verifies with fresh IDs',async()=>{
  const {run,read}=setup([{rows:[],title:'邮箱',control:'收件箱（59）'},
    {rows:[{...row,stamp:'今天 00:20'}],control:'下一页'},{rows:[row]}])
  expect(await run()).toContain('有，')
  expect(read.mock.calls.filter(([r])=>r.kind==='act')).toHaveLength(2)
})
it('distinguishes confirmed absence from unread counters, unrelated folders, and incomplete coverage',async()=>{
  expect(await setup([{rows:[row],text:'收件箱共 1 封邮件'}]).run({...query,unread:true})).toContain('没有未读')
  expect(await setup([{rows:[],text:'未读邮件（55）'}]).run()).toContain('不能确定')
  expect(await setup([{rows:[{...row,stamp:'08:00'}],text:'收件箱共 1 封邮件'}]).run()).toContain('不能确定')
  expect(await setup([{rows:[row],title:'已发送',control:'收件箱'}],false).run()).toContain('没能核实')
  expect(await setup([{rows:[row]}]).run({...query,answer:'count'})).toContain('至少 1')
})

it('ignores unrelated clock updates but rechecks the active folder',async()=>{
  let tick=0
  expect(await setup([{rows:[row],get text(){return '页面时钟 '+(++tick)}}]).run()).toContain('有，')
  let read=0
  expect(await setup([{rows:[row],get title(){return ++read===1?'收件箱':'已发送'}}]).run()).toContain('没能核实')
})
