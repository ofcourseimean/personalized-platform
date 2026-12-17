import { centerSample } from './seat-center-sample.mjs'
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
let mode, confirmed=0, seatClicks=0, reads=0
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
      popup.innerHTML='<button>×</button><div>预约确认</div><div>预约座位：文科图书馆 - C区 - '+no+'号座位</div>'+
        '<span id="count">23</span><button>取消</button><button id="confirm"><span>确定</span></button>'
      setInterval(()=>{const n=popup.querySelector('#count');if(n)n.textContent=Number(n.textContent)-1},1000)
      if('${mode}'==='changed')document.querySelector('.current-book-time').innerText='08:00 - 22:00'
      popup.querySelector('#confirm').onclick=()=>{
        submit()
        popup.innerText='请求已发送'
      }
      const shell=document.createElement('div');shell.setAttribute('role','dialog');shell.append(popup);document.body.append(shell)
    }
    hall.append(el)
  }
  seat(100,'F2C001',0,'C区')
  seat(101,'F2C002',1,'B区')
  setTimeout(()=>seat(102,'F2C076',1,'C区'),550)
  </script>`
}
// Keep the visible heading, renderer metadata, native seats, dialog and
// receipt aligned. No real identifiers or captured documents are used.
function variant(html) {
  if(mode==='full')return html.replace('空闲:11','空闲:0')
  if(!['named','annotated','twoActive','wrongArea'].includes(mode))return html
  const named=mode==='named'
  const name=named?'信息空间':'A区 【*部分座席配有扩展屏】'
  let page=html.replaceAll('C区',name).replaceAll('F2C',named?'F1B':'F2A')
    .replace('<div class="current-book-time">预约时间：2026-3-5 10:56 - 22:00</div>',
      '<a class="'+(mode==='twoActive'?'active':'')+'">3月4日 09:00-22:00</a>'+
      '<a class="active">3月5日 10:56-22:00</a><a hidden class="active">08:00-22:00</a>')
  if(named)page=page.replaceAll('二层','一层').replaceAll('二楼','一楼')
  if(mode==='wrongArea')page=page.replace("1,'"+name+"'", "1,'C区'")
  return page
}
try {
  const context=await browser.newContext({serviceWorkers:'block'})
  await context.exposeFunction('clicked',()=>{seatClicks++})
  await context.exposeFunction('submit',()=>{confirmed++})
  await context.route('**/*',route=>{
    const url=new URL(route.request().url())
    if (url.origin!==site || mode==='blocked')return route.abort()
    if(url.pathname==='/user/index/index/from/index'){
      reads++
      assert.equal(confirmed,['commit','named','annotated'].includes(mode)?1:0)
      return route.fulfill({contentType:'text/html;charset=utf-8',body:variant(centerSample(request.day,confirmed && reads>1?'success':'cancelled'))})
    }
    const html=url.pathname===entry?drawing(true):url.pathname===floor?drawing(false):
      url.pathname+url.search===map?seats():undefined
    return html?route.fulfill({contentType:'text/html;charset=utf-8',body:'<!doctype html><body>'+variant(html)+'</body>'}):route.abort()
  })
  const engine={context,sites:[site],interactions:[site],mode:'background',launch:async()=>{}}
  for(mode of ['blocked','foreign','ambiguous','dom','full','twoActive','wrongArea','named','annotated','stale','changed','commit']) {
    reads=0;seatClicks=0;confirmed=0
    const preview=await workflow(engine,mode==='named'?{...request,floor:1}:request)
    if(['full','twoActive','wrongArea'].includes(mode)){
      const expected=mode==='full'?{state:'blocked',stage:'floor',reason:'full'}:
        mode==='twoActive'?{state:'time'}:{state:'blocked',stage:'map',reason:'unsupported'}
      assert.deepEqual(preview,expected)
      assert.equal(seatClicks,0)
      assert.equal(confirmed,0)
      continue
    }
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
    assert.equal(preview.code,mode==='named'?'F1B076':mode==='annotated'?'F2A076':'F2C076')
    if(mode==='named')assert.equal(preview.areaName,'信息空间')
    assert.equal(seatClicks,0)
    assert.equal(confirmed,0)
    if(mode==='dom'){await workflow(engine,{kind:'discard',ticket:preview.ticket});continue}
    if(mode==='stale')await engine.booking.page.locator('[data-no="102"]').evaluate(el=>{
      el.dataset.no=103
      el.dataset.data=JSON.stringify({...JSON.parse(el.dataset.data),id:103})
    })
    const commit=()=>workflow(engine,{kind:'reserve',ticket:preview.ticket,confirmed:true})
    const result=await commit()
    assert.equal(result.state,mode==='stale'?'stale':mode==='changed'?'unknown':'verified',JSON.stringify(result))
    assert.equal(reads,mode==='stale'?0:2)
    if(mode==='changed'){
      assert.equal(result.stage,'changed')
      assert.equal(confirmed,0)
    }
    if(mode==='commit')assert.equal(result.source,'center')
    await assert.rejects(commit,/STALE/)
  }
  assert.equal(seatClicks,1)
  assert.equal(confirmed,1)
  console.log('BROWSER_SEAT_GRAPHICS_FIXTURE_OK')
} finally { await browser.close() }
