import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import { VisualTurn } from './turn'
import { clearHints,hintCount,RouteHints } from './experience'
import { defaultConfig,loadVision,saveVision,validEndpoint } from './config'
import type { VisionInvoke } from './types'
import { AdaptiveTurn } from '../../companion/agent/adaptiveTurn'

const view={origin:'https://unfamiliar.example.org',tabId:3,observationId:'o1'}
const frame={ticket:'one-use',observationId:'o1',mime:'image/png',imageBase64:'FAKEPRIVATESCREEN',width:800,height:600,
  changed:false,masked:1,candidates:[{id:7,role:'canvas',name:'私人标题',x:.1,y:.2,width:.2,height:.2}]}
const analysis={targets:[{label:'私人定位',x:.35,y:.47},{label:'图上终点',x:.75,y:.7}],evidence:'内部数字 27'}
const config={...defaultConfig,mode:'model' as const,model:'vision-test',learn:true}
const call=(operation:string,args={})=>({id:crypto.randomUUID(),name:'browser.visual',arguments:{operation,...args}})
beforeEach(()=>{saveVision(config)})
afterEach(()=>{localStorage.clear()})
function setup(){
  const native=vi.fn(async(_view,request)=>request.kind==='visual_capture'?frame:request.kind==='analyze'?analysis:{actionStatus:'dispatched',changed:true})
  const ask=vi.fn(async()=>true)
  const turn=new VisualTurn('移动蓝色滑块',native as VisionInvoke,ask,()=>{})
  return {turn,ask,native}
}
it('sends only a reviewed frame, returns no private text, approves exact gesture once and forces a fresh read',async()=>{
  const {turn,ask,native}=setup()
  const clip={x:0,y:0,width:.8,height:.7}
  const result=await turn.run(view,call('model',{clip}))
  expect(native.mock.calls[0][1].clip).toEqual(clip)
  expect(result.data).toMatchObject({frame:1,canReview:true})
  expect(JSON.stringify(result)).not.toMatch(/私人|内部|FAKEPRIVATE|one-use|终点/)
  expect(ask).toHaveBeenCalledTimes(1)
  const drag=call('drag',{frame:1,target:1,to:2})
  expect((await turn.run(view,drag)).next?.name).toBe('browser.observe')
  expect(ask).toHaveBeenCalledTimes(2)
  expect(native.mock.calls[2][1]).toEqual({kind:'visual_act',action:'drag',confirmed:true,ticket:'one-use',x:.35,y:.47,toX:.75,toY:.7})
  expect((await turn.run(view,drag)).stop).toBeTruthy()
  expect(native).toHaveBeenCalledTimes(3)
})
it('denied outbound review or a changed setting never dispatches',async()=>{
  const {turn,ask,native}=setup()
  ask.mockResolvedValueOnce(false)
  expect((await turn.run(view,call('model'))).denied).toBe(true)
  ask.mockImplementationOnce(async()=>{saveVision(defaultConfig);return true})
  expect((await turn.run(view,call('model'))).stop).toBeTruthy()
  expect(native.mock.calls.map(c=>c[1].kind)).toEqual(['visual_capture','visual_capture'])
})
it('does not accept arbitrary pixels, stale targets, out-of-bounds crops, unconfirmed evidence or keys',async()=>{
  for(const action of [call('click',{frame:1,x:.2,y:.3}),call('click',{frame:2,target:1}),call('key',{key:'Enter',frame:1}),call('model',{clip:{x:.2,y:0,width:1,height:1}})]){
    const {turn,native}=setup()
    await turn.run(view,call('inspect'))
    expect((await turn.run(view,action)).stop).toBeTruthy()
    expect(native).toHaveBeenCalledTimes(1)
  }
  const {turn,ask}=setup()
  await turn.run(view,call('model'))
  ask.mockResolvedValueOnce(false)
  expect((await turn.run(view,call('review',{frame:1}))).verified).toBeUndefined()
})
it('local recognition uses no goal, destination or model, and unknown actions cannot be repeated',async()=>{
  saveVision({...config,mode:'local'})
  const {turn,native}=setup()
  expect(JSON.stringify(turn.tool(view)?.inputSchema)).not.toContain('model')
  native.mockResolvedValueOnce(frame).mockResolvedValueOnce({lines:[{text:'测试',x:.1,y:.3,width:.1,height:.2}]} as never)
  await turn.run(view,call('ocr'))
  expect(native.mock.calls[1][1]).toEqual({mode:'ocr',kind:'analyze',ticket:'one-use',confirmed:true})
  native.mockRejectedValueOnce(Error('unknown'))
  const click=call('click',{frame:1,target:1})
  expect((await turn.run(view,click)).uncertain).toBe(true)
  expect((await turn.run(view,click)).stop).toBeTruthy()
  expect(native).toHaveBeenCalledTimes(3)
})
it('persists only scoped non-executable approaches with expiration, clearing and opt-out',async()=>{
  const session=await RouteHints.open(view.origin,'page')
  session!.observe('model',true);session!.observe('click',true);session!.observe('ocr',false)
  session!.finish(true)
  expect(hintCount()).toBe(1)
  const hint=(await RouteHints.open(view.origin,'page'))!.instruction()!
  expect(hint).toContain('model')
  expect(hint).toContain('ocr')
  expect(hint).not.toContain('click')
  expect(JSON.stringify(localStorage)).not.toContain(view.origin)
  expect((await RouteHints.open(view.origin,'updates'))!.instruction()).toBeUndefined()
  expect((await RouteHints.open('https://other.example.org','page'))!.instruction()).toBeUndefined()
  vi.useFakeTimers()
  try{vi.advanceTimersByTime(31*86400000);expect(hintCount()).toBe(0)}finally{vi.useRealTimers()}
  clearHints();expect(hintCount()).toBe(0)
  saveVision(defaultConfig)
  expect(await RouteHints.open(view.origin,'page')).toBeUndefined()
})
it('defaults to disabled and restricts the exact service',()=>{
  localStorage.clear()
  expect(loadVision().mode).toBe('off')
  expect(validEndpoint('https://api.openai.com/v1/chat/completions')).toBe(true)
  for(const value of ['https://api.openai.com.example.org/v1/chat/completions','http://localhost:70000/v1/chat/completions','http://localhost:1234/v1/chat/completions?key=x'])expect(validEndpoint(value)).toBe(false)
})
it('compares views without disclosing private data and expires comparisons across stages',()=>{
  const turn=new AdaptiveTurn(undefined,[],true)
  const observe=(id:string)=>turn.observe({id,name:'browser.observe',arguments:view},{success:true,data:{verified:true,data:{observationId:id,text:'秘密'+id,controls:[]}}})
  observe('1');observe('2')
  const messages:import('../../companion/agent/types').AgentMessage[]=[]
  const diff={id:'d',name:'agent.request',arguments:{need:'diff'}}
  turn.respond(diff,[],messages)
  expect(messages[1].content).toContain('"content":true')
  expect(JSON.stringify(messages)).not.toContain('秘密')
  turn.resetPage(true);observe('3')
  expect(turn.respond(diff,[],messages).reply).toBeTruthy()
})
it('waits for changed controls with a bounded refresh budget and does not infer a successful task',()=>{
  const adaptive=new AdaptiveTurn(undefined,[],true)
  const observe=(name:string)=>adaptive.observe({id:name,name:'browser.observe',arguments:view},
    {success:true,data:{verified:true,data:{observationId:crypto.randomUUID(),controls:[{name,operation:'invoke'}]}}})
  observe('before')
  const req={id:'w',name:'agent.request',arguments:{need:'wait:controls'}}
  expect(adaptive.respond(req,[],[]).next?.name).toBe('browser.observe')
  observe('before')
  expect(adaptive.checkWait()?.next?.name).toBe('browser.observe')
  observe('after')
  expect(adaptive.checkWait()).toEqual({met:true})
  expect(adaptive.respond(req,[],[]).reply).toBeTruthy()
})
it('credits navigation only after observation, excludes raw labels and respects clearing during a task',async()=>{
  const {NavigationMemory}=await import('./navigationMemory')
  const hints=(await RouteHints.open(view.origin,'page'))!
  const memory=new NavigationMemory(hints)
  const observe=(state:string)=>memory.observe({name:'browser.observe',id:'1',arguments:view},{success:true,data:{verified:true,pageProgress:state,
    data:{observationId:'ob',controls:[{id:'C',name:'私人标签',region:'dialog',operation:'select'}]}}})
  observe('initial')
  memory.observe({name:'browser.act',id:'2',arguments:{elementId:'C',observationId:'ob',operation:'select'}},{success:true,data:{verified:true,data:{actionStatus:'dispatched'}}})
  hints.finish(true)
  expect(hintCount()).toBe(0)
  observe('changed')
  hints.finish(true)
  expect((await RouteHints.open(view.origin,'page'))?.instruction()).toContain('dialog/select')
  expect(JSON.stringify(localStorage)).not.toContain('私人标签')
  clearHints()
  hints.finish(true)
  expect(hintCount()).toBe(0)
})

