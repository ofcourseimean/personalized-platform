import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSeedLibrary, normalizeLibrary } from '../../../domain/seed'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { sendCompanionTurn } from '../companionConversation'
import { clearConversationContexts } from '../agent/turnContext'
import type { AgentApplicationServices } from '../agent/applicationServices'
import { describeAgentPermission } from '../agent/permissionCopy'
import { createCompanionToolRegistry } from '../agent/tools'
import { TaskRun } from './taskRun'
import { executeTask } from './executeTask'

const { generate, read, permission } = vi.hoisted(() => ({ generate: vi.fn(), read: vi.fn(), permission: vi.fn() }))
vi.mock('../../../infrastructure/companionProvider', () => ({
  createCompanionProvider: () => ({ id: 'deepseek', generate, testConnection: async () => '' }),
}))
vi.mock('../../../infrastructure/libraryRepository', () => ({libraryRepository:{save:vi.fn(async()=>{})}}))
vi.mock('@tauri-apps/api/event', async original => ({...await original<typeof import('@tauri-apps/api/event')>(), emitTo:vi.fn(async()=>{})}))
vi.mock('../../browser-connection/managed/assignments', () => ({ readManagedAssignments:read }))

const goal = '每天早上八点同步网络学堂每门课的未交作业到一隅，忽略补交，已交的移出列表'
const step = { title:'同步', action:'source.sync', source:'tsinghua.learn', destination:'assignments' }
const schedule = { repeat:'daily', at:'2099-01-01T08:00:00+08:00' }
const call = { name:'task.create', id:'sync', arguments:{title:'检查作业', goal, schedule, steps:[step]} }
const store = useLibraryStore.getState
const current = () => store().data.companion.tasks[0]
const items = () => store().data.planner.assignments ?? []
const row = {termId:'term',courseId:'c',assignmentId:'hw',title:'PRIVATE-TITLE',subject:'PRIVATE-SUBJECT',status:'pending',date:'2099-01-10'}
const snapshot = { courses:2, failed:0, accountKey:'a'.repeat(64), rows:[row,{...row,courseId:'d'},{...row,assignmentId:'late',title:'补交实验'}] }

async function arrange(once = false) {
  generate.mockResolvedValueOnce({type:'text',text:JSON.stringify({route:{mode:once?'plan':'schedule'}})})
    .mockResolvedValueOnce({type:'tool_call',call:once?{...call, arguments:{title:'同步作业',goal:'立即同步网络学堂作业',steps:[step]}}:call})
  return sendCompanionTurn(once?'立即同步网络学堂作业':goal,{requestPermission:permission,requestPrivacyReview:async()=>true})
}
async function run() {
  const active = new TaskRun(current().id,new AbortController().signal,current,store().updateAgentTask)
  await active.claim()
  await executeTask(active,{})
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('crypto',webcrypto)
  vi.stubGlobal('__TAURI_INTERNALS__',{})
  const data=createSeedLibrary()
  data.companion.provider.providerId='deepseek'
  Object.assign(data.companion.permissions,{internet:true,writeActions:true,todos:true})
  Object.assign(data.settings.trust,{externalAiProcessing:true})
  data.companion.browser={enabled:true,backend:'managed',sites:['https://learn.tsinghua.edu.cn']}
  useLibraryStore.setState({data,temporaryCompanionWorkIds:[]})
  permission.mockResolvedValue(true)
  read.mockResolvedValue(snapshot)
})
afterEach(()=>{ clearConversationContexts();vi.unstubAllGlobals();localStorage.clear() })

it('confirms a typed plan once, reconciles across restarts and never exports observations to the model',async()=>{
  expect(await arrange()).toContain('已安排')
  expect(permission).toHaveBeenCalledOnce()
  expect(describeAgentPermission(permission.mock.calls[0][0])).toMatchObject({title:'允许每天同步？',subject:'清华网络学堂 → 一隅作业'})
  expect(read).not.toHaveBeenCalled()
  await run()
  expect(current()).toMatchObject({status:'queued',schedule:{repeat:'daily',summary:expect.stringContaining('新增 2')}})
  expect(items()).toHaveLength(2)
  const first=items()[0]
  store().setAssignmentPeriod(first.id, first.rules[0].id+'@'+first.rules[0].startDate, {submittedAt:new Date().toISOString()})
  useLibraryStore.setState({data:normalizeLibrary(JSON.parse(JSON.stringify(store().data)))})
  read.mockResolvedValue({...snapshot,rows:[row,{...row,courseId:'d',status:'submitted'}]})
  await run()
  expect(items()).toHaveLength(2)
  expect(items().every(item=>Object.values(item.periods).some(p=>p.submittedAt))).toBe(true)
  expect(current().schedule?.summary).toContain('已交 1')
  expect(JSON.stringify(current())).not.toContain('PRIVATE-')
  expect(generate).toHaveBeenCalledTimes(2)
})
it('supports a single immediate sync and reports incomplete coverage without inferring completion',async()=>{
  await arrange(true)
  read.mockResolvedValue({...snapshot,failed:1,rows:[row]})
  await run()
  expect(current()).toMatchObject({status:'completed',steps:[{result:{complete:false,created:1,failed:1}}]})
})
it('rejects switching accounts and retains earlier records',async()=>{
  await arrange()
  await run()
  read.mockResolvedValue({...snapshot,accountKey:'b'.repeat(64)})
  await run()
  expect(current()).toMatchObject({status:'paused',error:expect.stringContaining('账号')})
  expect(items()).toHaveLength(2)
})
it('does not import after permissions change during collection',async()=>{
  await arrange()
  read.mockImplementationOnce(async()=>{
    Object.assign(store().data.companion.permissions,{fullAccess:false,todos:false})
    return snapshot
  })
  await run()
  expect(current().status).toBe('paused')
  expect(items()).toHaveLength(0)
})
it('retries one transient read and preserves the next cycle without claiming success',async()=>{
  await arrange()
  read.mockRejectedValue(Object.assign(new Error('busy'),{browserCode:'BROWSER_BUSY'}))
  await run()
  expect(current().steps[0].retryCount).toBe(1)
  await run()
  expect(current()).toMatchObject({status:'queued',schedule:{summary:expect.stringContaining('未取得列表')}})
  expect(items()).toHaveLength(0)
})
it('never schedules a declined sync or accepts an unregistered source',async()=>{
  permission.mockResolvedValue(false)
  await arrange()
  expect(current()).toBeUndefined()
  const createTask=vi.fn()
  const tools=createCompanionToolRegistry()
  for(const args of [{...step,source:'unknown'}, {...step,arguments:{title:'fake'}}]) {
    const result=await tools.execute({...call,arguments:{...call.arguments,steps:[args]}},{createTask} as unknown as AgentApplicationServices,{confirmed:true})
    expect(result.success).toBe(false)
  }
  expect((await tools.execute(call,{createTask} as unknown as AgentApplicationServices)).success).toBe(false)
  expect(createTask).not.toHaveBeenCalled()
})
