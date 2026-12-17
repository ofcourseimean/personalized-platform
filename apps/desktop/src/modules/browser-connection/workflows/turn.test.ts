import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {createSeedLibrary} from '../../../domain/seed'
import {restoreBrowser} from '../../../domain/browser'
import {useLibraryStore} from '../../../state/useLibraryStore'
import {sendCompanionTurn} from '../../companion/companionConversation'
import {clearBrowserSessions,rememberBrowserTurn,prepareBrowserTurn} from '../taskSession'
import {librarySeatOrigin as seat} from '../librarySeats'
import {planBooking} from './booking'
import {seatRequest} from './requests'
const invoke=vi.hoisted(()=>vi.fn())
vi.mock('@tauri-apps/api/core',()=>({invoke}))
vi.mock('../../../infrastructure/libraryRepository',()=>({libraryRepository:{save:vi.fn(async()=>{})}}))
vi.mock('../../../infrastructure/companionProvider',()=>({createCompanionProvider:()=>{throw Error('unexpected cloud call')}}))
const mail='https://mails.tsinghua.edu.cn'
const options={conversationChannel:'desktop' as const,requestPermission:vi.fn(),onTransientMessage:vi.fn()}
beforeEach(()=>{
  vi.stubGlobal('__TAURI_INTERNALS__',{})
  vi.clearAllMocks()
  const data=createSeedLibrary()
  data.settings.trust.externalAiProcessing=true
  Object.assign(data.companion.permissions,{internet:true,writeActions:true,memories:true})
  data.companion.browser={enabled:true,sites:[mail,seat],interactionSites:[mail,seat],backend:'managed'}
  useLibraryStore.setState({data})
  options.requestPermission.mockResolvedValue(true)
})
afterEach(()=>{clearBrowserSessions();vi.unstubAllGlobals()})
function recentMail() {
  rememberBrowserTurn({objective:'mail',origins:[mail],candidates:[mail]},useLibraryStore.getState().data.companion,'desktop:private','我邮箱里有几封未读邮件')
}
it('continues 第一封未读是？ locally and does not disclose the private list to the model or store',async()=>{
  recentMail()
  let filtered=false
  invoke.mockImplementation(async(cmd,{request})=>{
    if(cmd==='managed_browser_configure')return {epoch:1,enabled:true,mode:'background'}
    if(cmd==='managed_browser_workflow')return {rows:filtered?[{title:'模拟通知',sender:'教务',unread:true},{title:'另一个标题',sender:'同学',unread:true}]:[]}
    if(request.kind==='act') filtered=true
    return {verified:true,origin:mail,data:request.kind==='ensure'?[{tabId:42}]:request.kind==='act'?{actionStatus:'dispatched'}:{
      text:'55 封未读邮件',url:mail,observationId:crypto.randomUUID(),controls:[{name:'55 封未读邮件',id:'c1',operation:'invoke'}]}}
  })
  const result=await sendCompanionTurn('第一封未读是？',options)
  expect(result).toContain('教务 · 模拟通知')
  expect(result).not.toContain('另一个标题')
  expect(await sendCompanionTurn('下一封呢',options)).toContain('另一个标题')
  expect(JSON.stringify(useLibraryStore.getState().data.companion.messages)).not.toContain('模拟通知')
  expect(options.onTransientMessage).toHaveBeenCalledTimes(4)
})
it('will not infer a subject from a count',async()=>{
  recentMail()
  invoke.mockImplementation(async(cmd,{request})=>{
    if(cmd==='managed_browser_configure')return {epoch:1,enabled:true,mode:'background'}
    if(cmd==='managed_browser_workflow')return {rows:[]}
    return {verified:true,origin:mail,data:request.kind==='ensure'?[{tabId:42}]:{observationId:'a',url:mail,text:'55 封未读邮件'}}
  })
  expect(await sendCompanionTurn('第一封未读是？',options)).toContain('总数不足以判断')
})
it('uses an authorized saved preference, binds the preview and checks the receipt',async()=>{
  let day=''
  invoke.mockImplementation(async(cmd,{request})=>{
    if(cmd==='managed_browser_configure')return {epoch:1,enabled:true,mode:'background'}
    if(request.kind==='seats'){
      day=request.day
      expect(request).toMatchObject({floor:2,zone:'C',venue:89,preferences:['window']})
      return {state:'preview',code:'F2C076',ticket:'preview',zone:'C',time:'08:00–22:00',matches:['window']}
    }
    expect(request).toEqual({kind:'reserve',ticket:'preview',confirmed:true})
    return {state:'verified',source:'center',code:'F2C076',day,time:'08:00–22:00'}
  })
  expect(await sendCompanionTurn('记住我喜欢文科图书馆二楼C区靠窗',options)).toContain('记住了')
  expect(await sendCompanionTurn('帮我预约明天的图书馆位置',options)).toContain('已预约 文科图书馆 2 楼 C 区 · F2C076')
  expect(options.requestPermission.mock.calls[1][0].call.arguments.detail).toContain(day)
})
it('carries missing fields forward and discards a rejected proposal without submitting', async()=>{
  options.requestPermission.mockResolvedValue(false)
  const kinds:string[]=[]
  invoke.mockImplementation(async(cmd,{request})=>{
    if(cmd==='managed_browser_configure')return {epoch:5,enabled:true,mode:'background'}
    kinds.push(request.kind)
    return {state:'preview',code:'F2C076',ticket:'preview',zone:'C',time:'08:00–22:00'}
  })
  expect(await sendCompanionTurn('帮我预约图书馆位置',options)).toContain('想去')
  expect(await sendCompanionTurn('文科馆二楼C区',options)).toContain('没有提交')
  expect(kinds).toEqual(['seats','discard'])
})
it('partitions sites and prevents stale context from crossing accounts',()=>{
  recentMail()
  const companion=useLibraryStore.getState().data.companion
  const legacy={...companion.browser,profiles:[{origin:mail,role:'mail' as const,useEdge:true}]}
  const browser=restoreBrowser(legacy)
  expect(browser).toMatchObject({sites:[seat],interactionSites:[seat]})
  expect(browser.pendingSites).toEqual([mail])
  expect(restoreBrowser(browser)).toEqual(browser)
  expect(prepareBrowserTurn('第一封未读是？',{...companion,browser},'desktop:private').chosenTask).toBeUndefined()
})
it('prefers explicitly requested places, respects dates, and excludes discussion',()=>{
  expect(planBooking('帮我预约明天西馆一层A区','文科图书馆二层C区',Date.parse('2026-12-31T15:59:00Z')))
    .toMatchObject({day:'2027-01-01',venue:64,floor:1,zone:'A'})
  expect(seatRequest('帮我查文科图书馆还有没有可以预约的座位')).toBeUndefined()
  expect(planBooking('帮我预约文科馆二层 10:56-22:00','',Date.parse('2026-12-14T01:00:00Z')))
    .toMatchObject({day:'2026-12-14',start:'10:56',end:'22:00'})
  expect(seatRequest('不要预约图书馆')).toBeUndefined()
})
it('requires explicit scoped SSO permission and drops it when navigation is revoked',()=>{
  const grants={backend:'managed' as const,enabled:true,sites:[mail,seat],interactionSites:[seat,mail],cachedLoginSites:[mail,seat]}
  expect(restoreBrowser(grants).identitySites).toBeUndefined()
  const allowed=restoreBrowser({...grants,identitySites:[mail,seat]})
  expect(allowed.identitySites).toEqual([seat])
  expect(restoreBrowser({...allowed,interactionSites:[]}).identitySites).toBeUndefined()
  expect(restoreBrowser({...allowed,cachedLoginSites:[]}).identitySites).toBeUndefined()
})
it('resumes the original venue and floor after login, refreshes a stale preview and never replays a commit',async()=>{
  const {receiveBrowserHandoff,resumeAfterLogin}=await import('../managed/handoff')
  const kinds:string[]=[]
  let goal=''
  const stop=receiveBrowserHandoff('desktop',value=>{goal=value;return true})
  invoke.mockImplementation(async(cmd,{request})=>{
    if(cmd==='managed_browser_configure')return {epoch:5,enabled:true,mode:'background'}
    kinds.push(request.kind)
    if(request.kind==='reserve')throw 'BROWSER_STALE:'
    expect(request).toMatchObject({floor:2,zone:'C',venue:89})
    if(kinds.length===1)return {state:'login',reason:'managed_unfilled'}
    if(kinds.length===2)throw 'BROWSER_STALE:'
    return {state:'preview',code:'F2C076',ticket:'preview',zone:'C',time:'08:00–22:00'}
  })
  try {
    expect(await sendCompanionTurn('帮我预约一个人文社科图书馆的座位',options)).toContain('几楼')
    expect(await sendCompanionTurn('二楼C区',options)).toContain('没有点击登录')
    expect(resumeAfterLogin(seat,5)).toBe(true)
    expect(goal).toContain('二楼C区')
    expect(await sendCompanionTurn(goal,{...options,resumeBrowserTask:true})).toContain('没有重复提交')
    expect(kinds).toEqual(['seats','seats','seats','reserve'])
  }finally{stop()}
})
it('reobserves after a stale row without reusing the old reference',async()=>{
  recentMail()
  let revision=0
  const references:string[]=[]
  invoke.mockImplementation(async(cmd,{request})=>{
    if(cmd==='managed_browser_configure')return {epoch:1,enabled:true,mode:'background'}
    if(cmd==='managed_browser_workflow'){
      references.push(request.observationId)
      if(references.length===1)throw 'BROWSER_STALE:'
      return {rows:[{title:'新标题',sender:'办公室',unread:true}]}
    }
    return {verified:true,origin:mail,data:request.kind==='ensure'?[{tabId:42}]:{
      text:'未读列表',url:mail,observationId:'read-'+(++revision),controls:[]}}
  })
  expect(await sendCompanionTurn('第一封未读是？',options)).toContain('新标题')
  expect(references).toEqual(['read-1','read-2','read-3'])
})
it('lets the planner locate the requested section before reading any rows from the landing page',async()=>{
  const {localBrowserTurn}=await import('./turn')
  const {data}=useLibraryStore.getState()
  data.companion.provider.providerId='deepseek'
  const origin='https://workspace.example.com'
  data.companion.browser={enabled:true,backend:'managed',sites:[origin],interactionSites:[origin],semanticRouting:true}
  const task={objective:'page' as const,origins:[origin],candidates:[origin],interactionAllowed:true}
  const goal='查看第一条公告'
  invoke.mockImplementation(async(cmd,{request})=>{
    if(cmd==='managed_browser_configure')return {epoch:1,enabled:true,mode:'background'}
    if(cmd==='managed_browser_workflow')return {rows:[{title:'无关的日程'}]}
    return {verified:true,origin,data:request.kind==='ensure'?[{tabId:42}]:{
      text:'仅本机可见',url:origin,observationId:crypto.randomUUID(),controls:[]}}
  })
  const run=localBrowserTurn(goal,'desktop:private',{message:goal,chosenTask:task,resolvedFromClarification:false},options)
  expect(await run?.()).toEqual({continueWith:task})
  expect(invoke).not.toHaveBeenCalled()
})
it('stops before any page or model request with external processing switched off',async()=>{
  const {data}=useLibraryStore.getState()
  data.companion.provider.providerId='deepseek'
  data.settings.trust.externalAiProcessing=false
  recentMail()
  expect(await sendCompanionTurn('第一封未读是？',options)).toContain('外部模型处理未开启')
  expect(invoke).not.toHaveBeenCalled()
})

