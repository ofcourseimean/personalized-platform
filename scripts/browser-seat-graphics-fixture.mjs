// No real service. Every request is intercepted and fulfilled locally or denied.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { workflow } from '../apps/desktop/browser-runtime/workflow.mjs'
const {chromium}=createRequire(new URL('../apps/desktop/package.json',import.meta.url))('playwright-core')
const browser=await chromium.launch({executablePath:process.env.YIYU_UI_BROWSER_PATH,channel:process.env.YIYU_UI_BROWSER_PATH?undefined:'msedge'})
const site='https://seat.lib.tsinghua.edu.cn'
const request={kind:'seats',venue:89,day:'2026-03-05',floor:2,seats:[],preferences:[]}
const entry='/home/web/seat/area/89', floor='/web/seat2/area/91/day/2026-3-5'
const map='/web/seat3?area=96&segment=42&day=2026-3-5&startTime=10:56&endTime=22:00'
let mode, confirmed=0, seatClicks=0
const header=name=>'退出登录 <span id="yuyuetime">2026-3-5</span><span id="libraryname">文科图书馆'+name+'</span>'

function drawing(first){
  const title=header(first?'':'-二层'), next=first?floor:map
  if(mode==='dom')return title+'<button onclick="location.href=\''+next+'\'">'+(first?'二楼':'C区')+' 空闲:11</button>'
  return title+`<div id="floor" style="width:400px;height:200px"><canvas width="400" height="200"></canvas></div>
  <script>
    let observe
    window.jQuery=()=>({on:(name,callback)=>{observe=callback}})
    const host=document.querySelector('#floor'),canvas=host.querySelector('canvas'),shapes=[]
    window.require=()=>({getInstance:id=>id==='zrender__2311'?{painter:{root:host},storage:{getShapeList:()=>shapes}}:undefined})
    setTimeout(()=>{
      const row={name:'${first?'二层':'C区'}',id:${first?91:96},isValid:1,point_x:20,point_y:20,point_x2:60,point_y2:20,point_x3:60,point_y3:80,point_x4:20,point_y4:80}
      observe(null,null,{type:'GET',url:'${mode==='foreign'?'https://invalid.example':''}/api.php/v3areas/${first?89:91}'},
        {status:1,data:{list:{areaInfo:{id:${first?89:91}},childArea:${mode==='ambiguous'?'[row,row]':'[row]'}}}})
      const text='${first?'空闲:11 总数:30':'C区 空座:9'}'
      canvas.getContext('2d').fillText(text,120,100)
      shapes.push({clickable:true,type:'polygon',style:{text,pointList:[[80,40],[240,40],[240,160],[80,160]]}})
      canvas.onclick=e=>{if(e.offsetX===160 && e.offsetY===100)location.href='${next}'}
    },${first?650:250})
  </script>`
}
function seats(){
  return header('-二楼-C区')+`<div class="current-book-time">预约时间：2026-3-5 10:56 - 22:00</div>
  <div class="floor-area"><ul></ul></div>
  <script>
  const hall=document.querySelector('ul')
  const seat=(id,no,status,area_name)=>{
    const el=document.createElement('li')
    el.style="background-color:green;width:40px;height:40px"
    el.className="seat"
    el.dataset.no=id
    el.dataset.data=JSON.stringify({id,no,status,area_name})
    el.onclick=()=>{
      clicked()
      const popup=document.createElement('div')
      popup.className="ui-dialog"
      popup.innerHTML='预约确认 2026-3-5 10:56 - 22:00 文科图书馆 - C区 - '+no+'号座位 <button>确定</button>'
      popup.querySelector('button').onclick=()=>{
        submit()
        popup.innerText='预约成功 2026-3-5 10:56:00 ~ 2026-3-5 22:00:00 '+no+' 号座位'
      }
      document.body.append(popup)
    }
    hall.append(el)
  }
  seat(100,'F2C001',0,'C区')
  seat(101,'F2C002',1,'B区')
  setTimeout(()=>seat(102,'F2C076',1,'C区'),550)
  </script>`
}
try {
  const context=await browser.newContext({serviceWorkers:'block'})
  await context.exposeFunction('clicked',()=>{seatClicks++})
  await context.exposeFunction('submit',()=>{confirmed++})
  await context.route('**/*',route=>{
    const url=new URL(route.request().url())
    if (url.origin!==site || mode==='blocked')return route.abort()
    const html=url.pathname===entry?drawing(true):url.pathname===floor?drawing(false):
      url.pathname+url.search===map?seats():undefined
    return html?route.fulfill({contentType:'text/html;charset=utf-8',body:'<!doctype html><body>'+html+'</body>'}):route.abort()
  })
  const engine={context,sites:[site],interactions:[site],mode:'background',launch:async()=>{}}
  for(mode of ['blocked','foreign','ambiguous','dom','stale','commit']) {
    const preview=await workflow(engine,request)
    if(mode==='foreign'){
      assert.deepEqual(preview,{state:'blocked',stage:'floor',reason:'unsupported'})
      continue
    }
    if(mode==='blocked'||mode==='ambiguous'){
      assert.deepEqual(preview,{state:'blocked',stage:mode==='blocked'?'entry':'floor',reason:mode==='blocked'?'open':'ambiguous'})
      continue
    }
    assert.equal(preview.state,'preview',JSON.stringify(preview))
    assert.equal(preview.available,1)
    assert.equal(preview.code,'F2C076')
    assert.equal(seatClicks,0)
    assert.equal(confirmed,0)
    if(mode==='dom'){await workflow(engine,{kind:'discard',ticket:preview.ticket});continue}
    if(mode==='stale')await engine.booking.page.locator('[data-no="102"]').evaluate(el=>{
      el.dataset.no=103
      el.dataset.data=JSON.stringify({...JSON.parse(el.dataset.data),id:103})
    })
    const commit=()=>workflow(engine,{kind:'reserve',ticket:preview.ticket,confirmed:true})
    assert.equal((await commit()).state,mode==='stale'?'stale':'verified')
    await assert.rejects(commit,/STALE/)
  }
  assert.equal(seatClicks,1)
  assert.equal(confirmed,1)
  console.log('BROWSER_SEAT_GRAPHICS_FIXTURE_OK')
} finally { await browser.close() }
