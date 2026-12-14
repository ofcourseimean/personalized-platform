import { pageReadiness } from '../apps/desktop/browser-runtime/page-readiness.mjs'
import { inspectLogin } from '../apps/desktop/browser-runtime/login-dom.mjs'
// Isolated synthetic pages only. No browser profile, network or external model.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { BrowserEngine } from '../apps/desktop/browser-runtime/engine.mjs'
import { workflow } from '../apps/desktop/browser-runtime/workflow.mjs'
const {chromium}=createRequire(new URL('../apps/desktop/package.json',import.meta.url))('playwright-core')
const browser=await chromium.launch({executablePath:process.env.YIYU_UI_BROWSER_PATH,channel:process.env.YIYU_UI_BROWSER_PATH?undefined:'msedge'})
const site='https://visual.example.org'
const context=await browser.newContext({serviceWorkers:'block',viewport:{width:800,height:600}})
const engine=new BrowserEngine('unused',async()=>context)
const html=`<!doctype html><style>*{margin:0}body{height:1200px}
canvas{position:absolute;left:100px;top:100px;background:#4285f4}
input{position:absolute;left:500px;top:100px;width:180px;height:60px}
button{width:110px;height:40px}iframe{position:absolute;left:520px;top:200px}</style>
<canvas width="300" height="200" aria-label="城市分布图"></canvas>
<input value="FAKE-PRIVATE-VALUE"><iframe srcdoc="PRIVATE FRAME"></iframe>
<button id="view" onclick="this.textContent='更新完毕'">查看详情</button>
<button id="remove" onclick="window.deleted=true">删除文件</button>
<script>
  const chart=document.querySelector('canvas')
  const counters={click:0,hover:0,drag:0}
  chart.onmouseenter=()=>counters.hover++
  chart.onclick=()=>{counters.click++;chart.style.background='#974'}
  chart.onpointermove=e=>{if(e.buttons)counters.drag++}
</script>`
try {
  await engine.configure({sites:[site],interactions:[site]})
  await engine.launch('background',site)
  engine.taskSite=site
  await context.route('**/*',route=>route.request().url()===site+'/'?
    route.fulfill({contentType:'text/html;charset=utf-8',body:html}):route.abort())
  const page=await engine.newTaskPage()
  await page.goto(site)
  const tabId=[...engine.pages].find(([,p])=>p===page)[0]
  const observe=async()=>{
    const {observationId}=await engine.request({kind:'observe',origin:site,tabId})
    return {origin:site,tabId,observationId}
  }
  const capture=(ref,clip)=>workflow(engine,{kind:'visual_capture',...ref,clip})
  const act=(ref,shot,action,args)=>workflow(engine,{kind:'visual_act',...ref,ticket:shot.ticket,confirmed:true,action,...args})
  const ref=await observe()
  await assert.rejects(()=>capture({...ref,origin:'https://other.example.org'}),/SITE_PERMISSION/)
  await assert.rejects(()=>capture({...ref,observationId:'other'}),/STALE/)
  await assert.rejects(()=>capture(ref,{x:0.5,y:0,width:1,height:1}),/ARGUMENT/)
  const initial=await capture(ref)
  assert.equal(initial.mime,'image/png')
  assert.ok(initial.structure.some(item=>item.role==='button'))
  assert.ok(initial.structure.every(item=>Object.keys(item).length===2&&Number.isInteger(item.depth)))
  assert.doesNotMatch(JSON.stringify(initial.structure),/PRIVATE|查看详情/)
  assert.equal(initial.width,800)
  assert.equal(initial.height,600)
  assert.ok(initial.masked>=2)
  assert.deepEqual(initial.candidates.map(item=>item.name),['查看详情','城市分布图'])
  const mask=await page.evaluate(async image=>{
    const img=new Image()
    img.src='data:image/png;base64,'+image
    await img.decode()
    const canvas=document.createElement('canvas')
    canvas.width=img.width;canvas.height=img.height
    const ctx=canvas.getContext('2d')
    ctx.drawImage(img,0,0)
    return [[540,130],[550,230]].map(([x,y])=>[...ctx.getImageData(x,y,1,1).data])
  },initial.imageBase64)
  assert.deepEqual(mask,[[37,49,69,255],[37,49,69,255]])
  await assert.rejects(()=>act(ref,initial,'click',{targetId:1,confirmed:false}),/ACTION_BLOCKED/)
  await assert.rejects(()=>act(ref,initial,'click',{targetId:1}),/STALE/)
  for(const action of [{action:'click',x:0.2,y:0.04},{action:'click',x:0.7,y:0.2},
    {action:'drag',x:0.3,y:0.3,toX:0.7,toY:0.2},{action:'key',key:'Enter'}]) {
    const shot=await capture(ref)
    await assert.rejects(()=>act(ref,shot,action.action,action),/ACTION_BLOCKED|ARGUMENT/)
  }
  assert.ok(!await page.evaluate(()=>window.deleted))
  const proof=await capture(ref)
  const observed=engine.observations.get(tabId)
  observed.created-=61000
  assert.deepEqual(await act(ref,proof,'review',{}),{actionStatus:'reviewed',changed:false})
  await assert.rejects(()=>act(ref,proof,'review',{}),/STALE/)
  await assert.rejects(()=>capture(ref),/STALE/)
  observed.created+=61000
  const expired=await capture(ref)
  const now=Date.now
  try {
    Date.now=()=>now()+121000
    await assert.rejects(()=>act(ref,expired,'review',{}),/STALE/)
  } finally { Date.now=now }
  const changed=await capture(ref)
  await page.evaluate(()=>chart.style.background='#0f0')
  await assert.rejects(()=>act(ref,changed,'review',{}),/STALE/)
  const original=await capture(ref)
  await page.evaluate(()=>chart.style.background='#f20')
  await assert.rejects(()=>act(ref,original,'click',{targetId:2}),/STALE/)
  const moved=await capture(ref)
  assert.equal(moved.changed,true)
  await page.evaluate(()=>scrollTo(0,40))
  await assert.rejects(()=>act(ref,moved,'click',{targetId:2}),/STALE/)
  await page.evaluate(()=>scrollTo(0,0))
  const covered=await capture(ref)
  await page.evaluate(()=>{
    const overlay=document.createElement('div')
    overlay.id='cover'
    overlay.style='position:absolute;inset:100px auto auto 100px;width:300px;height:200px;opacity:0'
    document.body.append(overlay)
  })
  await assert.rejects(()=>act(ref,covered,'click',{targetId:2}),/STALE/)
  await page.evaluate(()=>document.getElementById('cover').remove())
  await page.mouse.move(10,500)
  await page.evaluate(()=>{
    chart.addEventListener('pointermove',()=>{chart.style.background='#00f'},{once:true})
    chart.onmousedown=()=>window.pressed=true
  })
  const dynamic=await capture(ref)
  assert.deepEqual(await act(ref,dynamic,'click',{targetId:2}),{actionStatus:'moved',changed:true})
  assert.equal(await page.evaluate(()=>!!window.pressed),false)
  await assert.rejects(()=>act(ref,dynamic,'click',{targetId:2}),/STALE/)
  const renewed=await observe()
  const shot=await capture(renewed,{x:0.125,y:0.125,width:0.5,height:0.5})
  assert.equal(shot.width,400)
  assert.equal(shot.height,300)
  assert.equal(shot.candidates[0].role,'canvas')
  assert.deepEqual(await act(renewed,shot,'click',{x:0.25,y:0.5}),{actionStatus:'dispatched',changed:true})
  await assert.rejects(()=>act(renewed,shot,'click',{x:0.25,y:0.5}),/STALE/)
  await assert.rejects(()=>capture(ref),/STALE/)
  assert.equal(await page.evaluate(()=>counters.click),1)
  for(const action of [{action:'hover',targetId:1},{action:'drag',targetId:2,toX:0.4,toY:0.3},
      {action:'key',key:'Escape'},{action:'click',targetId:1}]) {
    const fresh=await observe()
    const preview=await capture(fresh)
    const result=await act(fresh,preview,action.action,action).catch(error=>{throw Error(action.action+': '+error.message)})
    assert.equal(result.actionStatus,'dispatched')
  }
  assert.ok(await page.evaluate(()=>counters.drag>0))
  assert.equal(await page.locator('#view').textContent(),'更新完毕')
  const before=await observe()
  // After changing its name the focused button is no longer a read control.
  const focused=await capture(before)
  await assert.rejects(()=>act(before,focused,'key',{key:'Escape'}),/ACTION_BLOCKED/)
  const revoked=await capture(before)
  engine.interactions=[]
  await assert.rejects(()=>act(before,revoked,'key',{key:'Escape'}),/SITE_PERMISSION/)
  await assert.rejects(()=>capture(before),/SITE_PERMISSION/)
  engine.interactions=[site]
  await page.evaluate(()=>document.body.innerHTML='<input type="password">')
  await assert.rejects(()=>capture(before),/ACTION_BLOCKED|STALE/)
  await page.setContent('<main>本月公告</main><aside><div aria-busy="true" role="progressbar">旧条目</div></aside>')
  assert.notEqual(await pageReadiness(page),null)
  const stable=await engine.request({kind:'observe',origin:site,tabId})
  assert.equal(stable.loading,false)
  assert.doesNotMatch(stable.text,/旧条目/)
  for(const html of ['<main aria-busy="true">旧条目</main>','<main>公告</main><dialog open aria-busy="true">旧条目</dialog>',
    '<main>公告<header><div aria-busy="true" role="progressbar">加载</div></header></main>']){
    await page.setContent(html)
    assert.equal(await pageReadiness(page),null)
  }
  for (const [fields,status] of [
    ['<input name="postalCode"><input name="product_code">','none'],
    ['<input name="postalCode" autocomplete="one-time-code">','needs_user'],
    ['<input name="productCode" placeholder="验证码">','needs_user'],
    ['<input name="securityCode">','needs_user'],
    ['<input type="password"><input name="zipCode">','needs_user'],
  ]) {
    await page.setContent(fields)
    assert.equal((await page.evaluate(inspectLogin)).status,status)
  }
  console.log('BROWSER_VISUAL_FIXTURE_OK')
} finally { await engine.close(); await browser.close() }