it.each(['verify','challenge'])('limits the library login to one dispatch before a fresh preview (%s)',async outcome=>{
  Object.assign(useLibraryStore.getState().data.companion.browser!,{cachedLoginSites:[seat],identitySites:[seat]})
  const kinds:string[]=[]
  invoke.mockImplementation(async(cmd,{request})=>{
    if(cmd==='managed_browser_configure')return {epoch:5,enabled:true,mode:'background'}
    kinds.push(request.kind)
    if(request.kind==='seats')return kinds.length===1?{state:'login',reason:'library_required'}:{state:'existing'}
    expect(request).toEqual({kind:'seatLogin',venue:89})
    return outcome==='verify'?{state:'verify'}:{state:'login',reason:'library_challenge'}
  })
  const reply=await sendCompanionTurn('帮我预约文科图书馆二楼C区座位',options)
  expect(reply).toContain(outcome==='verify'?'已有预约':'额外验证')
  expect(kinds).toEqual(outcome==='verify'?['seats','seatLogin','seats']:['seats','seatLogin'])
  expect(options.requestPermission).not.toHaveBeenCalled()
})

it.each(['matched','missing','toast'])('checks tomorrow and the second floor against the center receipt (%s)',async mode=>{
  const kinds:string[]=[]
  let day=''
  invoke.mockImplementation(async(cmd,{request})=>{
    if(cmd==='managed_browser_configure')return {epoch:5,enabled:true,mode:'background'}
    kinds.push(request.kind)
    if(request.kind==='seats'){
      day=request.day
      expect(request).toMatchObject({floor:2,venue:89,day:new Date(Date.now()+32*3600000).toISOString().slice(0,10)})
      return {state:'preview',code:'F2C076',ticket:'preview',zone:'C',time:'08:00–22:00'}
    }
    if(mode==='missing')return {state:'unknown',reason:'absent',stage:'details'}
    return {state:'verified',source:mode==='matched'?'center':undefined,code:'F2C076',day,time:'08:00–22:00'}
  })
  expect(await sendCompanionTurn('帮我预约明天的人文社科图书馆座位',options)).toContain('几楼')
  const reply=await sendCompanionTurn('二楼',options)
  if(mode==='matched')expect(reply).toContain('「我的中心」已核实，已预约 文科图书馆 2 楼 C 区 · F2C076')
  else expect(reply).not.toContain('已预约')
  if(mode==='missing')expect(reply).toContain('未点「确定」。「我的中心」当前列表没有匹配')
  expect(kinds).toEqual(['seats','reserve'])
})

