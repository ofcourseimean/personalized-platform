import {expect,it} from 'vitest'
import {createSeedLibrary} from '../../../domain/seed'
import {createAgentApplicationServices} from './applicationServices'

function setup() {
  const data=createSeedLibrary()
  const services=createAgentApplicationServices(data,{workIds:new Set(),chapterIds:new Set(),records:false,todos:true,calendar:true,courses:true,dailyQuestions:false,diary:true,mood:true,memories:true,answerBook:false,experiences:false,assets:false,music:false,internet:false})
  return {data,services}
}
it('uses the requested date, completion period and holiday and hides task notes',()=>{
  const {data,services}=setup()
  const todo={title:'a',priority:'low' as const,note:'private',createdAt:'2026-01-01T00:00:00',completed:false}
  data.planner.todos=[
    {...todo,id:'1',dueDate:'2026-12-11'},
    {...todo,id:'2',dueDate:'2026-12-12',taskPrivateNote:true},
    {...todo,id:'3',repeat:'weekdays'},
    {...todo,id:'4',repeat:'quota',quotaTarget:1,quotaPeriod:'week',quotaCompletions:[{id:'a',completedAt:'2026-12-10T08:00:00'}]},
  ]
  expect(services.listTodos('2026-12-12','pending')).toMatchObject([{id:'2',note:''}])
  expect(services.listTodos('2026-12-12','completed')).toMatchObject([{id:'4',completed:true,quotaCompletions:1}])
  data.planner.holidayDates=['2026-12-11']
  expect(services.listTodos('2026-12-11')).toMatchObject([{id:'1'}])
})
it('checks calendar dates and ranges, including teaching weeks',()=>{
  const {data,services}=setup()
  data.planner.term={startDate:'2026-12-07',totalWeeks:2}
  data.planner.courses=[{id:'a',day:1,period:1,title:'A',weeks:'双周',teacher:'',location:'',note:''}]
  expect(services.listCourses(undefined,'2026-12-07')).toHaveLength(0)
  expect(services.listCourses(undefined,'2026-12-14')).toHaveLength(1)
  expect(services.listCourses(undefined,'2026-12-21')).toHaveLength(0)
  expect(()=>services.listTodos('2026-02-29')).toThrow()
  expect(()=>services.listCalendarEvents('2026-12-12','2026-12-11')).toThrow()
})
it('ranks authorized recall by exact then partial match and excludes revoked works',()=>{
  const {data,services}=setup()
  const memory={content:'图书馆预约',source:'manual' as const,authorized:true,confidence:1,createdAt:'',updatedAt:'',sourceLabel:''}
  data.companion.memories=[{...memory,id:'a',authorized:false},{...memory,id:'b',sourceWorkId:'revoked'},{...memory,id:'c',content:'预约清华图书馆'},{...memory,id:'d'}]
  expect(services.searchMemories('图书馆预约')).toMatchObject([{id:'d'},{id:'c'}])
})

it('uses live method permissions without exposing run history in model-facing tools',async()=>{
  const {learned}=await import('../../../domain/operations/fixtures')
  const {automaticMethodHint}=await import('../../operation-memory/automaticHint')
  const {data,services}=setup()
  const item=learned({pattern:'web.read_page',source:'automatic'})
  data.companion.operations=[item]
  const hint=automaticMethodHint('查资料',[{id:item.id}],services)
  expect(hint).toBeDefined()
  expect(services.getOperation?.(item.id)).not.toHaveProperty('runs')
  item.enabled=false
  expect(()=>hint!.assertCurrent()).toThrow()
})
