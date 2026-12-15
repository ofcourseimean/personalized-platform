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