it.each(['卡莎','天才美少女卡莎'])('checks %s in the authorized browser without a public search',async name=>{
  const {data}=useLibraryStore.getState()
  data.companion.browser!.sites.push('https://live.bilibili.com','https://api.bilibili.com','https://api.live.bilibili.com')
  invoke.mockImplementation(async(cmd,{request})=>{
    if(cmd==='managed_browser_configure')return {enabled:true,epoch:4,mode:'background'}
    if(cmd==='managed_browser_workflow'&&request.kind==='namedLive'&&request.name===name)
      return {state:'verified',anchorName:'天才美少女卡莎',uid:7,roomId:11,status:'live',fetchedAtEpochMs:Date.now()}
    throw Error('unexpected call')
  })
  expect(await sendCompanionTurn(name+'在开播吗',options)).toContain('「天才美少女卡莎」正在直播')
})

it('does not claim live or offline for incomplete follows or unusable candidates',async()=>{
  const {data}=useLibraryStore.getState()
  data.companion.browser!.sites.push('https://live.bilibili.com','https://api.bilibili.com','https://api.live.bilibili.com')
  const responses=[{state:'incomplete'},{state:'ambiguous',candidates:[{label:'* *',uid:1}]}]
  invoke.mockImplementation(async cmd=>cmd==='managed_browser_configure'
    ?{enabled:true,epoch:4,mode:'background'}:responses.shift())
  expect(await sendCompanionTurn('卡莎在开播吗',options)).toContain('没能读取完整')
  expect(await sendCompanionTurn('卡莎在开播吗',options)).toContain('无法核实')
})

