import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../domain/seed'
import { bilibiliCreatorSites,bilibiliSetupSites, normalizeBrowser } from '../../domain/browser'
import { useLibraryStore } from '../../state/useLibraryStore'
import { sendCompanionTurn } from '../companion/companionConversation'
import type { AgentModelRequest } from '../companion/agent/types'
import { forgetBrowserTurn } from './taskSession'
import { parseSiteDecision, routeBrowserTurn } from './semanticSiteRouting'
import { siteDirectory } from './siteDirectory'
import { PublicSiteFlow } from './publicSiteFlow'

const calls = vi.hoisted(() => ({ native: vi.fn(), generate: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: calls.native }))
vi.mock('../../infrastructure/companionProvider', () => ({
  createCompanionProvider: () => ({ id: 'deepseek', generate: calls.generate, testConnection: async () => '' }),
}))
vi.mock('../../infrastructure/libraryRepository', () => ({ libraryRepository: { save: vi.fn(async () => {}) } }))

const courses = 'https://learn.tsinghua.edu.cn'
const rain = 'https://pro.yuketang.cn'
const seats = 'https://seat.lib.tsinghua.edu.cn'
const hltv = 'https://www.hltv.org'
const video = 'https://www.bilibili.com/video/BV1234Abc567/'
const answer = (text: string) => ({ type: 'text', text: JSON.stringify({ version: 1, blocks: [{ type: 'paragraph', text }] }) })
const response = (value: unknown) => ({ type: 'text', text: JSON.stringify(value) })
const tool = (name: string, args: unknown) => ({ type: 'tool_call', call: { id: name, name, arguments: args } })

function setup(sites: string[] = []) {
  const data = createSeedLibrary()
  data.companion.provider.providerId = 'deepseek'
  data.companion.permissions.internet = true
  data.companion.browser = { enabled: true, backend: 'managed', semanticRouting: true, sites }
  data.settings.trust.externalAiProcessing = true
  data.settings.trust.outboundReviewMode = 'balanced'
  useLibraryStore.setState({ data })
  return data
}

function selectSite(origin: string) {
  const browser = useLibraryStore.getState().data.companion.browser!
  return response({ site: siteDirectory(browser).findIndex(card => card.origin === origin) + 1 })
}

