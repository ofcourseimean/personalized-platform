import {expect,it,vi} from 'vitest'
import { currentUnreadCount,queryUnreadTotal } from './unread'
import type { LocalSession } from './local'
import { statisticalEvidence } from '../modelView'
import { hasReceiptPeriod } from './mailDate'

it.each([
  ['邮件\n42\n封未读邮件',42], ['0 封未读邮件',0], ['未读邮件（３）',3],
  ['未读邮件\n5',5], ['没有未读邮件',0], ['Unread (5)',5],
  ['收件箱 123',undefined], ['99+ 封未读邮件',undefined],['未读邮件(99+)',undefined],
  ['2 封未读邮件\n4 封未读邮件',undefined],['昨日有 4 封未读邮件',undefined],
  ['收件箱\n15 封邮件\n未读消息 7',undefined],
] as const)('extracts only unambiguous unread counts %#',(text,value)=>{
  expect(currentUnreadCount(text)).toBe(value)
})
it('retains the entire count when a generic label precedes the number',()=>{
  expect(statisticalEvidence('邮件\n42\n封未读邮件')).toBe('42\n封未读邮件')
})
it('distinguishes time of receipt from a request for a live snapshot',()=>{
  for(const prompt of ['今天未读','昨儿还有几封','上周五收到的','yesterday'])expect(hasReceiptPeriod(prompt)).toBe(true)
  expect(hasReceiptPeriod('假期期间有邮件吗',{period:'假期期间'})).toBe(true)
  expect(hasReceiptPeriod('目前有几封未读',{period:'昨天'})).toBe(false)
  expect(hasReceiptPeriod('目前有几封未读',{period:'目前'})).toBe(false)
  for(const prompt of ['现在','查一下邮箱里有几封未读邮件','目前的未读数'])expect(hasReceiptPeriod(prompt)).toBe(false)
})

it('waits for counters after login, then confirms with a new observation without repeating login',async()=>{
  const origin='https://mail.example.org'
  let revision=0
  const read=vi.fn(async ({kind}:{kind:string})=>({verified:true,origin,data:kind==='ensure'?[{tabId:3}]:{
    url:origin,observationId:'view'+(++revision),loginState:revision===1?'continued':undefined,
    text:revision<5?'加载中':'12 封未读邮件',loading:false,
  }}))
  const session={origin,task:{objective:'mail',origins:[origin]},read,guard:vi.fn()} as unknown as LocalSession
  vi.useFakeTimers()
  try {
    const result=queryUnreadTotal(session,'几封未读邮件')
    await vi.runAllTimersAsync()
    expect(await result).toEqual({verified:true,reply:'目前有 12 封未读邮件。'})
    expect(read.mock.calls.map(([request])=>request.kind)).toEqual(['ensure',...Array(6).fill('observe')])
  }finally{vi.useRealTimers()}
})