it('binds a named area to its surveyed floor and shows its real name for approval',async()=>{
  options.requestPermission.mockResolvedValue(false)
  const kinds:string[]=[]
  invoke.mockImplementation(async(cmd,{request})=>{
    if(cmd==='managed_browser_configure')return {epoch:5,enabled:true,mode:'background'}
    kinds.push(request.kind)
    if(request.kind==='seats'){
      expect(request).toMatchObject({venue:89,floor:1,zone:'B'})
      expect(request).not.toHaveProperty('areaName')
      return {state:'preview',code:'F1B021',ticket:'preview',zone:'B',areaName:'信息空间',time:'08:00–22:00'}
    }
  })
  expect(await sendCompanionTurn('帮我预约明天文科馆的座位',options)).toContain('几楼')
  expect(await sendCompanionTurn('信息空间',options)).toContain('没有提交')
  expect(options.requestPermission.mock.calls[0][0].call.arguments.subject).toBe('文科图书馆 1 楼 信息空间 · F1B021')
  expect(kinds).toEqual(['seats','discard'])
  expect(planBooking('帮我预约文科馆二楼信息空间','')).toContain('对不上')
})
it('does not present a conflicting area or an empty floor for approval',async()=>{
  const kinds:string[]=[]
  invoke.mockImplementation(async(cmd,{request})=>{
    if(cmd==='managed_browser_configure')return {epoch:5,enabled:true,mode:'background'}
    kinds.push(request.kind)
    return kinds.length===1?{state:'preview',code:'F1B021',ticket:'preview',zone:'B',time:'08:00–22:00'}:
      {state:'blocked',reason:'full',stage:'floor'}
  })
  expect(await sendCompanionTurn('帮我预约文科馆信息空间的座位',options)).toContain('没有提交')
  expect(await sendCompanionTurn('帮我预约文科馆二楼的座位',options)).toContain('0 个空座')
  expect(options.requestPermission).not.toHaveBeenCalled()
  expect(kinds).toEqual(['seats','discard','seats'])
})