function mockUnreadablePage() {
  calls.native.mockImplementation(async (name, args) => {
    if (name === 'managed_browser_configure') return { epoch: 4 }
    expect(name).toBe('managed_browser_request')
    return { verified: true, origin: args.request.origin, data: args.request.kind === 'tabs' ? [{ tabId: 5 }] : { loginState: 'managed_login' } }
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  forgetBrowserTurn('main:private')
  forgetBrowserTurn('main:ordinary')
})
afterEach(() => vi.unstubAllGlobals())

describe('website purpose choices through companion chat', () => {
  it('routes a paraphrase without a site name and keeps names, URLs, history and personal identifiers out of the routing request', async () => {
    const data = setup([courses, rain])
    data.companion.messages = [{ id: 'old', role: 'user', createdAt: new Date().toISOString(), content: 'OLD-CHAT', contextSummary: '' }]
    calls.generate.mockImplementationOnce(async (request: AgentModelRequest) => {
      expect(request.context.page).toBe('site-routing')
      expect(request.tools).toEqual([])
      const outgoing = JSON.stringify(request)
      expect(outgoing).toContain('查找老师上传的资料')
      expect(outgoing).not.toMatch(/learn\.tsinghua|pro\.yuketang|清华网络学堂|OLD-CHAT|route-user@example\.com/u)
      return selectSite(courses)
    })
    mockUnreadablePage()
    await sendCompanionTurn('老师上课说会补发一份 PDF，帮我看看发了没，我的地址是 route-user@example.com')
    const reads = calls.native.mock.calls.filter(([name]) => name === 'managed_browser_request')
    expect(reads.map(([, args]) => args.request.origin)).toEqual([courses, courses])
    expect(calls.generate).toHaveBeenCalledTimes(1)
    expect(useLibraryStore.getState().data.companion.messages).toHaveLength(1)
  })

  it('routes a named reply before validating it against the original local choices', async () => {
    const data = setup([courses, rain])
    const candidates = siteDirectory(data.companion.browser!)
    calls.generate.mockResolvedValueOnce(response({ choices: [courses, rain].map(origin => candidates.findIndex(card => card.origin === origin) + 1) }))
    expect(await sendCompanionTurn('那份记录在什么地方')).toContain('「雨课堂」')
    expect(calls.native).not.toHaveBeenCalled()
    mockUnreadablePage()
    calls.generate.mockResolvedValueOnce(response({route:{mode:'continue',task:'browser'}}))
    await sendCompanionTurn('用雨课堂')
    expect(calls.generate).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(calls.generate.mock.calls[1][0])).not.toContain('那份记录在什么地方')
    expect(calls.native.mock.calls[1][1].request.origin).toBe(rain)
  })

  it('proposes a preset but does not authorize it or search another site', async () => {
    setup([courses])
    calls.generate.mockResolvedValueOnce(selectSite(hltv))
    expect(await sendCompanionTurn('Vitality 最近赢过谁')).toContain('请到浏览器连接添加并授权')
    expect(calls.native).not.toHaveBeenCalled()
    expect(useLibraryStore.getState().data.companion.browser!.sites).toEqual([courses])
  })

  it('lets custom descriptions drive routing without new task patterns or host entries', async () => {
    const origin = 'https://workspace.example.com'
    const data = setup([origin])
    data.companion.browser!.profiles = [{ origin, label: '自定义后台', role: 'general', purpose: '家庭项目的能耗数据', abilities: ['按楼层查看每天的耗电量'] }]
    calls.generate.mockImplementationOnce(async (request: AgentModelRequest) => {
      expect(request.messages[0].content).toContain('每天的耗电量')
      expect(request.messages[0].content).not.toContain(origin)
      return selectSite(origin)
    })
    mockUnreadablePage()
    await sendCompanionTurn('昨天二楼用了多少度电')
    expect(calls.native.mock.calls[1][1].request.origin).toBe(origin)
  })

  it('stops before browser access when site permission changes during routing', async () => {
    setup([courses])
    calls.generate.mockImplementationOnce(async () => {
      const picked = selectSite(courses)
      useLibraryStore.getState().setCompanionBrowser({ sites: [] })
      return picked
    })
    await expect(sendCompanionTurn('老师的新 PDF 发了没')).rejects.toThrow('设置已变化')
    expect(calls.native).not.toHaveBeenCalled()
  })

  it('honors explicit review and never falls through after refusal', async () => {
    const data = setup([courses])
    data.companion.browser!.confirmQueryEgress = true
    const requestPrivacyReview = vi.fn(async () => false)
    await expect(sendCompanionTurn('老师的新 PDF 发了没', { requestPrivacyReview })).rejects.toThrow('已取消发送')
    expect(requestPrivacyReview).toHaveBeenCalledTimes(1)
    expect(calls.generate).not.toHaveBeenCalled()
    expect(calls.native).not.toHaveBeenCalled()
  })

  it.each([
    ['现在B站有谁开播',{mode:'browser'}],
    ['我的关注里面哪几位此刻亮着直播灯？',{mode:'browser',objective:'followed_live'}],
  ] as const)('routes the follow list privately %s', async (message, route) => {
    setup([...bilibiliSetupSites])
    calls.generate.mockResolvedValueOnce(response({route}))
    calls.native.mockImplementation(async (name, args) => {
      if (name === 'managed_browser_configure') return { epoch: 4 }
      expect(args.request.kind).toBe('followed_live')
      return { verified: true, data: { loggedIn: true, complete: true, rooms: [{ name: '测试主播', roomId: 18, liveStatus: 1 }] } }
    })
    expect(await sendCompanionTurn(message)).toContain('测试主播')
    expect(calls.generate).toHaveBeenCalledOnce()
    expect(calls.generate.mock.calls[0][0]).toMatchObject({tools:[]})
  })

  it('binds the quoted creator without re-parsing a stock question',async()=>{
    setup([...bilibiliCreatorSites])
    calls.generate.mockResolvedValueOnce(response({route:{mode:'browser',objective:'page',creator:'测试作者'}}))
    calls.native.mockImplementation(async(name,args)=>{
      if(name==='managed_browser_configure')return {epoch:4}
      expect(name).toBe('managed_browser_creator_activity')
      expect(args).toMatchObject({name:'测试作者'})
      return {verified:true,data:{status:'found',name:'测试作者',published:'昨天',text:'测试原文',profileUrl:'https://space.bilibili.com/123/dynamic'}}
    })
    expect(await sendCompanionTurn('B站测试作者刚冒泡说了点啥')).toContain('测试原文')
    expect(calls.generate).toHaveBeenCalledOnce()
  })
  it.each(['这位作者发了什么','测试作者在 https://example.com/ 说了什么'])('rejects invented names and conflicting targets %s',async message=>{
    setup([...bilibiliCreatorSites])
    calls.generate.mockResolvedValueOnce(response({route:{mode:'browser',objective:'page',creator:'测试作者'}}))
    await sendCompanionTurn(message)
    expect(calls.native).not.toHaveBeenCalled()
  })

  it('preserves the exact public live-room opener when semantic routing is enabled', async () => {
    const data = setup([...bilibiliSetupSites])
    data.companion.computer.enabled = true
    data.companion.computer.profile = 'trusted_workstation'
    const target = 'https://live.bilibili.com/18'
    calls.generate.mockResolvedValueOnce(response({route:{mode:'live_room',subject:'测试主播'}}))
    calls.native.mockImplementation(async (name, args) => {
      if (name === 'web_search') return [{ url: target, title: '测试主播的直播间', snippet: '' }]
      expect(name).toBe('computer_execute')
      expect(args.request.params.target).toBe(target)
      return { opened: true, target, status: 'submitted_to_default_handler' }
    })
    expect(await sendCompanionTurn('帮我找B站测试主播的直播间')).toContain('交给 Windows')
    expect(calls.generate).toHaveBeenCalledOnce()
    expect(calls.generate.mock.calls[0][0]).toMatchObject({context:{page:'intent-routing'},tools:[]})
  })

  it('uses in-scope anonymous HLTV results and filters other origins', async () => {
    setup([hltv])
    const page = hltv + '/team/9565/vitality'
    calls.generate.mockResolvedValueOnce(selectSite(hltv)).mockImplementationOnce(async (request: AgentModelRequest) => {
      expect(request.tools.map(item => item.name)).toEqual(['web.read_page'])
      expect(JSON.stringify(request.messages)).not.toContain('outside.example.com')
      return tool('web.read_page', { url: page })
    }).mockResolvedValueOnce(answer('Vitality 的队伍页面列出了这支战队的阵容。'))
    calls.native.mockImplementation(async (name, args) => {
      if (name === 'web_search') {
        expect(args.query).toMatch(/^site:www\.hltv\.org /u)
        return [{ title: 'Vitality', url: page, snippet: '' }, { title: '外站', url: 'https://outside.example.com/', snippet: '' }]
      }
      expect(name).toBe('public_web_read')
      expect(args.url).toBe(page)
      return { url: page, text: 'Vitality 阵容', title: 'Vitality', untrusted: true, links: [], fetchedAtEpochMs: Date.now() }
    })
    expect(await sendCompanionTurn('Vitality 现在的阵容是谁')).toContain('Vitality')
    expect(calls.native.mock.calls.map(([name]) => name)).toEqual(['web_search', 'public_web_read'])
  })

  it('opens a verified Bilibili video through the real computer permission gate', async () => {
    const data = setup(['https://www.bilibili.com'])
    data.companion.computer.enabled = true
    data.companion.computer.profile = 'trusted_workstation'
    calls.generate
      .mockResolvedValueOnce(response({ site: 1 }))
      .mockResolvedValueOnce(tool('web.read_page', { url: video }))
      .mockResolvedValueOnce(tool('system.open', { target: video }))
    calls.native.mockImplementation(async (name, args) => {
      if (name === 'web_search') return [{ url: video, title: '矩阵入门', snippet: '' }]
      if (name === 'public_web_read') return { url: video, title: '矩阵入门', text: '矩阵乘法教程', links: [], untrusted: true }
      expect(name).toBe('computer_execute')
      expect(args.request).toEqual({ action: 'app_open', params: { target: video } })
      return { opened: true, target: video, status: 'submitted_to_default_handler' }
    })
    expect(await sendCompanionTurn('帮我在B站播放一个讲矩阵的视频')).toContain('交给 Windows 默认浏览器')
    expect(calls.native.mock.calls.map(([name]) => name)).toEqual(['web_search', 'public_web_read', 'computer_execute'])
  })

  it('answers today’s actual seat totals and hands off explicit bookings without a write', async () => {
    const data = setup([seats])
    data.companion.computer.enabled = true
    data.companion.computer.profile = 'trusted_workstation'
    calls.generate.mockImplementation(async () => selectSite(seats))
    calls.native.mockImplementation(async (name, args) => {
      expect(name).toBe('public_web_read')
      expect(args.url).toBe(seats + '/home/web/f_second')
      return { url: args.url, text: '北馆(李文正馆)\n今日剩余361，总量878\n西馆(逸夫馆)\n今日剩余530，总量876', links: [], fetchedAtEpochMs: Date.now() }
    })
    const text = await sendCompanionTurn('北馆还有座位吗')
    expect(text).toContain('北馆 361 个')
    expect(text).not.toContain('西馆')
    calls.native.mockClear()
    calls.native.mockImplementationOnce(async (name, args) => {
      expect(name).toBe('computer_execute')
      expect(args.request).toEqual({ action: 'app_open', params: { target: seats + '/home/web/seat/area/35' } })
      return { opened: true, target: args.request.params.target, status: 'submitted_to_default_handler' }
    })
    const booking = await sendCompanionTurn('帮我预约明天北馆的一个座位')
    expect(booking).toContain('北馆座位预约页交给默认浏览器')
    expect(booking).toContain('提交')
    expect(calls.native).toHaveBeenCalledTimes(1)
  })
})

