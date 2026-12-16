import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { bilibiliCreatorSites } from '../../../domain/browser'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { sendCompanionTurn } from '../../companion/companionConversation'
import { forgetBrowserTurn } from '../taskSession'
import { cancelBrowserHandoff, receiveBrowserHandoff, resumeAfterLogin } from './handoff'
import type { AgentModelRequest } from '../../companion/agent/types'

const calls = vi.hoisted(() => ({ review: vi.fn(), native: vi.fn(), route:vi.fn(), generate: vi.fn() }))
vi.mock('../forms/panel', () => ({ requestReview: calls.review }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: calls.native }))
vi.mock('../../../infrastructure/companionProvider', () => ({
  createCompanionProvider: () => ({ id: 'deepseek', generate: (r:AgentModelRequest) => r.context.page==='intent-routing'?calls.route(r):calls.generate(r), testConnection: async () => '' }),
}))
vi.mock('../../../infrastructure/libraryRepository', () => ({ libraryRepository: { save: vi.fn(async () => {}) } }))

beforeEach(() => {
  vi.resetAllMocks()
  calls.route.mockResolvedValue({type:'text',text:JSON.stringify({route:{mode:'browser'}})})
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  forgetBrowserTurn('main:private')
  const data = createSeedLibrary()
  data.companion.provider.providerId = 'deepseek'
  data.companion.permissions.internet = true
  data.settings.trust.externalAiProcessing = true
  data.companion.browser = { enabled: true, backend: 'managed', sites: ['https://www.bilibili.com', ...bilibiliCreatorSites], semanticRouting: true }
  useLibraryStore.setState({ data })
})
afterEach(() => { cancelBrowserHandoff();vi.unstubAllGlobals() })

it('sends the exact screenshot request to the native browser and renders the verified post locally', async () => {
  calls.native.mockImplementation(async (command, args) => {
    if (command === 'managed_browser_configure') return { epoch: 7 }
    expect(command).toBe('managed_browser_creator_activity')
    expect(args).toEqual({ name: '天才美少女卡莎', expectedEpoch: 7 })
    return { verified: true, data: { status: 'found', name: args.name, profileUrl: 'https://space.bilibili.com/42/dynamic', text: '测试动态正文', published: '2小时前' } }
  })
  expect(await sendCompanionTurn('天才美少女卡莎最新一条动态是啥')).toContain('测试动态正文')
  expect(calls.native.mock.calls.map(([name]) => name)).toEqual(['managed_browser_configure', 'managed_browser_creator_activity'])
  expect(calls.route).toHaveBeenCalledOnce()
  expect(calls.route.mock.calls[0][0].tools).toEqual([])
  expect(calls.generate).not.toHaveBeenCalled()
  expect(JSON.stringify(useLibraryStore.getState().data.companion.messages)).not.toContain('测试动态正文')
})

it('stops with the targeted authorization text rather than substituting public search', async () => {
  useLibraryStore.getState().setCompanionBrowser({ sites: ['https://www.bilibili.com', bilibiliCreatorSites[0]] })
  expect(await sendCompanionTurn('天才美少女卡莎最新一条动态是啥')).toContain('添加或补齐 B 站')
  expect(calls.native).not.toHaveBeenCalled()
  expect(calls.route).toHaveBeenCalledOnce()
  expect(calls.route.mock.calls[0][0].tools).toEqual([])
  expect(calls.generate).not.toHaveBeenCalled()
})

it.each(['https://space.bilibili.com/42','https://space.bilibili.com/42/dynamic?spm_id_from=333.337'])('verifies a requested creator directly from an official space link: %s', async link => {
  useLibraryStore.getState().setCompanionBrowser({ sites: [bilibiliCreatorSites[1]] })
  calls.native.mockImplementation(async (command, args) => {
    if (command === 'managed_browser_configure') return { epoch: 7 }
    expect(command).toBe('managed_browser_creator_activity')
    expect(args).toEqual({ uid: '42', expectedEpoch: 7 })
    return { verified: true, data: { status: 'found', name: '页面昵称', profileUrl: 'https://space.bilibili.com/42/dynamic', text: '从这个空间读到的动态', published: '昨天 15:00' } }
  })
  expect(await sendCompanionTurn(`查一下这个空间最新一条动态 ${link}`)).toContain('页面昵称')
  expect(calls.route).toHaveBeenCalledOnce()
  expect(calls.route.mock.calls[0][0].tools).toEqual([])
  expect(calls.generate).not.toHaveBeenCalled()
})

