import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {createSeedLibrary} from '../../../domain/seed'
import {normalizeBrowser} from '../../../domain/browser'
import {useLibraryStore} from '../../../state/useLibraryStore'
import {sendCompanionTurn} from '../../companion/companionConversation'
import {clearBrowserSessions,rememberBrowserTurn,prepareBrowserTurn} from '../taskSession'
import {browserScope} from '../backend'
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
    return {state:'verified',code:'F2C076',day,time:'08:00–22:00'}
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
  const browser=normalizeBrowser({...companion.browser,profiles:[{origin:mail,role:'mail',useEdge:true}]})
  expect(browserScope(browser,true)).toMatchObject({sites:[seat],interactionSites:[seat]})
  expect(browserScope(browser,false)).toMatchObject({sites:[mail],interactionSites:[mail]})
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
