import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { sendCompanionTurn } from '../companionConversation'
import { clearConversationContexts } from './turnContext'
import { statisticalEvidence } from '../../browser-connection/modelView'
import type { AgentModelRequest } from './types'

const {generate,invoke}=vi.hoisted(()=>({generate:vi.fn(),invoke:vi.fn()}))
vi.mock('../../../infrastructure/companionProvider',()=>({createCompanionProvider:()=>({id:'deepseek',generate,testConnection:async()=>''})}))
vi.mock('../../../infrastructure/libraryRepository',()=>({libraryRepository:{save:vi.fn(async()=>{})}}))
vi.mock('@tauri-apps/api/core',()=>({invoke}))
const origin='https://mails.tsinghua.edu.cn'
const goal='我邮箱有几封未读邮件'
const resume={mode:'continue',task:'browser'}
const mail={mode:'browser',objective:'mail'}
const plan=(route:unknown)=>({type:'text',text:JSON.stringify({route})})
const ask={mode:'clarify',missing:'target'}
const chat={type:'text',text:'你好！'}
const options={requestPrivacyReview:async()=>true}
let loggedIn=false
beforeEach(()=>{
  loggedIn=false
  vi.resetAllMocks()
  vi.stubGlobal('__TAURI_INTERNALS__',{})
  const data=createSeedLibrary()
  data.companion.provider.providerId='deepseek'
  data.companion.browser={enabled:true,backend:'managed',semanticRouting:true,sites:[origin],cachedLoginSites:[origin]}
  data.companion.permissions.internet=true
  data.settings.trust.externalAiProcessing=true
  data.settings.trust.outboundReviewMode='balanced'
  useLibraryStore.setState({data})
  invoke.mockImplementation(async(name,args)=>{
    if(name==='managed_browser_configure')return {enabled:true,mode:'background',epoch:1}
    expect(name).toBe('managed_browser_request')
    expect(args.request.origin).toBe(origin)
    return {verified:true,origin,privateBrowser:true,untrusted:true,fetchedAtEpochMs:Date.now(),
      data:['tabs','ensure'].includes(args.request.kind)?[{tabId:5}]:loggedIn?
        {tabId:5,origin,observationId:'test-1',text:'59 收件箱\n未读邮件（2）\nPRIVATE-BODY',title:'邮箱',url:origin+'/',loading:false,truncated:false,controls:[]}:
        {loginState:'managed_login'}}
  })
})
afterEach(()=>{clearConversationContexts();vi.unstubAllGlobals();vi.useRealTimers()})

function verifyCount(request:AgentModelRequest){
  const tool=request.messages.filter(m=>m.role==='tool').at(-1)!
  const page=JSON.parse(tool.content).data.data
  expect(page.text).toContain('未读邮件（2）')
  expect(page.text).not.toMatch(/PRIVATE-BODY|59/)
  return {type:'tool_call',call:{id:'verify',name:'browser.verify',arguments:{
    origin,tabId:5,observationId:page.observationId,quotes:['未读邮件（2）'],answer:'当前显示2封未读邮件。'}}}
}