it.each([false, true])('reads local evidence after searching and navigating to a new tab (page changed: %s)', async (pageChanged) => {
  const origin = 'https://lesson.example.com'
  useLibraryStore.getState().setCompanionBrowser({
    sites: [origin], interactionSites: [origin], semanticRouting: false,
    profiles: [{ origin, label: '测试学堂', role: 'portal' }],
  })
  let stage = 'search'
  let observed = 0
  calls.native.mockImplementation(async (command, args) => {
    if (command === 'managed_browser_configure') return { epoch: 7 }
    const request = args.request
    let data: unknown
    if (request.kind === 'tabs') data = [{ tabId: 3 }]
    else if (request.kind === 'act') {
      expect(request.interaction.operation).toBe(stage === 'search' ? 'search' : 'navigate')
      stage = stage === 'search' ? 'navigate' : 'extract'
      data = { actionStatus: 'dispatched', ...(stage === 'extract' ? { nextTabId: 9 } : {}) }
    } else {
      observed++
      data = {
        origin, tabId: request.tabId, observationId: `obs-${observed}`,
        url: origin + (pageChanged && observed >= 4 ? '/updated-works' : '/works'), title: '课程页',
        text: stage === 'extract' ? '矩阵作业\n截止 12月1日 15:00\n旁人隐私正文' : '目录',
        controls: stage === 'extract' ? [] : [{ id: 'current', operation: stage, name: stage === 'navigate' ? '查看矩阵作业' : '搜索' }],
      }
    }
    return { verified: true, privateBrowser: true, origin, data }
  })
  calls.generate.mockImplementation(async (request: AgentModelRequest) => {
    expect(JSON.stringify(request)).not.toContain('旁人隐私正文')
    const page = JSON.parse(request.messages.findLast(item => item.role === 'tool')!.content).data.data
    const args = { origin, tabId: page.tabId, observationId: page.observationId }
    return stage === 'extract'
      ? { type: 'tool_call', call: { id: `extract-${page.observationId}`, name: 'browser.extract', arguments: { ...args, phrase: '矩阵作业' } } }
      : { type: 'tool_call', call: { id: stage, name: 'browser.act', arguments: { ...args, elementId: 'current', operation: stage, ...(stage === 'search' ? { query: '矩阵作业' } : {}) } } }
  })
  const reply = await sendCompanionTurn('去测试学堂查一下矩阵作业什么时候截止')
  expect(reply).toContain('截止 12月1日 15:00')
  expect(reply).not.toContain('旁人隐私正文')
  expect(calls.generate).toHaveBeenCalledTimes(pageChanged ? 4 : 3)
  const requests = calls.native.mock.calls.filter(([name]) => name === 'managed_browser_request').map(([, { request }]) => request)
  expect(requests.map(request => request.kind)).toEqual([
    'tabs', 'page', 'act', 'observe', 'act', 'observe', 'observe', ...(pageChanged ? ['observe', 'observe'] : []),
  ])
  expect(requests.slice(-2).map(request => request.tabId)).toEqual([9, 9])
})