it('exposes only ranked geometry, safe roles and an unambiguous enclosing control',async()=>{
  const {turn,native}=setup()
  native.mockResolvedValueOnce({...frame,candidates:[{...frame.candidates[0],role:'canvas',width:.5,height:.5}]})
  const result=await turn.run(view,call('model'))
  expect(result.data).toMatchObject({targets:[{rank:1,grid:[5,7],within:3},{rank:2},{role:'canvas'}]})
  expect(JSON.stringify(result.data)).not.toMatch(/私人|内部|FAKEPRIVATE|one-use|终点/)
})
it('requires a new approval after pointer movement changes a drawing and bounds retries',async()=>{
  const {turn,native,ask}=setup()
  for(const id of [1,2]){
    await turn.run(view,call('inspect'))
    native.mockResolvedValueOnce({actionStatus:'moved',changed:true})
    const result=await turn.run(view,call('click',{frame:id,target:1}))
    if(id===1)expect(result).toMatchObject({data:{requiresNewPreview:true,dispatched:false},next:{name:'browser.observe'}})
    else expect(result.stop).toContain('接手')
    expect((await turn.run(view,call('click',{frame:id,target:1}))).stop).toBeTruthy()
  }
  expect(ask).toHaveBeenCalledTimes(2)
})
it('only accepts a verified image receipt bound to the original ticket',async()=>{
  const {turn,native}=setup()
  await turn.run(view,call('model'))
  const result=await turn.run(view,call('review',{frame:1}))
  expect(native.mock.calls[2][1]).toEqual({kind:'visual_act',action:'review',confirmed:true,ticket:'one-use'})
  expect(result.verified).toBeUndefined()
  expect(result.stop).toBeTruthy()
})
