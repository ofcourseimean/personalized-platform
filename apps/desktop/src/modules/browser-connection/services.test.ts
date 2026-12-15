import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../domain/seed'
import { useLibraryStore } from '../../state/useLibraryStore'
import { createBrowserServices } from './services'
import { browserConnectionEnabled,browserAccessEnabled } from './authority'
import { recordingDraft } from './recording/method'
import { prepareOperationTurn } from '../operation-memory/turn'
import { browserNativeError } from './nativeError'
const mock=vi.hoisted(()=>({native:vi.fn(),configure:vi.fn()}))
vi.mock('./managed/native',()=>({configureManagedBrowser:mock.configure,stopManagedBrowser:async()=>mock.native('managed_browser_cancel')}))
vi.mock('./native',()=>({browserNative:mock.native,configureBrowser:mock.configure}))
vi.mock('../../infrastructure/libraryRepository',()=>({libraryRepository:{save:vi.fn(async()=>{})}}))
beforeEach(()=>{
  vi.clearAllMocks();const data=createSeedLibrary();data.settings.trust.externalAiProcessing=true;data.companion.browser={enabled:true,sites:['https://example.com']};useLibraryStore.setState({data})
  mock.configure.mockResolvedValue({epoch:3});mock.native.mockResolvedValue({verified:true,data:{text:'PRIVATE-FIXTURE'}})
})
describe('live browser authority',()=>{
  it('runs a recorded method against its current goal, not negative safety prose or stale account data',async()=>{
    const origin='https://mail.example.com',data=useLibraryStore.getState().data
    data.companion.browser!.sites=[origin];data.companion.permissions.fullAccess=true
    const draft=recordingDraft({id:'b'.repeat(64),origin,tabId:7,phase:'review',events:['inbox','unread'],remainingSeconds:1},'查看我的邮箱未读')
    data.companion.operations=[{...draft,id:'fixture-method',revision:1,enabled:true,createdAt:'fixture',updatedAt:'fixture',runs:[]}]
    const turn=prepareOperationTurn({id:'fixture-method',revision:1,parameters:{}})
    expect(turn.message).toContain('不得');expect(turn.goal).toBe(draft.goal)
    const service=createBrowserServices(turn.goal)
    expect(service.browserTaskGoal).toMatchObject({objective:'mail',origins:[origin]})
    await service.browserRead!({kind:'tabs',origin})
    expect(mock.native.mock.calls[0][1].request).toEqual({kind:'tabs',origin,queryMode:'background'})
    data.companion.operations[0].enabled=false;expect(()=>turn.assertAllowed()).toThrow('已改变')
  })
  it('permits local connection without AI but never sends private query data while AI is off',async()=>{
    useLibraryStore.getState().data.settings.trust.externalAiProcessing=false
    expect(browserConnectionEnabled()).toBe(true);expect(browserAccessEnabled()).toBe(false)
    await expect(createBrowserServices('查看example.com').browserRead!({kind:'tabs',origin:'https://example.com'})).rejects.toThrow('未开启')
    expect(mock.configure).not.toHaveBeenCalled();expect(mock.native).not.toHaveBeenCalled()
  })
  it('binds automatic sanitized query sending to the current website/provider/privacy settings',()=>{
    const authorized=createBrowserServices('查看example.com网页')
    expect(()=>authorized.authorizeBrowserQueryEgress!()).not.toThrow()
    expect(()=>createBrowserServices('你好').authorizeBrowserQueryEgress!()).toThrow('没有自动')
    useLibraryStore.getState().setCompanionBrowser({confirmQueryEgress:true})
    expect(()=>authorized.authorizeBrowserQueryEgress!()).toThrow('已改变')
    expect(()=>createBrowserServices('查看example.com网页').authorizeBrowserQueryEgress!()).toThrow('没有自动')
  })
  it('only injects login for a per-site opt-in once per turn; model/native arguments cannot grant it',async()=>{
    const service=createBrowserServices('查看example.com网页')
    await service.browserRead!({kind:'page',origin:'https://example.com',tabId:7,cachedLogin:true})
    expect(mock.native.mock.calls[0][1].request.cachedLogin).toBeUndefined()
    useLibraryStore.getState().data.companion.browser!.cachedLoginSites=['https://example.com']
    const opted=createBrowserServices('查看example.com网页')
    mock.native.mockResolvedValueOnce({verified:true,data:{loginState:'continued'}})
    await opted.browserRead!({kind:'page',origin:'https://example.com',tabId:7})
    await opted.browserRead!({kind:'page',origin:'https://example.com',tabId:7})
    expect(mock.native.mock.calls.map(([,args])=>args?.request?.cachedLogin)).toEqual([undefined,true,undefined])
    expect(mock.configure).toHaveBeenCalledTimes(3)
  })
  it('revocation of login opt-in invalidates an in-flight page result',async()=>{
    useLibraryStore.getState().data.companion.browser!.cachedLoginSites=['https://example.com']
    const service=createBrowserServices('查看example.com网页')
    mock.native.mockImplementation(async()=>{useLibraryStore.getState().setCompanionBrowser({cachedLoginSites:[]});return {verified:true,data:{loginState:'continued',text:'PRIVATE-LATE'}}})
    await expect(service.browserRead!({kind:'page',origin:'https://example.com',tabId:7})).rejects.toThrow('已改变')
  })
  it('never exposes a settings-only local username/path through an agent status tool',async()=>{
    mock.configure.mockResolvedValueOnce({enabled:true,paired:true,online:true,sites:[],browserSites:[],epoch:3,extensionPath:'C:/Users/PRIVATE-USERNAME/AppData/extension',expectedVersion:'0.2.0'})
    const status=await createBrowserServices('查看example.com网页').browserStatus!()
    expect(status.epoch).toBe(3);expect(JSON.stringify(status)).not.toMatch(/PRIVATE-USERNAME|extensionPath/)
  })
  it('binds a unique email purpose and rejects live or another site at the actual service boundary',async()=>{
    const data=useLibraryStore.getState().data;data.companion.browser!.sites=['https://webmail.example.com','https://github.com']
    const service=createBrowserServices('查看一下我的邮箱里有新邮件吗')
    expect(service.browserTaskGoal?.origins).toEqual(['https://webmail.example.com'])
    await service.browserRead!({kind:'tabs',origin:'https://webmail.example.com'})
    const count=mock.native.mock.calls.length
    await expect(service.browserRead!({kind:'tabs',origin:'https://github.com'})).rejects.toThrow('没有明确')
    await expect(service.browserRead!({kind:'followed_live',origin:'https://live.bilibili.com'})).rejects.toThrow('没有明确')
    expect(mock.native.mock.calls).toHaveLength(count)
  })
  it('requires a current goal website, not merely a globally granted site',async()=>{
    await expect(createBrowserServices('你好').browserRead!({kind:'tabs',origin:'https://example.com'})).rejects.toThrow('没有明确')
    expect(mock.native).not.toHaveBeenCalled()
    await createBrowserServices('查看example.com网页').browserRead!({kind:'tabs',origin:'https://example.com'})
    expect(mock.native).toHaveBeenCalledWith('managed_browser_request',{request:{kind:'tabs',origin:'https://example.com',queryMode:'background'},expectedEpoch:3})
  })
  it('keeps queries in the background despite legacy preferences and model arguments',async()=>{
    await createBrowserServices('查看example.com').browserRead!({kind:'tabs',origin:'https://example.com',queryMode:'foreground'})
    expect(mock.native.mock.calls[0][1].request.queryMode).toBe('background')
    useLibraryStore.getState().setCompanionBrowser({foregroundQueries:true})
    await createBrowserServices('查看example.com').browserRead!({kind:'tabs',origin:'https://example.com',queryMode:'background'})
    expect(mock.native.mock.calls[1][1].request.queryMode).toBe('background')
  })
  it('discards late private text if provider or privacy changed',async()=>{
    mock.native.mockImplementation(async()=>{const data=useLibraryStore.getState().data;useLibraryStore.setState({data:{...data,settings:{...data.settings,trust:{...data.settings.trust,externalAiProcessing:false}}}});return {verified:true,data:{text:'PRIVATE-LATE'}}})
    await expect(createBrowserServices('查看example.com').browserRead!({kind:'tabs',origin:'https://example.com'})).rejects.toThrow('未开启')
  })
  it('stops native work on cancellation and ignores late results',async()=>{
    const controller=new AbortController();let release!:(value:unknown)=>void
    mock.native.mockImplementation(command=>command==='managed_browser_request'?new Promise(resolve=>{release=resolve}):Promise.resolve())
    const result=createBrowserServices('查看example.com',controller.signal).browserRead!({kind:'tabs',origin:'https://example.com'})
    await vi.waitFor(()=>expect(release).toBeTypeOf('function'));controller.abort();release({verified:true,data:{text:'PRIVATE-LATE'}})
    await expect(result).rejects.toThrow('已取消');expect(mock.native).toHaveBeenCalledWith('managed_browser_cancel')
  })
  it('recovers legacy stale receipts without replaying an action whose Edge response timed out', async () => {
    const origin = 'https://example.com'
    useLibraryStore.getState().data.companion.browser!.interactionSites = [origin]
    const read = { kind: 'observe' as const, origin, tabId: 7 }
    const page = {
      observationId: crypto.randomUUID(), url: origin + '/', text: '当前信息',
      controls: [{ id: crypto.randomUUID(), operation: 'invoke' }],
    }
    const view = { verified: true, data: page }
    mock.native.mockResolvedValue(view)
      .mockResolvedValueOnce(view)
      .mockResolvedValueOnce({ verified: true, data: { actionStatus: 'stale' } })
      .mockResolvedValueOnce(view)
      .mockRejectedValueOnce(browserNativeError('BROWSER_TIMEOUT:'))
    const service = createBrowserServices('查看 example.com 网页信息')
    const act = { ...read, kind: 'act' as const, interaction: {
      observationId: page.observationId, elementId: page.controls[0].id, operation: 'invoke' as const,
    } }
    await service.browserRead!(read)
    await expect(service.browserRead!(act)).rejects.toMatchObject({ browserCode: 'BROWSER_STALE' })
    await service.browserRead!(read)
    await expect(service.browserRead!(act)).rejects.toMatchObject({ browserCode: 'BROWSER_ACTION_UNKNOWN' })
    await service.browserRead!(read)
    await expect(service.browserRead!(act)).rejects.toMatchObject({ browserCode: 'BROWSER_ACTION_UNKNOWN' })
    expect(mock.native.mock.calls.map(([, args]) => args.request.kind)).toEqual(['observe', 'act', 'observe', 'act', 'observe'])
  })
  it('never reads after permission or browser toggle revocation',async()=>{
    const service=createBrowserServices('查看example.com'),data=useLibraryStore.getState().data
    useLibraryStore.setState({data:{...data,companion:{...data.companion,browser:{...data.companion.browser!,enabled:false}}}})
    await expect(service.browserRead!({kind:'tabs',origin:'https://example.com'})).rejects.toThrow('未开启');expect(mock.native).not.toHaveBeenCalled()
  })
  it('constructs a configured exact entry, not model-supplied URLs, and never opens unrelated sites',async()=>{
    useLibraryStore.getState().data.companion.browser!.profiles=[{origin:'https://example.com',role:'general',entryUrl:'https://example.com/notices'}]
    const service=createBrowserServices('查看example.com网站通知')
    await service.browserRead!({kind:'ensure',origin:'https://example.com',targetUrl:'https://evil.example.com/'})
    expect(mock.native.mock.calls[0][1].request.targetUrl).toBe('https://example.com/notices')
    await expect(service.browserRead!({kind:'ensure',origin:'https://evil.example.com'})).rejects.toThrow('没有明确')
  })
  it('rejects per-site action revocation and rereads evidence before final verification',async()=>{
    const companion=useLibraryStore.getState().data.companion;companion.browser!.interactionSites=['https://example.com']
    const id=crypto.randomUUID(),controlId=crypto.randomUUID(),page={observationId:id,text:'当前信息 2',url:'https://example.com/',title:'门户',loading:false,truncated:false,controls:[{id:controlId,operation:'invoke'}]}
    mock.native.mockResolvedValueOnce({verified:true,data:page}).mockResolvedValueOnce({verified:true,data:{...page,text:'当前信息 3',observationId:crypto.randomUUID()}})
    const service=createBrowserServices('查看example.com网站信息');await service.browserRead!({kind:'page',origin:'https://example.com',tabId:7})
    await expect(service.browserVerify!({origin:'https://example.com',tabId:7,observationId:id,quotes:['当前信息 2'],answer:'当前有2条信息。'})).rejects.toThrow('逐字')
    expect(mock.native.mock.calls[1][1].request.kind).toBe('observe')
    useLibraryStore.getState().setCompanionBrowser({interactionSites:[]})
    await expect(service.browserRead!({kind:'act',origin:'https://example.com',tabId:7,interaction:{observationId:id,elementId:controlId,operation:'invoke'}})).rejects.toThrow('已改变')
  })
  it('prioritizes the current explicit mailbox link over a saved entry and resolves a bare hostname',async()=>{
    const origin='https://mails.tsinghua.edu.cn',browser=useLibraryStore.getState().data.companion.browser!
    browser.sites=[origin];browser.profiles=[{origin,role:'mail',entryUrl:origin+'/old'}]
    await createBrowserServices(`查看我的邮箱 ${origin}/inbox`).browserRead!({kind:'ensure',origin})
    expect(mock.native.mock.calls[0][1].request.targetUrl).toBe(origin+'/inbox')
    delete browser.profiles
    await createBrowserServices('查看一下目前我的邮箱里有没有未读邮件 mails.tsinghua.edu.cn').browserRead!({kind:'ensure',origin})
    expect(mock.native.mock.calls[1][1].request.targetUrl).toBe(origin+'/')
  })
})