it('recovers a missing excerpt, locates the matching private control and reads its detail without sending labels', async () => {
  const origin = 'https://lesson.example.com'
  useLibraryStore.getState().setCompanionBrowser({
    sites: [origin], interactionSites: [origin], semanticRouting: false,
    profiles: [{ origin, label: '测试学堂', role: 'portal' }],
  })
  let detail = false, sequence = 0
  calls.native.mockImplementation(async (command, args) => {
    if (command === 'managed_browser_configure') return { epoch: 7 }
    const { kind, interaction } = args.request
    if (kind === 'act') {
      expect(interaction.elementId).toBe('correct')
      expect(interaction.observationId).toBe('obs-' + sequence)
      detail = true
    }
    const data = kind === 'tabs' ? [{ tabId: 3 }] : kind === 'act' ? { actionStatus: 'dispatched' } : {
      origin, tabId: 3, observationId: 'obs-' + ++sequence, url: origin + (detail ? '/details' : '/list'),
      text: detail ? '矩阵作业\n截止 12月1日 15:00' : '课程目录',
      controls: detail ? [] : [
        { id: 'wrong', operation: 'navigate', name: 'PRIVATE-A 矩阵作业' },
        { id: 'correct', operation: 'navigate', name: 'PRIVATE-B 高等数学 矩阵作业' },
      ],
    }
    return { verified: true, privateBrowser: true, origin, data }
  })
  let turn = 0
  calls.generate.mockImplementation(async (request: AgentModelRequest) => {
    expect(JSON.stringify(request)).not.toMatch(/PRIVATE-|12月1日/)
    const args = { origin, tabId: 3, observationId: 'obs-' + sequence }
    const tool = (name: string, values: object) => ({ type: 'tool_call', call: { id: 'step-' + turn, name, arguments: { ...args, ...values } } })
    if (++turn === 2) {
      expect(request.tools.some(t => t.name === 'browser.locate')).toBe(true)
      return tool('browser.locate', { terms: ['高等数学', '矩阵作业'] })
    }
    if (turn === 3) {
      const { candidates } = JSON.parse(request.messages.findLast(item => item.role === 'tool')!.content).data
      return tool('browser.act', { elementId: candidates[0].elementId, operation: 'navigate' })
    }
    return tool('browser.extract', { phrase: '矩阵作业' })
  })
  expect(await sendCompanionTurn('去测试学堂查一下高等数学的矩阵作业什么时候截止')).toContain('截止 12月1日')
  expect(turn).toBe(4)
})

it.each(['verified','cancelled','revoked','uncertain','stale','invented','recover'])('requires a local review before one form submission (%s)', async mode => {
  const origin = 'https://lesson.example.com'
  const data = useLibraryStore.getState().data
  useLibraryStore.setState({data:{...data,companion:{...data.companion,permissions:{...data.companion.permissions,writeActions:true}}}})
  useLibraryStore.getState().setCompanionBrowser({
    sites:[origin],interactionSites:[origin],semanticRouting:false,profiles:[{origin,label:'测试学堂',role:'portal'}],
  })
  calls.review.mockImplementation(async () => {
    if (mode==='revoked') useLibraryStore.getState().setCompanionBrowser({interactionSites:[]})
    return mode==='cancelled' ? undefined : {values:{'field-1':'本机输入值'}}
  })
  let previewRequests=0
  calls.native.mockImplementation(async (command,args) => {
    if (command==='managed_browser_configure') return {epoch:7}
    const req=args.request
    if (command==='managed_browser_form') {
      if (req.kind==='preview') {
        if (++previewRequests===1 && mode==='recover') throw new Error('BROWSER_FORM_UNAVAILABLE:')
        return {origin,previewId:'preview',destination:origin+'/submit'}
      }
      if (mode==='uncertain') throw new Error('offline')
      return {status:'verified', evidence:'私密回执'}
    }
    const data=req.kind==='tabs'?[{tabId:3}]:{origin,tabId:3,observationId:'observed',url:origin+'/form',title:'报名',text:'报名表',controls:[]}
    return {verified:true,privateBrowser:true,origin,data}
  })
  calls.generate.mockImplementation(async () => mode==='invented'?{type:'text',text:'报名成功'}:{
    type:'tool_call',call:{id:'review',name:'browser.review_form',arguments:{origin,tabId:3,observationId:mode==='stale'?'old':'observed'}}})
  const turn = sendCompanionTurn('去测试学堂提交报名表单，类别：访客，可以吗？')
  if (mode==='revoked') {
    await expect(turn).rejects.toThrow('设置已改变')
    expect(calls.review).toHaveBeenCalledOnce()
    expect(calls.native.mock.calls.some(([,args])=>args?.request?.kind==='commit')).toBe(false)
    return
  }
  const reply = await turn
  expect(reply).toContain(['verified','recover'].includes(mode)?'业务回执编号':mode==='uncertain'?'避免重复提交':'没有提交')
  expect(calls.generate.mock.calls[0][0].tools.some((tool:{name:string})=>tool.name==='browser.review_form')).toBe(true)
  const commits=calls.native.mock.calls.filter(([name,args])=>name==='managed_browser_form' && args.request.kind==='commit')
  expect(commits).toHaveLength(['verified','uncertain','recover'].includes(mode)?1:0)
  if (mode==='recover') {
    expect(previewRequests).toBe(2)
    expect(calls.review).toHaveBeenCalledOnce()
  }
  if (commits.length) expect(commits[0][1]).toEqual({expectedEpoch:7,request:{kind:'commit',origin,tabId:3,previewId:'preview',confirmed:true,values:{'field-1':'本机输入值'}}})
  expect(JSON.stringify([calls.generate.mock.calls,useLibraryStore.getState().data,reply])).not.toMatch(/本机输入值|私密回执/u)
})

