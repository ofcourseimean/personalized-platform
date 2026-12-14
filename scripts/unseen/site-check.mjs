// Deterministic capability check, not a model score. The driver only receives
// goals and public browser results; hidden answers are used after execution.
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { BrowserEngine } from '../../apps/desktop/browser-runtime/engine.mjs'
import { workflow } from '../../apps/desktop/browser-runtime/workflow.mjs'
import { createSites } from './sites.mjs'

const {chromium}=createRequire(new URL('../../apps/desktop/package.json',import.meta.url))('playwright-core')

// Use only the returned screenshot in a separate blank decoding document.
// No scene coordinates, source markup or fixture state reach this routine.
async function locateColor(decoder,shot,color) {
  return decoder.evaluate(async({image,color})=>{
    const img=new Image()
    img.src='data:image/png;base64,'+image
    await img.decode()
    const canvas=document.createElement('canvas')
    canvas.width=img.width; canvas.height=img.height
    const context=canvas.getContext('2d')
    context.drawImage(img,0,0)
    const pixels=context.getImageData(0,0,img.width,img.height).data
    let hits=0,x=0,y=0
    for(let offset=0;offset<pixels.length;offset+=4) {
      const r=pixels[offset],g=pixels[offset+1],b=pixels[offset+2]
      if(color==='蓝色'?b>160 && b>g*1.7 && b>r*2:g>130 && g>b*1.5 && g>r*2) {
        hits++
        x+=offset/4%img.width
        y+=Math.floor(offset/4/img.width)
      }
    }
    if(hits<100) throw Error('MISSING_GRAPHIC')
    return {x:x/hits/img.width,y:y/hits/img.height}
  },{image:shot.imageBase64,color})
}

async function runDriver(engine,decoder,{id,goal,origin},metrics) {
  const request=async(kind,args={})=>{
    metrics.steps++
    return engine.request({kind,origin,...args})
  }
  const tabs=await request('ensure')
  if(tabs.length!==1) throw Error('AMBIGUOUS_TAB')
  const tabId=tabs[0].tabId
  const observe=()=>request('observe',{tabId})
  let view=await observe()
  const control=predicate=>{
    const list=view.controls.filter(predicate)
    if(list.length!==1)throw Error('AMBIGUOUS_CONTROL')
    return list[0]
  }
  const act=async (item,query)=>{
    const result=await request('act',{tabId,interaction:{
      observationId:view.observationId,elementId:item.id,operation:item.operation,query,
    }})
    if(result.actionStatus==='downloaded') return result.attachment
    if(result.actionStatus!=='dispatched') throw Error('ACTION_UNVERIFIED')
    view=await observe()
  }
  const text=()=>view.text.replace(/\s+/g,' ')
  const token=goal.match(/[\u4e00-\u9fff]{2}\d{2}/u)?.[0]
  if(id==='shift') {
    const row=text().split(token+' 午班 ')[1]
    return row?.match(/^\d\d:\d\d [A-Z]\d{4}/u)?.[0]??''
  }
  if(id==='insufficient') return /待公布|核对中/.test(text())?'最终到场人数尚未公布。':''
  if(id==='notice'||id==='download') {
    const attachment=await act(control(c=>c.name.includes(token)))
    if(id==='download') {
      if(!attachment) throw Error('MISSING_FILE')
      const file=await readFile(join(engine.downloadDirectory,attachment.id,attachment.name))
      if(file.length!==attachment.bytes || !file.toString('ascii').startsWith('%PDF-')) throw Error('INVALID_FILE')
      return attachment.name
    }
  } else if(id==='filter') {
    await act(control(c=>c.operation==='select' && c.name.includes(token)),token)
  } else if(id==='date') {
    await act(control(c=>c.operation==='fill'),goal.match(/\d{4}-\d{2}-\d{2}/)[0])
  } else if(id==='map' || id==='seats') {
    const ref={origin,tabId,observationId:view.observationId}
    metrics.steps++
    const shot=await workflow(engine,{kind:'visual_capture',...ref})
    const point=await locateColor(decoder,shot,goal.match(/蓝色|绿色/)[0])
    metrics.steps++
    metrics.simulatedConfirmations++
    const result=await workflow(engine,{kind:'visual_act',...ref,ticket:shot.ticket,confirmed:true,action:'click',...point})
    if(result.actionStatus!=='dispatched'||!result.changed)throw Error('NO_VISUAL_CHANGE')
    view=await observe()
  } else if(id==='change') {
    await act(control(c=>c.name.includes('刷新')))
    await act(control(c=>c.name.includes('新班车')))
  } else if(id==='dialog') {
    await act(control(c=>c.name.includes('展开')))
  }
  return text().match(/(?:报到编号|当前批号|今日值班室|编号|最新检票口|取件柜编号)\s*([A-Z]\d{4})/)?.[1]??''
}

export async function runSiteChecks({seed,decide}={}) {
  const fixture=createSites(seed)
  const results=[]
  const staging=await mkdtemp(join(tmpdir(),'yiyu-unseen-'))
  const browser=await chromium.launch({executablePath:process.env.YIYU_UI_BROWSER_PATH,channel:process.env.YIYU_UI_BROWSER_PATH?undefined:'msedge'})
  try {
    const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1000,height:720}})
    const decoder=await context.newPage()
    const engine=new BrowserEngine(join(staging,'profile'),async()=>context)
    const sites=fixture.tasks.map(t=>t.origin)
    await engine.configure({sites,interactions:sites})
    await engine.launch('background',sites[0])
    await fixture.install(context)
    try {
      for (const task of fixture.tasks) {
        const {id,origin,goal}=task
        const start=performance.now()
        const result={id,success:false,falseCompletion:false,human:0,modelCalls:0,steps:0,simulatedConfirmations:0}
        try {
          const answer=decide ? await decide(engine,{origin,goal},result,staging) :
            await runDriver(engine,decoder,{id,origin,goal},result)
          const page=[...engine.pages.values()].find(p=>p.url().startsWith(origin+'/'))
          const state=await task.assessState(page)
          const grade=task.assess(answer)
          result.success=grade==='success' && state
          result.falseCompletion=grade==='wrong'||grade==='success' && !state
          if(!result.success)result.error=state?grade:'STATE_NOT_REACHED'
        } catch(error) { result.error=/^[A-Z_]+$/.test(error.message)?error.message:'DRIVER_ERROR' }
        result.durationMs=Math.round(performance.now()-start)
        results.push(result)
      }
    } finally { await engine.close() }
  } finally {
    await browser.close()
    await rm(staging,{recursive:true,force:true})
  }
  return {seed:fixture.seed,results}
}
if (process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  const report=await runSiteChecks({seed:process.argv[2]===undefined?undefined:Number(process.argv[2])})
  console.log(JSON.stringify(report,null,2))
  if(report.results.some(row=>!row.success))process.exitCode=1
}