describe('finite routing and playback authority', () => {
  const localTime = {timeZone:'Asia/Shanghai',date:'2026-12-12',time:'12:00',weekday:'星期六',period:'中午'} as const
  it.each([{site:1,intent:'read'}, {site:null}, {}])('keeps the model schedule for an authorized URL without reading it now (%j)', async extra => {
    const data=setup([courses,rain]),publish=vi.fn()
    const route={mode:'schedule'}
    calls.generate.mockResolvedValueOnce(response({...extra,route}))
    const text='每天八点在 '+courses+'/private/syllabus 整理未交作业'
    const result=await routeBrowserTurn(text,data,localTime,{localPageIntent:true,routeInstruction:'通用意图说明',onRoute:publish})
    expect(result).toBeUndefined()
    expect(publish).toHaveBeenCalledExactlyOnceWith(route)
    const sent=JSON.stringify(calls.generate.mock.calls[0][0])
    expect(sent).toContain('通用意图说明')
    expect(sent).not.toMatch(/private|syllabus|tsinghua|yuketang/)
    expect(calls.native).not.toHaveBeenCalled()
  })
  it('never starts an immediate journey when a model only wants a recurring plan', async () => {
    const data=setup([courses,rain]),publish=vi.fn()
    const route={mode:'schedule'}
    calls.generate.mockResolvedValueOnce(response({sites:[1,2],intent:'read',route}))
    expect(await routeBrowserTurn('每天八点整理学校的未交作业',data,localTime,{onRoute:publish})).toBeUndefined()
    expect(publish).toHaveBeenCalledExactlyOnceWith(route)
    expect(calls.native).not.toHaveBeenCalled()
  })
  it('can classify unfamiliar wording for one granted URL without disclosing or redirecting it',async()=>{
    const data=setup([courses,rain])
    const text='在 '+courses+'/private/syllabus 辨认红蓝两组的差异'
    expect(routeBrowserTurn(text,data,localTime)).toBeUndefined()
    calls.generate.mockResolvedValueOnce(response({site:1,intent:'read'}))
    expect(await routeBrowserTurn(text,data,localTime,{localPageIntent:true})).toMatchObject({objective:'page',origins:[courses],explicitPage:true})
    const outgoing=JSON.stringify(calls.generate.mock.calls[0][0])
    expect(outgoing).toContain('指定站点:1')
    expect(outgoing).not.toMatch(/private|syllabus|tsinghua|yuketang/)
    for(const plan of [{site:2,intent:'read'},{site:1,intent:'review_form'},{site:1},{site:null}]) {
      calls.generate.mockResolvedValueOnce(response(plan))
      expect(await routeBrowserTurn(text,data,localTime,{localPageIntent:true})).toBeUndefined()
    }
    for(const blocked of ['不要'+text,text+' '+rain,text.replace(courses,hltv),text+' '+courses+'/other']) {
      expect(routeBrowserTurn(blocked,data,localTime,{localPageIntent:true})).toBeUndefined()
    }
    expect(calls.generate).toHaveBeenCalledTimes(5)
  })

  it.each([{route:{mode:'read',tools:['course.list']}},{site:null,route:{mode:'read',tools:['course.list']}}])('publishes a separately validated route without opening any site (%j)', async value => {
    const data=setup([courses])
    calls.generate.mockImplementationOnce(async (request:AgentModelRequest) => {
      expect(request.messages[0].content).toContain('模型路由测试指令')
      expect(request.tools).toEqual([])
      return response(value)
    })
    const publish=vi.fn()
    expect(await routeBrowserTurn('我明天有哪几节课',data,localTime,{routeInstruction:'模型路由测试指令',onRoute:publish})).toBeUndefined()
    expect(publish).toHaveBeenCalledExactlyOnceWith(value.route)
    expect(calls.native).not.toHaveBeenCalled()
  })
  it.each([{site:100,route:{mode:'act'}},{site:'1',route:{mode:'act'}},{site:1,choices:[2,3],route:{mode:'act'}},{sites:[1,2],intent:'read',route:{mode:'act'}}])('does not publish a route attached to an invalid or unrequested site binding (%j)', async value => {
    const data=setup([courses,rain]),publish=vi.fn()
    calls.generate.mockResolvedValueOnce(response(value))
    expect(await routeBrowserTurn('帮我找课程资料',data,localTime,{onRoute:publish})).toBeUndefined()
    expect(publish).not.toHaveBeenCalled()
  })
  it('distinguishes two local names by numbered reference, honors original site order and surfaces actual site permission', async () => {
    const data=setup([courses,rain])
    calls.generate.mockImplementationOnce(async (request:AgentModelRequest) => {
      expect(request.messages[1].content).toMatch(/\[指定站点:2\].+\[指定站点:1\]/u)
      expect(JSON.stringify(request)).not.toMatch(/雨课堂|清华网络学堂|tsinghua\.edu/u)
      expect(request.messages[0].content).toContain('"authorized":true')
      return response({sites:[1,2],intent:'read',route:{mode:'browser'}})
    })
    const publish=vi.fn()
    const result=await routeBrowserTurn('雨 课 堂的作业跟清 华 网 络 学 堂这回有什么关联',data,localTime,{onRoute:publish})
    expect(result?.origins).toEqual([rain,courses])
    expect(publish).toHaveBeenCalledExactlyOnceWith({mode:'browser'})
  })
  it('does not offer a single-site substitute for a requested authorized journey with a missing grant', () => {
    const data=setup([courses])
    expect(routeBrowserTurn('分别查清华网络学堂和雨课堂的通知',data,localTime,{onRoute:vi.fn()})).toBeUndefined()
    expect(calls.generate).not.toHaveBeenCalled()
    expect(calls.native).not.toHaveBeenCalled()
  })
  it('does not reintroduce a website when the model selects a separate capability', async () => {
    const data=setup([courses]),publish=vi.fn()
    calls.generate.mockResolvedValueOnce(response({route:{mode:'act',tools:['app.open']}}))
    expect(await routeBrowserTurn('查看清华网络学堂的通知',data,localTime,{onRoute:publish})).toBeUndefined()
    expect(publish).toHaveBeenCalledExactlyOnceWith({mode:'act',tools:['app.open']})
  })
  it.each(['{"site":9}', '{"site":"1"}', '{"site":1,"url":"https://example.com"}', '{"choices":[1,1]}', '{"choices":[2,9]}'])('rejects invalid model results %s', value => {
    expect(parseSiteDecision(value, 3)).toBeUndefined()
  })

  it('requires both explicit playback intent and a verified official video page', () => {
    const action = { id: 'open', name: 'system.open', arguments: { target: video } }
    const read = { id: 'read', name: 'web.read_page', arguments: { url: video } }
    const flow = new PublicSiteFlow('https://www.bilibili.com', '帮我播放讲矩阵的视频')
    expect(flow.authorize(action)).toBeTruthy()
    flow.project(flow.initialCall, { success: true, data: [{ url: video + '?tracking=123', title: '矩阵入门' }] })
    expect(flow.authorize(read)).toBeUndefined()
    expect(flow.authorize(action)).toBeTruthy()
    flow.project(read, { success: true, data: { url: video, title: '矩阵入门', links: [] } })
    expect(flow.authorize(action)).toBeUndefined()
    expect(flow.openReply(action, { success: true, data: { opened: true, target: video, status: 'submitted_to_default_handler' } })).toContain('交给 Windows')
    expect(flow.authorize(action)).toBeTruthy()
    expect(new PublicSiteFlow('https://www.bilibili.com', '找视频，别播放').allowsTool('system.open')).toBe(false)
  })

  it('normalizes local site annotations without granting access', () => {
    expect(normalizeBrowser({ semanticRouting: true, sites: [courses], profiles: [
      { origin: courses, role: 'portal', purpose: '  教学网站  ', abilities: ['查询资料', '查询资料'] },
      { origin: rain, role: 'portal', purpose: '课程', abilities: ['查询资料'] },
    ] })).toMatchObject({ semanticRouting: true, sites: [courses], profiles: [{ origin: courses, purpose: '教学网站', abilities: ['查询资料'] }] })
  })
})