it.each(['verified', 'uncertain', 'login'] as const)('advances explicitly named sites after verification and preserves a partial result on interruption (%s)', async mode => {
  const first = 'https://first.example.com', second = 'https://second.example.com', third = 'https://third.example.com'
  useLibraryStore.getState().setCompanionBrowser({ sites: [first, second, third], interactionSites: [first, second, third], semanticRouting: false })
  const destinations: string[] = []
  const actor = crypto.randomUUID()
  let acted = false, loggedIn = false
  calls.native.mockImplementation(async (command, args) => {
    if (command === 'managed_browser_configure') return { epoch: 7 }
    const { origin, kind, tabId } = args.request
    if (kind === 'ensure') destinations.push(origin)
    if (kind === 'act') { acted = true; throw new Error('BROWSER_ACTION_UNKNOWN') }
    const firstSite = origin === first
    const data = kind === 'ensure' ? [{ tabId: firstSite ? 1 : 2, url: origin+'/results' }] : {
      origin, tabId, observationId: `obs-${origin}`, url: origin+'/results', loading: false, truncated: false,
      text: firstSite ? '通知 2 第一站私人正文' : mode === 'uncertain' ? '待核对' : '通知 3 第二站私人正文',
      controls: !firstSite && mode === 'uncertain' ? [{ id: actor, operation: 'invoke', name: '展开通知' }] : [],
      ...(!firstSite && mode === 'login' && !loggedIn ? { loginState: 'managed_login' } : {}),
    }
    return { privateBrowser: true, verified: true, origin, data }
  })
  calls.generate.mockImplementation(async (request: AgentModelRequest) => {
    expect(JSON.stringify(request)).not.toMatch(/第一站私人正文|第二站私人正文/u)
    const last = JSON.parse(request.messages.findLast(item => item.role === 'tool')?.content ?? '{}')
    const view = last.data?.data
    if (acted) return { type: 'text', text: '未核验模型结果' }
    const { origin, tabId, observationId } = view
    if (origin === second) expect(JSON.stringify(request)).not.toContain('通知 2')
    if (origin === second && mode === 'uncertain') return { type: 'tool_call', call: { id: 'act', name: 'browser.act', arguments: { origin, tabId, observationId, operation: 'invoke', elementId: actor } } }
    const count = origin === first ? 2 : 3
    return { type: 'tool_call', call: { id: 'verify-'+count, name: 'browser.verify', arguments: { origin, tabId, observationId, quotes: ['通知 '+count], answer: `当前页面有${count}条通知。` } } }
  })
  const result = await sendCompanionTurn(`请对比 ${first}/results 和 ${second}/results 的通知数量`)
  expect(destinations, result).toEqual([first, second])
  expect(result).toContain('2条通知')
  if (mode === 'verified') expect(result).toContain('3条通知')
  else if (mode === 'login') {
    expect(result).toContain('需要登录')
    let continuation: Promise<string> | undefined
    const unsubscribe = receiveBrowserHandoff('main', goal => { continuation = sendCompanionTurn(goal, { resumeBrowserTask:true });return true })
    try {
      loggedIn = true
      expect(resumeAfterLogin(second, 7)).toBe(true)
      expect(await continuation).toContain('3条通知')
      expect(destinations).toEqual([first, second, second])
    } finally { unsubscribe() }
  }
  else {
    expect(result).toContain('second.example.com仍待核对')
    expect(result).not.toContain('未核验模型结果')
    expect(calls.native.mock.calls.filter(([,args]) => args.request?.kind==='act')).toHaveLength(1)
  }
})