it('resumes a blocked sign-in at the authorized entry without carrying redirect details',async()=>{
  const site='https://example.com'
  const service=createBrowserServices('查看example.com网页')
  mock.native.mockRejectedValueOnce(browserNativeError('BROWSER_MANAGED_LOGIN:PRIVATE','managed_browser_request'))
  await expect(service.browserRead!({kind:'ensure',origin:site})).rejects.toMatchObject({browserCode:'BROWSER_MANAGED_LOGIN'})
  expect(service.browserHandoff!()).toMatchObject({origin:site,epoch:3,resumeTask:{objective:'page',origins:[site],intent:'read'}})
  expect(JSON.stringify(service.browserHandoff!())).not.toContain('PRIVATE')
})

it('retains an opted-in login through a plain landing page, then stops after the first login receipt', async () => {
  const origin = 'https://example.com'
  useLibraryStore.getState().data.companion.browser!.cachedLoginSites=[origin]
  const service = createBrowserServices('我邮箱有几封未读邮件?', undefined, {
    objective:'mail', origins:[origin], candidates:[origin], interactionAllowed:false,
  })
  mock.native.mockResolvedValueOnce({verified:true,data:{loading:true}})
    .mockResolvedValueOnce({verified:true,data:{loginState:'managed_pending'}})
  for (let n=0;n<3;n++) await service.browserRead!({kind:'observe',origin,tabId:1})
  expect(mock.native.mock.calls.map(([,args]) => args.request.cachedLogin)).toEqual([true,true,undefined])
  expect(service.browserHandoff!()).toMatchObject({origin,epoch:3,resumeTask:{objective:'mail',origins:[origin],intent:'read'}})
})

it('does not retry a login after a failed observation that might have dispatched it', async () => {
  const origin='https://example.com'
  useLibraryStore.getState().data.companion.browser!.cachedLoginSites=[origin]
  const service=createBrowserServices('查看example.com网页')
  mock.native.mockRejectedValueOnce(new Error('timed out'))
  await expect(service.browserRead!({kind:'observe',origin,tabId:1})).rejects.toThrow()
  await service.browserRead!({kind:'observe',origin,tabId:1})
  expect(mock.native.mock.calls.map(([,args]) => args.request.cachedLogin)).toEqual([true,undefined])
})

it.each([{downloadAllowed:true},{intent:'review_form' as const}])('does not replay a restricted action after login %#',async flags => {
  const origin='https://example.com'
  const service=createBrowserServices('需要登录的动作',undefined,{objective:'page',origins:[origin],candidates:[origin],...flags})
  mock.native.mockResolvedValueOnce({verified:true,data:{loginState:'managed_login'}})
  await service.browserRead!({kind:'observe',origin,tabId:1})
  expect(service.browserHandoff!()).toBeUndefined()
})