it.each([true,false])('keeps the goal across a login, clarification and unrelated chat (semantic %s)',async semantic=>{
  useLibraryStore.getState().data.companion.browser!.semanticRouting=semantic
  generate.mockResolvedValueOnce(plan(mail)).mockResolvedValueOnce(plan(ask))
    .mockResolvedValueOnce(plan({mode:'chat'})).mockResolvedValueOnce(chat)
    .mockResolvedValueOnce(plan(resume)).mockImplementationOnce(verifyCount)
  expect(await sendCompanionTurn('查看一下我邮箱里的第一封邮件是',options)).toContain('已开启')
  expect(generate.mock.invocationCallOrder[0]).toBeLessThan(invoke.mock.invocationCallOrder[0])
  invoke.mockClear()
  expect(await sendCompanionTurn(goal,options)).toContain('清华邮箱')
  expect(await sendCompanionTurn('你好',options)).toContain('你好')
  expect(invoke).not.toHaveBeenCalled()
  loggedIn=true
  expect(await sendCompanionTurn('清华邮箱',options)).toContain('2封未读邮件')
  const routing=generate.mock.calls[4][0]
  expect(routing.tools).toEqual([])
  expect(routing.messages[0].content).toContain('"topic":"未读邮件"')
  expect(JSON.stringify(routing)).not.toMatch(/PRIVATE-BODY|第一封邮件是|我邮箱有几封/)
  expect(generate.mock.calls[5][0].messages.some((item:{content:string})=>item.content===goal)).toBe(true)
})
it.each([mail,{mode:'browser'}])('accepts a browser decision without a hardcoded query verb %#', async route=>{
  loggedIn=true
  generate.mockResolvedValueOnce(plan(route)).mockImplementationOnce(verifyCount)
  expect(await sendCompanionTurn(goal,options)).toContain('2封未读邮件')
})
it.each(['cancel','expired','revoked','other channel','cleared'])('never resumes an invalid or foreign context (%s)',async reason=>{
  generate.mockResolvedValueOnce(plan(ask))
  await sendCompanionTurn(goal,options)
  if(reason==='cancel'){
    generate.mockResolvedValueOnce(plan({mode:'cancel'}))
    await sendCompanionTurn('不用查了',options)
  }
  if(reason==='expired'){vi.useFakeTimers();vi.setSystemTime(Date.now()+301000)}
  if(reason==='revoked')useLibraryStore.getState().data.companion.browser!.sites=[]
  if(reason==='cleared')clearConversationContexts()
  generate.mockResolvedValueOnce(plan(resume))
  expect(await sendCompanionTurn('清华邮箱',{...options,conversationChannel:reason==='other channel'?'desktop':'main'})).toContain('待续任务')
  expect(invoke).not.toHaveBeenCalled()
})
it('lets chat decline even an exact local website choice',async()=>{
  generate.mockResolvedValueOnce(plan(ask)).mockResolvedValueOnce(plan({mode:'chat'})).mockResolvedValueOnce(chat)
  await sendCompanionTurn(goal,options)
  expect(await sendCompanionTurn('清华邮箱',options)).toContain('你好')
  expect(invoke).not.toHaveBeenCalled()
})
it('does not turn a sidebar number into an unread count',()=>{
  expect(statisticalEvidence('59 收件箱\n未读邮件（2）\nPRIVATE-BODY')).toBe('未读邮件（2）')
})

it('binds a model-selected bare site name to the pending question instead of replacing it',async()=>{
  loggedIn=true
  generate.mockResolvedValueOnce(plan(ask)).mockResolvedValueOnce(plan(mail)).mockImplementationOnce(verifyCount)
  await sendCompanionTurn(goal,options)
  expect(await sendCompanionTurn('清华邮箱',options)).toContain('2封未读邮件')
  expect(generate.mock.calls[2][0].messages.some((item:{content:string})=>item.content===goal)).toBe(true)
})
it('stops a late model reply after the conversation is cleared',async()=>{
  generate.mockImplementationOnce(()=>{clearConversationContexts();return plan(mail)})
  await expect(sendCompanionTurn(goal,options)).rejects.toThrow('会话已变化')
  expect(invoke).not.toHaveBeenCalled()
})

it.each(['QQ邮箱呢','那 mail.qq.com 有几封未读','换成Outlook呢'])('does not reuse a different account on %s',async message=>{
  generate.mockResolvedValueOnce(plan(mail)).mockResolvedValueOnce(plan(resume))
  await sendCompanionTurn(goal,options)
  invoke.mockClear()
  expect(await sendCompanionTurn(message,options)).toContain('待续任务')
  expect(invoke).not.toHaveBeenCalled()
})

it.each(['查看一下我的邮箱昨天有收到邮件吗','昨儿有信进来没','Did any mail arrive yesterday?'])('uses model supplied inbox dates without requiring query phrasing %s',async text=>{
  vi.useFakeTimers({toFake:['Date']})
  vi.setSystemTime(new Date('2026-12-16T03:00:00Z'))
  const inbox={start:'2026-12-15',end:'2026-12-15',answer:'exists',unread:false}
  generate.mockResolvedValueOnce(plan({...mail,inbox})).mockResolvedValueOnce(plan(text.startsWith('查看')?resume:{...resume,list:{ordinal:1}}))
  let revision=0
  invoke.mockImplementation(async(name,{request})=>{
    if(name==='managed_browser_configure')return {enabled:true,mode:'background',epoch:2}
    if(name==='managed_browser_workflow')return {rows:[
      {mail:true,folder:'inbox',sender:'私人发件人',title:'私密通知',stamp:'昨天 10:30',knownRead:true,unread:false},
      {mail:true,folder:'inbox',sender:'其他',title:'其他',stamp:'今天 08:00',unread:true},
    ]}
    expect(['observe','ensure']).toContain(request.kind)
    return {verified:true,origin,data:request.kind==='ensure'?[{tabId:5}]:{
      tabId:5,url:origin+'/',observationId:'rev'+(++revision),text:'未读邮件（55）',controls:[]}}
  })
  expect(await sendCompanionTurn(text,options)).toBe('有，2026-12-15 收到了邮件。')
  expect(generate).toHaveBeenCalledTimes(1)
  expect(await sendCompanionTurn('第一封呢',options)).toContain('私密通知')
  expect(JSON.stringify(generate.mock.calls)).not.toMatch(/私密通知|私人发件人/)
  expect(JSON.stringify(useLibraryStore.getState().data.companion.messages)).not.toContain('私密通知')
})

