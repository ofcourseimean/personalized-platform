import { expect, it } from 'vitest'
import { planBooking, seatInterruption } from './booking'

it('keeps an unspecified zone open for the current day and resolved floor',()=>{
  const goal='帮我预约一个人文社科图书馆座位，二楼'
  expect(planBooking(goal,'',Date.parse('2026-03-05T01:00:00Z'))).toMatchObject({
    venue:89, floor:2, zone:undefined, day:'2026-03-05', preferences:[], seats:[],
  })
})

it('reports a fixed recovery message without echoing untrusted page fields',()=>{
  const display=(stage:string,reason:string)=>seatInterruption({state:'blocked',stage,reason})
  expect(display('entry','open')).toContain('座位系统入口没有打开')
  expect(display('floor','unsupported')).toContain('选择楼层')
  expect(display('zone','ambiguous')).toContain('多个符合条件的入口')
  expect(display('map','obscured')).toContain('遮挡')
  expect(display('PRIVATE','BAD_URL')).not.toMatch(/PRIVATE|BAD_URL|登录|权限/)
  expect(display('constructor','toString')).toContain('没有提交新预约')
})
