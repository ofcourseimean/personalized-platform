import { afterEach,beforeEach,expect,it,vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { sendCompanionTurn } from '../companionConversation'
import { clearTransferTurn } from './transferChoices'
import { clearBrowserSessions } from '../../browser-connection/taskSession'
import { librarySeatOrigin } from '../../browser-connection/librarySeats'
import { validateIntent } from './intentPlan'
import { createCompanionToolRegistry } from './tools'
import { outboundFile } from './transferTurn'
import { describeAgentPermission } from './permissionCopy'

const {generate,search,read,active,invoke}=vi.hoisted(()=>({
  generate:vi.fn(),search:vi.fn(),read:vi.fn(),active:vi.fn(),invoke:vi.fn(),
}))
vi.mock('../../../infrastructure/companionProvider',()=>({createCompanionProvider:()=>({id:'deepseek',generate,testConnection:async()=>''})}))
vi.mock('../../../infrastructure/libraryRepository',()=>({libraryRepository:{save:vi.fn(async()=>{})}}))
vi.mock('../../device-link/runtime',()=>({getActiveDeviceLink:active,getRecentMirroredNotifications:()=>[]}))
vi.mock('../../device-link/authorizedFiles',()=>({findAuthorizedFiles:search,readAuthorizedFileAsFile:read}))
vi.mock('@tauri-apps/api/core',()=>({invoke}))

const text='向我的手机发送一下家教文件夹里的数学-3'
const transfer={mode:'transfer',device:'手机',folder:'家教',query:'数学-3'}
const route=(value:unknown)=>({type:'text',text:JSON.stringify({route:value})})
const entry=(name:string)=>({name,path:'D:/家教/'+name,size:3,isDirectory:false})
const phone=(name:string)=>({name,id:name,identity:{platform:'android',publicKey:'LOCAL-KEY'}})
const client={tick:vi.fn(),getSnapshot:vi.fn(),offer:vi.fn()}
const permission=vi.fn()
const options={requestPermission:permission,conversationChannel:'desktop' as const}
const definitions=createCompanionToolRegistry().definitions()
beforeEach(()=>{
  vi.resetAllMocks()
  vi.stubGlobal('__TAURI_INTERNALS__',{})
  localStorage.clear()
  const data=createSeedLibrary()
  Object.assign(data.settings.trust,{externalAiProcessing:true,outboundReviewMode:'balanced'})
  data.companion.provider.providerId='deepseek'
  data.companion.computer.enabled=true
  Object.assign(data.companion.permissions,{internet:true,writeActions:true})
  data.companion.browser={enabled:true,backend:'managed',sites:[librarySeatOrigin],interactionSites:[librarySeatOrigin]}
  useLibraryStore.setState({data,temporaryCompanionWorkIds:[]})
  client.getSnapshot.mockReturnValue({online:true,peers:[phone('LOCAL-PHONE'),phone('LOCAL-PAD')]})
  active.mockReturnValue(client)
  permission.mockResolvedValue(false)
  search.mockResolvedValue({hits:[entry('数学-3.docx')],complete:true})
})
afterEach(()=>{clearTransferTurn();clearBrowserSessions();vi.unstubAllGlobals()})

it.each([false,true])('reads the recipient-first request before any local search, including joint site selection (%s)',async semanticRouting=>{
  expect(outboundFile(text)).toBeUndefined()
  useLibraryStore.getState().data.companion.browser!.semanticRouting=semanticRouting
  generate.mockResolvedValueOnce(route(transfer))
  expect(await sendCompanionTurn(text,options)).toContain('未确认发送')
  const request=generate.mock.calls[0][0]
  expect(request.context.page).toBe(semanticRouting?'site-routing':'intent-routing')
  expect(request.tools).toEqual([])
  expect(request.messages[1].content).toBe(text)
  expect(JSON.stringify(request)).not.toMatch(/LOCAL-PHONE|LOCAL-KEY|数学-3.docx|D:\//u)
  expect(generate).toHaveBeenCalledOnce()
  expect(generate.mock.invocationCallOrder[0]).toBeLessThan(client.tick.mock.invocationCallOrder[0])
  expect(search).toHaveBeenCalledWith('数学-3',expect.any(Function),'家教',{interactive:true})
  expect(permission.mock.calls[0][0].call.arguments).toMatchObject({device:'LOCAL-PHONE',path:'D:/家教/数学-3.docx'})
  expect(read).not.toHaveBeenCalled()
  expect(client.offer).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
})

it('routes follow-ups before using a local, single-use choice',async()=>{
  search.mockResolvedValue({hits:[entry('数学-3.docx'),entry('数学-3-解析.pdf')],complete:true})
  generate.mockResolvedValueOnce(route(transfer))
  expect(await sendCompanionTurn(text,options)).toContain('哪份文件')
  generate.mockResolvedValueOnce(route({mode:'continue',task:'transfer'}))
  expect(await sendCompanionTurn('第二个',options)).toContain('未确认发送')
  expect(generate).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(generate.mock.calls[1][0])).not.toMatch(/数学-3|LOCAL-PHONE|LOCAL-KEY/)
  expect(generate.mock.invocationCallOrder[1]).toBeLessThan(permission.mock.invocationCallOrder[0])
  expect(permission.mock.calls[0][0].call.arguments.path).toContain('解析.pdf')
})
it.each(['把家教文件夹里的数学-3发到我手机上','明天8点提醒我查看日程','帮我预约文科图书馆二楼座位','打开课表','打开家教文件夹'])(
  'honors chat over a matching local shortcut for %s',async message=>{
    generate.mockResolvedValueOnce(route({mode:'chat'})).mockResolvedValueOnce({type:'text',text:'只讨论。'})
    expect(await sendCompanionTurn(message,options)).toContain('只讨论')
    expect(generate.mock.calls[1][0].tools).toEqual([])
    expect(client.tick).not.toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalled()
    expect(permission).not.toHaveBeenCalled()
  })
it('restricts scheduling to the task registry, even without an old schedule pattern',async()=>{
  generate.mockResolvedValueOnce(route({mode:'schedule'})).mockResolvedValue({type:'text',text:'请补充时间'})
  await sendCompanionTurn('等下个礼拜到了，再给我念一下日程',options)
  expect(generate.mock.calls[1][0].tools.map((t:{name:string})=>t.name)).toEqual(['task.create'])
})
it.each(['二楼','我想坐二楼，麻烦啦'])('routes a seat request with the floor reply %s',async detail=>{
  generate.mockResolvedValueOnce(route({mode:'seat',action:'book'}))
  expect(await sendCompanionTurn('给我在文科图书馆留个座儿',options)).toContain('几楼')
  expect(invoke).not.toHaveBeenCalled()
  invoke.mockImplementation(async (cmd,args)=>{
    if(cmd==='managed_browser_configure')return {enabled:true,epoch:2,mode:'background'}
    expect(args.request).toMatchObject({kind:'seats',floor:2,venue:89})
    return {state:'existing'}
  })
  generate.mockResolvedValueOnce(route({mode:'continue',task:'browser'}))
  expect(await sendCompanionTurn(detail,options)).toContain('已有预约')
  expect(generate).toHaveBeenCalledTimes(2)
})
it.each([true,false])('repairs an invalid floor reply without changing the requested venue or submitting (%s)',async semantic=>{
  useLibraryStore.getState().data.companion.browser!.semanticRouting=semantic
  const voice={...options,inputMode:'voice' as const}
  const goal='帮我预约人文社科图书馆座位。'
  generate.mockResolvedValueOnce(route({mode:'seat',action:'book'}))
  expect(await sendCompanionTurn(goal,voice)).toContain('几楼')
  generate.mockResolvedValueOnce(route({mode:'continue',task:'browser',choice:3}))
    .mockResolvedValueOnce(route({mode:'continue',task:'browser'}))
  invoke.mockImplementation(async (cmd,args)=>{
    if(cmd==='managed_browser_configure')return {enabled:true,epoch:2,mode:'background'}
    expect(args.request).toMatchObject({kind:'seats',floor:3,venue:89})
    return {state:'existing'}
  })
  expect(await sendCompanionTurn('三楼。',voice)).toContain('已有预约')
  expect(generate).toHaveBeenCalledTimes(3)
  for (const [request] of generate.mock.calls.slice(1)) {
    expect(request.tools).toEqual([])
    expect(JSON.stringify(request.messages)).not.toContain('人文社科')
    expect(request.messages[0].content).toContain('楼层')
  }
  expect(invoke.mock.calls.filter(([,args])=>args?.request?.kind==='seats')).toHaveLength(1)
  expect(permission).not.toHaveBeenCalled()
})
it('previews the requested floor once after a repeated voice request and discards on refusal',async()=>{
  const voice={...options,inputMode:'voice' as const}
  const goal='帮我预约人文社科图书馆座位。'
  generate.mockResolvedValueOnce(route({mode:'seat',action:'book'}))
    .mockResolvedValueOnce(route({mode:'seat',action:'book'}))
    .mockResolvedValueOnce(route({mode:'continue',task:'browser'}))
  expect(await sendCompanionTurn(goal,voice)).toContain('几楼')
  expect(await sendCompanionTurn(goal,voice)).toContain('几楼')
  invoke.mockImplementation(async(cmd,args)=>{
    if(cmd==='managed_browser_configure')return {enabled:true,epoch:2,mode:'background'}
    if(args.request.kind==='discard')return {}
    expect(args.request).toMatchObject({kind:'seats',floor:3,venue:89})
    return {state:'preview',code:'F3A012',ticket:'preview',zone:'A',time:'08:00–22:00'}
  })
  permission.mockResolvedValue(false)
  expect(await sendCompanionTurn('三楼。',voice)).toContain('没有提交预约')
  expect(permission).toHaveBeenCalledOnce()
  expect(invoke.mock.calls.map(([,args])=>args?.request?.kind).filter(Boolean)).toEqual(['seats','discard'])
})
it('does not retry or start a preview when the floor decision is unavailable',async()=>{
  generate.mockResolvedValueOnce(route({mode:'seat',action:'book'}))
    .mockRejectedValueOnce(new Error('MODEL_HTTP_ERROR:401'))
  expect(await sendCompanionTurn('帮我预约文科馆座位',options)).toContain('几楼')
  expect(await sendCompanionTurn('三楼。',options)).toContain('密钥')
  expect(generate).toHaveBeenCalledTimes(2)
  expect(invoke).not.toHaveBeenCalled()
})
it('keeps a failed floor clarification pending and never accepts an invented tool on retry',async()=>{
  generate.mockResolvedValueOnce(route({mode:'seat',action:'book'}))
    .mockResolvedValueOnce(route({mode:'continue',task:'booking'}))
    .mockResolvedValueOnce(route({mode:'schedule'}))
  await sendCompanionTurn('帮我预约文科馆座位',options)
  expect(await sendCompanionTurn('三楼。',options)).toContain('楼层')
  expect(invoke).not.toHaveBeenCalled()
  expect(permission).not.toHaveBeenCalled()
  generate.mockResolvedValueOnce(route({mode:'continue',task:'browser'}))
  invoke.mockImplementation(async cmd=>cmd==='managed_browser_configure'?{enabled:true,epoch:2,mode:'background'}:{state:'existing'})
  expect(await sendCompanionTurn('三层',options)).toContain('已有预约')
})
it('prevents a bad or rejected model decision from dispatching a local file action',async()=>{
  for(const reply of [route({...transfer,device:'新平板'}),route({...transfer,device:'我'}),route({...transfer,folder:'其他'}),
    route({...transfer,path:'D:/secret'}),{type:'tool_call',call:{name:'device.run'}},{type:'text',text:'invalid'}]){
    generate.mockResolvedValueOnce(reply)
    await sendCompanionTurn('把家教文件夹里的数学-3发到我手机上',options)
  }
  expect(search).not.toHaveBeenCalled()
  expect(client.tick).not.toHaveBeenCalled()
  expect(permission).not.toHaveBeenCalled()
})
it('binds local arguments to the actual turn only',()=>{
  for(const prompt of ['不要'+text,'如果'+text,'举例'+text])expect(validateIntent(transfer,prompt,definitions)).toBeUndefined()
  expect(validateIntent({...transfer,query:'..'},text+'..',definitions)).toBeUndefined()
  expect(validateIntent({...transfer,device:'我的'},text,definitions)).toBeUndefined()
  expect(validateIntent({mode:'count',subject:'练习',prefix:'物理',documents:true},'练习目录内物理开头的卷子有几份',definitions)).toMatchObject({mode:'count'})
})
it('stops before listing devices on privacy refusal or transport failure',async()=>{
  useLibraryStore.getState().data.settings.trust.outboundReviewMode='strict'
  await expect(sendCompanionTurn(text,{...options,requestPrivacyReview:async()=>false})).rejects.toThrow('取消')
  expect(generate).not.toHaveBeenCalled()
  generate.mockRejectedValueOnce(Error('offline'))
  expect(await sendCompanionTurn('把家教文件夹里的数学-3发到我手机上',{...options,requestPrivacyReview:async()=>true})).toContain('未能识别')
  expect(client.tick).not.toHaveBeenCalled()
})

it.each([true,false])('accepts the exact unwrapped DeepSeek decision and rejects conflicting fields (site routing %s)',async semantic=>{
  useLibraryStore.getState().data.companion.browser!.semanticRouting=semantic
  const raw='{"mode":"transfer","device":"手机","query":"数学-3","folder":"家教"}'
  for(const extra of [{path:'D:/secret'},{route:{mode:'chat'}},{site:1}]) {
    generate.mockResolvedValueOnce({type:'text',text:JSON.stringify({...transfer,...extra})})
    await sendCompanionTurn(text,options)
  }
  expect(client.tick).not.toHaveBeenCalled()
  generate.mockResolvedValueOnce({type:'text',text:raw})
  expect(await sendCompanionTurn(text,options)).toContain('未确认发送')
  expect(permission).toHaveBeenCalledOnce()
})
it.each([true,false])('distinguishes an unusable response from a model service error (site routing %s)',async semantic=>{
  useLibraryStore.getState().data.companion.browser!.semanticRouting=semantic
  generate.mockResolvedValueOnce({type:'text',text:'not JSON'})
  expect(await sendCompanionTurn(text,options)).toContain('模型回复中缺少')
  generate.mockRejectedValueOnce(Error('MODEL_HTTP_ERROR:401:sensitive'))
  expect(await sendCompanionTurn(text,options)).toContain('检查模型密钥')
  expect(client.tick).not.toHaveBeenCalled()
})

it('locates a file without any peer, content read or follow-up model request',async()=>{
  active.mockReturnValue(undefined)
  generate.mockResolvedValueOnce(route({mode:'file_lookup',query:'数学-3',folder:'家教'}))
  expect(await sendCompanionTurn('帮我找家教文件夹里的数学-3',options)).toContain('D:/家教/数学-3.docx')
  expect(search).toHaveBeenCalledWith('数学-3',expect.any(Function),'家教')
  expect(generate).toHaveBeenCalledOnce()
  expect(read).not.toHaveBeenCalled()
  expect(client.offer).not.toHaveBeenCalled()
})

it('treats model-grounded filenames as data without weakening refusal or transfer checks',()=>{
  const query='翻译目录.docx'
  const lookup={mode:'file_lookup',query}
  expect(validateIntent(lookup,'帮我找'+query,definitions)).toEqual(lookup)
  expect(validateIntent(lookup,'不用找'+query,definitions)).toBeUndefined()
  expect(validateIntent(lookup,'查找家教文件夹里的'+query,definitions)).toBeUndefined()
  expect(validateIntent(lookup,'请翻译'+query,definitions)).toBeUndefined()
  expect(validateIntent({mode:'transfer',device:'手机',query},'不要发送'+query+'到手机',definitions)).toBeUndefined()
})

it('does not consume a candidate on chat and never sends the filename to routing',async()=>{
  search.mockResolvedValue({hits:[entry('数学-3.docx'),entry('数学-3-解析.pdf')],complete:true})
  generate.mockResolvedValueOnce(route(transfer)).mockResolvedValueOnce(route({mode:'chat'}))
    .mockResolvedValueOnce({type:'text',text:'你好。'}).mockResolvedValueOnce(route({mode:'continue',task:'transfer'}))
  await sendCompanionTurn(text,options)
  expect(await sendCompanionTurn('第一个',options)).toContain('你好')
  expect(permission).not.toHaveBeenCalled()
  expect(await sendCompanionTurn('数学-3-解析.pdf',options)).toContain('未确认发送')
  expect(JSON.stringify(generate.mock.calls[3][0])).not.toMatch(/数学-3|LOCAL-PHONE|LOCAL-KEY/)
  expect(permission.mock.calls[0][0].call.arguments.path).toContain('解析.pdf')
})

it.each([
  ['两份之中我要的是第二份，麻烦了',2,true],
  ['两份之中我要的是第二份，麻烦了',1,false],
  ['不要第二份',2,false],
  ['第一个或第二个',1,false],
  ['第二十份',2,false],
] as const)('checks each displayed choice locally %s %i',async(message,choice,allowed)=>{
  search.mockResolvedValue({hits:[entry('数学-3.docx'),entry('数学-3-解析.pdf')],complete:true})
  generate.mockResolvedValueOnce(route(transfer)).mockResolvedValueOnce(route({mode:'continue',task:'transfer',choice}))
  expect(await sendCompanionTurn(text,options)).toContain('哪份文件')
  await sendCompanionTurn(message,options)
  expect(permission).toHaveBeenCalledTimes(allowed?1:0)
  if(allowed)expect(permission.mock.calls[0][0].call.arguments.path).toContain('解析.pdf')
  expect(read).not.toHaveBeenCalled()
  expect(client.offer).not.toHaveBeenCalled()
})
it('allows literal file titles while retaining refusal checks',()=>{
  const query='翻译目录.docx'
  const plan={mode:'transfer',device:'手机',query}
  expect(validateIntent(plan,'发到手机的是'+query,definitions)).toMatchObject({mode:'transfer'})
  expect(validateIntent(plan,'不要发到手机的是'+query,definitions)).toBeUndefined()
})

it.each([
  ['打开手机上的bilibili','open_app','bilibili'],
  ['帮我在手机上打开哔哩哔哩','open_app','哔哩哔哩'],
  ['把手机下载文件夹里的第一个文件传过来','request_file','把手机下载文件夹里的第一个文件传过来'],
  ['从手机的“下载”里取第一个文件传过来','request_file','从手机的“下载”里取第一个文件传过来'],
])('binds the actual paired phone and goal after tool routing for %s',async(message,action,goal)=>{
  const sendTaskAndWait=vi.fn(async()=>({task:{route:{id:'request'},payload:{type:'task',action},
    phase:action==='open_app'?'submitted':'waiting',answer:'设备已接到请求'}}))
  const peer=(name:string)=>({...phone(name),identity:{platform:'android',actions:['request_file','open_app']}})
  active.mockReturnValue({...client,sendTaskAndWait,getSnapshot:()=>({online:true,peers:[peer('mobile'),peer('Pad')]})})
  generate.mockResolvedValueOnce(route({mode:'act',tools:['device.run']}))
  const reply=await sendCompanionTurn(message,options)
  expect(reply).toContain(action==='open_app'?'设备已接到请求':'确认回传')
  expect(reply).not.toContain('选择文件')
  expect(sendTaskAndWait).toHaveBeenCalledExactlyOnceWith('mobile',{action,goal},expect.anything())
  expect(generate).toHaveBeenCalledTimes(1)
  expect(search).not.toHaveBeenCalled()
})

it('uses the same receipt when the model chose a phone request without direct binding',async()=>{
  const sendTaskAndWait=vi.fn(async()=>({task:{route:{id:'request'},payload:{type:'task',action:'request_file'},phase:'waiting'}}))
  active.mockReturnValue({...client,sendTaskAndWait,getSnapshot:()=>({online:true,peers:[
    {...phone('手机'),identity:{platform:'android',actions:['request_file']}},
  ]})})
  generate.mockResolvedValueOnce(route({mode:'act',tools:['device.run']}))
    .mockResolvedValueOnce({type:'tool_call',call:{id:'remote-request',name:'device.run',arguments:{device:'手机',action:'request_file',goal:'刚下载的文档'}}})
  const reply=await sendCompanionTurn('刚下载的文档，能从手机那边给我拿过来吗？',options)
  expect(reply).toContain('确认回传')
  expect(sendTaskAndWait).toHaveBeenCalledTimes(1)
  expect(generate).toHaveBeenCalledTimes(2)
})
it('does not stream a raw presentation envelope in the no-tool chat lane',async()=>{
  const value='{"version":1,"blocks":[{"type":"paragraph","text":"请到手机上确认。"}]}'
  const onTextDelta=vi.fn()
  generate.mockResolvedValueOnce(route({mode:'chat'}))
    .mockImplementationOnce(async(_input,{onTextDelta:stream})=>{
      stream?.('{')
      stream?.(value.slice(1))
      return {type:'text',text:value}
    })
  expect(await sendCompanionTurn('说句话', {...options,onTextDelta})).toBe('请到手机上确认。')
  expect(onTextDelta.mock.calls.flat().join('')).not.toContain('blocks')
})

it('repairs a redundant device question before dispatch and requires a valid model decision',async()=>{
  const sendTaskAndWait=vi.fn(async()=>({task:{route:{id:'open'},payload:{type:'task',action:'open_app'},phase:'submitted',answer:'交给 Android 打开'}}))
  active.mockReturnValue({...client,sendTaskAndWait,getSnapshot:()=>({online:true,peers:[
    {...phone('手机'),identity:{platform:'android',actions:['open_app']}},
  ]})})
  generate.mockResolvedValueOnce(route({mode:'clarify',missing:'device'}))
    .mockResolvedValueOnce(route({mode:'act',tools:['device.run']}))
  expect(await sendCompanionTurn('打开手机上的bilibili',options)).toContain('交给 Android')
  expect(sendTaskAndWait).toHaveBeenCalledTimes(1)
  generate.mockResolvedValueOnce(route({mode:'clarify',missing:'target'})).mockResolvedValueOnce({type:'text',text:'invalid'})
  await sendCompanionTurn('打开手机上的bilibili',options)
  generate.mockRejectedValueOnce(Error('model unavailable'))
  await sendCompanionTurn('打开手机上的bilibili',options)
  expect(sendTaskAndWait).toHaveBeenCalledTimes(1)
})
it('reuses the application when the next turn only supplies the missing device',async()=>{
  const sendTaskAndWait=vi.fn(async()=>({task:{route:{id:'request'},payload:{type:'task',action:'open_app'},phase:'submitted',answer:'交给 Android'}}))
  active.mockReturnValue({...client,sendTaskAndWait,getSnapshot:()=>({online:true,peers:[
    {...phone('手机'),identity:{platform:'android',actions:['open_app']}},
  ]})})
  generate.mockResolvedValueOnce(route({mode:'clarify',missing:'device'}))
    .mockResolvedValueOnce(route({mode:'act',tools:['device.run']}))
  expect(await sendCompanionTurn('在另一台设备上打开bilibili',options)).toContain('bilibili')
  expect(sendTaskAndWait).not.toHaveBeenCalled()
  expect(await sendCompanionTurn('手机',options)).toContain('交给 Android')
  expect(sendTaskAndWait).toHaveBeenCalledExactlyOnceWith('手机',{action:'open_app',goal:'bilibili'},expect.anything())
})

it('dispatches the same explicit app command in two separate turns with distinct receipts',async()=>{
  const sendTaskAndWait=vi.fn().mockImplementationOnce(async()=>({task:{route:{id:'one'},payload:{type:'task',action:'open_app'},phase:'submitted',answer:'已交给系统'}}))
    .mockImplementationOnce(async()=>({task:{route:{id:'two'},payload:{type:'task',action:'open_app'},phase:'waiting',answer:'请点手机上的通知继续。'}}))
  active.mockReturnValue({...client,sendTaskAndWait,getSnapshot:()=>({online:true,peers:[
    {...phone('我的安卓设备'),identity:{platform:'android',actions:['open_app']}},
  ]})})
  const message='打开手机上的bilibili'
  for (const receipt of ['已交给系统','请点手机上的通知继续']) {
    generate.mockResolvedValueOnce(route({mode:'act',tools:['device.run']}))
    expect(await sendCompanionTurn(message,options)).toContain(receipt)
  }
  expect(sendTaskAndWait).toHaveBeenCalledTimes(2)
})

function pairedAssistant() {
  const sendTaskAndWait=vi.fn(async()=>({task:{route:{id:'play'},payload:{type:'task',action:'assist'},phase:'submitted',answer:'已交给应用'}}))
  const peer={...phone('随身设备'),identity:{platform:'android',actions:['open_app','assist'],publicKey:'original'}}
  active.mockReturnValue({...client,sendTaskAndWait,getSnapshot:()=>({online:true,peers:[peer,phone('平板')]})})
  return {sendTaskAndWait,peer}
}
const runDevice=route({mode:'act',tools:['device.run']})
it.each([
  ['打开手机的QQ音乐播放歌曲',{mode:'clarify',missing:'target'}],
  ['打开手机上的QQ音乐播放稻香',{mode:'plan'}],
  ['请帮我在手机的其他App里搜索北京天气！',{mode:'read',tools:['web.search']}],
])('hands off the whole app operation once after model repair and explicit approval for %s',async(message,wrong)=>{
  const {sendTaskAndWait}=pairedAssistant()
  generate.mockResolvedValueOnce(route(wrong)).mockResolvedValueOnce(runDevice)
  permission.mockResolvedValueOnce(true)
  const answer=await sendCompanionTurn('小鱼，'+message,options)
  expect(answer).toContain('已提交，尚未核实结果')
  expect(answer).toContain('已交给应用')
  expect(generate).toHaveBeenCalledTimes(2)
  expect(permission).toHaveBeenCalledOnce()
  expect(describeAgentPermission(permission.mock.calls[0][0])).toMatchObject({subject:expect.stringContaining('随身设备'),detail:message})
  expect(sendTaskAndWait).toHaveBeenCalledExactlyOnceWith('随身设备',{action:'assist',goal:message,confirmedBySender:true},expect.anything())
})
it('does not downgrade a rejected, ambiguous or stale assist to a simple launch',async()=>{
  const {sendTaskAndWait,peer}=pairedAssistant()
  const message='打开手机的QQ音乐播放歌曲'
  generate.mockResolvedValue(runDevice)
  expect(await sendCompanionTurn(message,options)).toContain('取消')
  permission.mockImplementationOnce(()=>{peer.identity.publicKey='new';return Promise.resolve(true)})
  expect(await sendCompanionTurn(message,options)).toContain('目标设备或任务已变化')
  generate.mockResolvedValueOnce(route({mode:'plan'})).mockResolvedValueOnce(route({mode:'read',tools:['web.search']}))
  expect(await sendCompanionTurn(message,options)).toContain('尚未派发')
  generate.mockRejectedValueOnce(Error('offline'))
  expect(await sendCompanionTurn(message,options)).toContain('尚未执行')
  expect(permission).toHaveBeenCalledTimes(2)
  expect(sendTaskAndWait).not.toHaveBeenCalled()
})
it('rejects an assist written by the model before any confirmation',async()=>{
  const {sendTaskAndWait}=pairedAssistant()
  generate.mockResolvedValueOnce(runDevice).mockResolvedValueOnce({type:'tool_call',call:{
    id:'forged',name:'device.run',arguments:{device:'手机',action:'assist',goal:'发送资料'}}})
  expect(await sendCompanionTurn('看一下手机的状态',options)).toContain('与本轮原话不符')
  expect(permission).not.toHaveBeenCalled()
  expect(sendTaskAndWait).not.toHaveBeenCalled()
})
it('does not dispatch or ask for approval when the phone only advertises launch',async()=>{
  const {sendTaskAndWait,peer}=pairedAssistant()
  peer.identity.actions=['open_app']
  generate.mockResolvedValueOnce(runDevice)
  expect(await sendCompanionTurn('打开手机的QQ音乐播放歌曲',options)).toContain('尚未开启小鱼代办')
  expect(permission).not.toHaveBeenCalled()
  expect(sendTaskAndWait).not.toHaveBeenCalled()
})
