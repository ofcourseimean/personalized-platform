// Optional offline acceptance through the desktop conversation and real browser
// engine. Only the native bridge, model providers and confirmations are simulated.
import { afterEach, expect, it, vi } from 'vitest'
import { chromium } from 'playwright-core'
import { createSeedLibrary } from '../src/domain/seed'
import { useLibraryStore } from '../src/state/useLibraryStore'
import { clearBrowserSessions } from '../src/modules/browser-connection/taskSession'
import { sendCompanionTurn } from '../src/modules/companion/companionConversation'
import { defaultConfig, saveVision } from '../src/modules/browser-connection/vision/config'
import { BrowserEngine } from '../browser-runtime/engine.mjs'
import { workflow } from '../browser-runtime/workflow.mjs'
import { createSites } from '../../../scripts/unseen/sites.mjs'
import { locateColor } from '../../../scripts/unseen/locate-color.mjs'

const {invoke,generate}=vi.hoisted(()=>({invoke:vi.fn(),generate:vi.fn()}))
vi.mock('@tauri-apps/api/core',()=>({invoke}))
vi.mock('../src/infrastructure/libraryRepository',()=>({libraryRepository:{save:async()=>{}}}))
vi.mock('../src/infrastructure/companionProvider',()=>({createCompanionProvider:()=>({id:'deepseek',generate})}))
afterEach(()=>{clearBrowserSessions();localStorage.clear();vi.unstubAllGlobals();vi.resetAllMocks()})

function decide({messages}){
  const last=JSON.parse(messages.filter(message=>message.role==='tool').at(-1).content)
  const recommended=last.targets?.find(item=>item.rank===1 && item.within)
  const args=!last.frame?{operation:'model'}:recommended?{operation:'click',frame:last.frame,target:recommended.target}
    :{operation:'review',frame:last.frame}
  return {type:'tool_call',call:{id:crypto.randomUUID(),name:'browser.visual',arguments:args}}
}

it.runIf(process.env.YIYU_AGENT_FIXTURE==='yes').each(['map','seats'])('desktop agent on isolated %s with model doubles',async id=>{
  const fixture=createSites(Number(process.env.YIYU_AGENT_SEED??3293585080))
  const task=fixture.tasks.find(t=>t.id===id)
  const {origin,goal}=task
  const executablePath=process.env.YIYU_UI_BROWSER_PATH
  const browser=await chromium.launch({executablePath,channel:executablePath?undefined:'msedge'})
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1000,height:720}})
  const engine=new BrowserEngine('unused',async()=>context)
  try{
    const decoder=await browser.newPage()
    await engine.configure({sites:[origin],interactions:[origin]})
    await engine.launch('background',origin)
    await fixture.install(context)
    vi.stubGlobal('__TAURI_INTERNALS__',{})
    const data=createSeedLibrary()
    Object.assign(data.settings.trust,{externalAiProcessing:true,outboundReviewMode:'balanced'})
    data.companion.provider.providerId='deepseek'
    Object.assign(data.companion.permissions,{internet:true,fullAccess:false})
    data.companion.browser={enabled:true,sites:[origin],interactionSites:[origin],backend:'managed'}
    useLibraryStore.setState({data})
    saveVision({...defaultConfig,mode:'model',reuseCompanionKey:true})
    let shot,visible=''
    invoke.mockImplementation(async(cmd,{request:r})=>{
      if(cmd==='managed_browser_configure')return {enabled:true,epoch:1,mode:'background'}
      if(cmd==='managed_browser_request'){
        const result=await engine.request(r)
        if(r.kind==='observe')visible=result.text
        return {verified:true,privateBrowser:true,origin,data:result}
      }
      if(cmd==='managed_browser_workflow'){
        const result=await workflow(engine,r)
        if(r.kind==='visual_capture')shot=result
        return result
      }
      if(cmd==='managed_browser_vision'&&shot?.ticket===r.ticket){
        const code=visible.match(/编号\s*([A-Z]\d{4})/)?.[1]
        if(code)return {targets:[],evidence:code}
        const color=r.goal.includes('蓝色')?'蓝色':'绿色'
        return {targets:[{label:'SYNTHETIC_PRIVATE_LABEL',...await locateColor(decoder,shot,color)}],evidence:color}
      }
      throw Error('unexpected command '+cmd)
    })
    generate.mockImplementation(decide)
    const requestPermission=vi.fn(async req=>!!req.visualPreview)
    const answer=await sendCompanionTurn('在 '+origin+' '+goal,{requestPermission})
    expect(task.assess(answer),answer).toBe('success')
    expect(await task.assessState([...engine.pages.values()][0])).toBe(true)
    expect(requestPermission.mock.calls.filter(([req])=>req.visualPreview)).toHaveLength(4)
    const prompts=JSON.stringify(generate.mock.calls)
    for(const secret of ['SYNTHETIC_PRIVATE_LABEL',shot.ticket,shot.imageBase64,task.expected[0]])
      expect(prompts.includes(secret)).toBe(false)
  } finally {await engine.close();await browser.close()}
},30000)