it.each(['发给我的平板', '添加到待办'] as const)('prepares the trusted two-step browser delivery after a direct chat request (%s)', async destination => {
  const origin = 'https://lesson.example.com'
  const state = useLibraryStore.getState().data
  useLibraryStore.setState({data:{...state,companion:{...state.companion,permissions:{...state.companion.permissions,writeActions:true}}}})
  useLibraryStore.getState().setCompanionBrowser({ sites:[origin],interactionSites:[origin],semanticRouting:false })
  const requestPermission = vi.fn(async () => true)
  const reply = await sendCompanionTurn(`请查 ${origin}/notices 的通知，然后把查询结果${destination}，可以吗？`,{requestPermission})
  expect(reply).toContain('请在任务卡核对结果并确认交接')
  expect(calls.native).not.toHaveBeenCalled()
  expect(calls.route).toHaveBeenCalledOnce()
  expect(calls.route.mock.calls[0][0].tools).toEqual([])
  expect(calls.generate).not.toHaveBeenCalled()
  expect(JSON.stringify(useLibraryStore.getState().data.companion.agentAudit)).not.toContain(`${origin}/notices`)
  expect(requestPermission).toHaveBeenCalledWith(expect.objectContaining({call:expect.objectContaining({name:'task.create', arguments:expect.objectContaining({steps:[
    expect.objectContaining({action:'browser.query',text:`请查 ${origin}/notices 的通知`}),
    expect.objectContaining({action:'result.deliver',deliveryKind:destination.includes('平板')?'device':'todo',source:'{{steps.0.browserResult}}'}),
  ]})})}))
})

it.each(['stable','drift','reordered','duplicate','section'])('navigates an unfamiliar site and verifies a private row on the live tab (%s)',async mode=>{
  const origin='https://lab.example.com'
  useLibraryStore.getState().setCompanionBrowser({
    sites:[origin],interactionSites:[origin],semanticRouting:false,profiles:[{origin,label:'运行台',role:'portal'}],
  })
  let detail=false,reads=0
  calls.native.mockImplementation(async(command,{request}={})=>{
    if(command==='managed_browser_configure')return {epoch:7}
    if(request.kind==='act'){
      expect(request.interaction.elementId).toBe('nav2')
      detail=true
    }
    const changed=reads>1
    const row='东翼\t'+(mode==='drift'&&changed?'六格':'七格')
    const other='西翼\t一格'
    const text=(changed&&mode==='section'?'新工作区':'原工作区')+'\n机组\n试验舱\t余量\n'+(mode==='reordered'&&changed?other+'\n'+row:row+'\n'+other)+
      (changed&&mode==='duplicate'?'\n东翼\t三格':'')
    const data=request.kind==='tabs'?[{tabId:3}]:request.kind==='act'?{actionStatus:'dispatched'}:{
      tabId:3,origin,url:origin+'/',observationId:'r'+(++reads),text:detail?text:'目录',
      controls:detail?[]:['机组','试验舱'].map((s,i)=>({id:'nav'+(i+1),operation:'navigate',name:'PRIVATE-'+s})),
    }
    return {verified:true,privateBrowser:true,origin,data}
  })
  calls.generate.mockImplementation(async(request:AgentModelRequest)=>{
    expect(JSON.stringify(request)).not.toMatch(/PRIVATE|西翼|一格|七格|六格|三格/)
    const page=JSON.parse(request.messages.findLast(m=>m.role==='tool')!.content).data.data
    const args={origin,tabId:3,observationId:page.observationId}
    if(!detail){
      const link=page.controls.find((c:{requestSpans:unknown[]})=>c.requestSpans.length)
      return {type:'tool_call',call:{id:'nav',name:'browser.act',arguments:{...args,operation:'navigate',elementId:link.id}}}
    }
    if(reads>2)return {type:'text',text:'无法确认'}
    return {type:'tool_call',call:{id:'field',name:'browser.extract',arguments:{...args,fieldId:page.fields[0].fieldId,phrase:'余量'}}}
  })
  const answer=await sendCompanionTurn('去运行台查试验舱东翼的余量')
  expect(reads).toBeGreaterThanOrEqual(3)
  if(mode==='stable')expect(answer).toBe('东翼 · 余量：七格')
  else expect(answer).not.toMatch(/七格|六格|一格|三格/)
})