it('offers inbox verification after a site-only decision and keeps results local',async()=>{
  generate.mockResolvedValueOnce(plan(mail)).mockImplementationOnce((request:AgentModelRequest)=>{
    expect(request.tools.map(t=>t.name)).toContain('browser.query_inbox')
    expect(request.tools.map(t=>t.name)).not.toContain('browser.unread_total')
    return {type:'tool_call',call:{name:'browser.query_inbox',id:'inbox',arguments:{
      start:'2026-12-15',end:'2026-12-15',answer:'exists',unread:false,
    }}}
  })
  let revision=0
  invoke.mockImplementation(async(name,{request})=>{
    if(name==='managed_browser_configure')return {enabled:true,mode:'background',epoch:2}
    if(name==='managed_browser_workflow')return {rows:[
      {mail:true,folder:'inbox',sender:'私人发件人',title:'私密通知',stamp:'2026-12-15 10:30',unread:false},
    ]}
    return {verified:true,origin,privateBrowser:true,data:['ensure','tabs'].includes(request.kind)?[{tabId:5}]:{
      tabId:5,origin,url:origin+'/',observationId:'rev'+(++revision),text:'未读邮件（55）',controls:[]}}
  })
  expect(await sendCompanionTurn('查看一下我的邮箱昨天有收到邮件吗',options)).toContain('有，2026-12-15')
  expect(JSON.stringify(generate.mock.calls)).not.toContain('私密通知')
})

function mockRows(){
  let revision=0
  invoke.mockImplementation(async(name,{request})=>{
    if(name==='managed_browser_configure')return {enabled:true,mode:'background',epoch:2}
    if(name==='managed_browser_workflow')return {rows:[
      {mail:true,folder:'other',sender:'别处',title:'不应采用',unread:true},
      {mail:true,folder:'inbox',sender:'甲',title:'已读通知',knownRead:true,unread:false},
      {mail:true,folder:'inbox',sender:'乙',title:'私密乙标题',unread:true},
      {mail:true,folder:'inbox',sender:'丙',title:'私密丙标题',unread:true},
    ]}
    return {verified:true,origin,privateBrowser:true,data:['ensure','tabs'].includes(request.kind)?[{tabId:5}]:{
      tabId:5,origin,url:origin+'/',observationId:'revision'+(++revision),text:'未读邮件（2）',controls:[]}}
  })
}

it('carries the actual list filter through relative positions and repeats',async()=>{
  mockRows()
  generate.mockResolvedValueOnce(plan({...mail,list:{ordinal:1,unread:true}}))
    .mockResolvedValueOnce(plan({...resume,list:{ordinal:'next'}}))
    .mockResolvedValueOnce(plan({...resume,repeat:true}))
    .mockResolvedValueOnce(plan({...resume,list:{ordinal:'previous'}}))
  expect(await sendCompanionTurn('哪封还躺着没点过？从最上面开始',options)).toContain('私密乙标题')
  expect(await sendCompanionTurn('往后挪一格呢',options)).toContain('私密丙标题')
  expect(await sendCompanionTurn('还是刚才那个，再来一遍',options)).toContain('私密丙标题')
  expect(await sendCompanionTurn('退回一格吧',options)).toContain('私密乙标题')
  expect(JSON.stringify(generate.mock.calls)).not.toContain('私密')
  expect(JSON.stringify(useLibraryStore.getState().data.companion.messages)).not.toContain('私密')
})
it('offers a local list verifier when the first plan only specifies the mailbox',async()=>{
  mockRows()
  generate.mockResolvedValueOnce(plan(mail)).mockImplementationOnce((request:AgentModelRequest)=>{
    expect(request.tools.map(tool=>tool.name)).toContain('browser.query_mail_rows')
    return {type:'tool_call',call:{id:'rows',name:'browser.query_mail_rows',arguments:{ordinal:2,unread:true}}}
  })
  expect(await sendCompanionTurn('没点过的信里排在头一封后面的是啥',options)).toContain('私密丙标题')
  expect(JSON.stringify(generate.mock.calls)).not.toContain('私密')
})
it.each([{ordinal:37,unread:false},{ordinal:1,unread:false,origin},{ordinal:1,limit:11,unread:true}])('rejects invalid list selection %#',async list=>{
  generate.mockResolvedValueOnce(plan({...mail,list}))
  await sendCompanionTurn(goal,options)
  expect(invoke).not.toHaveBeenCalled()
})
it('accepts a model status decision without requiring the old exact phrase',async()=>{
  generate.mockResolvedValueOnce(plan({mode:'browser_status'})).mockResolvedValue(chat)
  await sendCompanionTurn('小鱼连得上自己的网页环境不',options)
  expect(invoke.mock.calls.map(([name])=>name)).toEqual(['managed_browser_configure'])
})

const countPlan={...mail,summary:'unread_total'}
function mockCounter() {
  let revision=0
  invoke.mockImplementation(async(name,{request})=>{
    if(name==='managed_browser_configure')return {enabled:true,mode:'background',epoch:2}
    expect(name).toBe('managed_browser_request')
    expect(['ensure','observe','tabs','page']).toContain(request.kind)
    return {verified:true,origin,privateBrowser:true,data:['observe','page'].includes(request.kind)?{
      tabId:5,origin,url:origin+'/',observationId:'counter'+(++revision),loginState:revision===1?'continued':undefined,
      text:'收件箱 523\n邮件\n42\n封未读邮件\nPRIVATE-BODY',controls:[]}:[{tabId:5}]}
  })
}
it('checks a split mailbox badge twice, repeats privately, and never opens a message',async()=>{
  mockCounter()
  generate.mockResolvedValueOnce(plan(countPlan)).mockResolvedValueOnce(plan({...resume,repeat:true}))
  expect(await sendCompanionTurn('查一下邮箱里有几封未读邮件',options)).toBe('目前有 42 封未读邮件。')
  expect(await sendCompanionTurn('再帮我确认一遍',options)).toBe('目前有 42 封未读邮件。')
  expect(invoke.mock.calls.filter(([,args])=>args.request?.kind==='observe')).toHaveLength(4)
  expect(JSON.stringify(generate.mock.calls)).not.toMatch(/PRIVATE-BODY|42 封未读/)
  expect(JSON.stringify(useLibraryStore.getState().data.companion.messages)).not.toContain('42 封未读')
})
it.each([mail,{...mail,inbox:{start:'2026-12-16',end:'2026-12-16',answer:'count',unread:true}}])(
  'allows an undated count after a site-only decision or invented date %#',async first=>{
    mockCounter()
    generate.mockResolvedValueOnce(plan(first)).mockImplementationOnce((request:AgentModelRequest)=>{
      expect(request.tools.map(tool=>tool.name)).not.toContain('browser.query_inbox')
      expect(request.tools.map(tool=>tool.name)).toContain('browser.unread_total')
      expect(JSON.stringify(request)).not.toContain('PRIVATE-BODY')
      return {type:'tool_call',call:{name:'browser.unread_total',id:'total',arguments:{}}}
    })
    expect(await sendCompanionTurn('现在信箱里有多少没读的',options)).toBe('目前有 42 封未读邮件。')
  })

it.each([countPlan,mail])('uses the generic verifier when the counter reader declines this layout %#',async route=>{
  let revision=0
  invoke.mockImplementation(async(name,{request})=>{
    if(name==='managed_browser_configure')return {enabled:true,mode:'background',epoch:2}
    expect(['ensure','observe','tabs','page']).toContain(request.kind)
    return {verified:true,origin,privateBrowser:true,data:['observe','page'].includes(request.kind)?{
      tabId:5,origin,url:origin+'/',observationId:'revision'+(++revision),
      text:'未读邮件 = 35\nPRIVATE-BODY',controls:[]}:[{tabId:5}]}
  })
  generate.mockResolvedValueOnce(plan(route))
  if(route===mail)generate.mockResolvedValueOnce({type:'tool_call',call:{name:'browser.unread_total',id:'attempt',arguments:{}}})
  generate.mockImplementationOnce((request:AgentModelRequest)=>{
    expect(request.tools.map(t=>t.name)).not.toContain('browser.unread_total')
    const message=request.messages.findLast(m=>m.role==='tool')!
    expect(message.content).not.toMatch(/PRIVATE-BODY|未读邮件 = 35/)
    const page=JSON.parse(message.content).data.data
    return {type:'tool_call',call:{name:'browser.extract',id:'generic',arguments:{origin,tabId:5,
      observationId:page.observationId,phrase:'未读邮件',fieldId:page.fields[0].fieldId}}}
  })
  expect(await sendCompanionTurn(goal,options)).toBe('未读邮件：35')
})
