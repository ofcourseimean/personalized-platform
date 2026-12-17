import { centerSample } from './seat-center-sample.mjs'
// Always fulfil or abort requests in-memory. Never talk to a real account.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {workflow} from '../apps/desktop/browser-runtime/workflow.mjs'
import {observe,release} from '../apps/desktop/browser-runtime/observe.mjs'
import {seatMap} from '../apps/desktop/browser-runtime/seat-map.mjs'
const {chromium}=createRequire(new URL('../apps/desktop/package.json',import.meta.url))('playwright-core')
const browser=await chromium.launch({executablePath:process.env.YIYU_UI_BROWSER_PATH, channel:process.env.YIYU_UI_BROWSER_PATH?undefined:'msedge'})
try {
  const context=await browser.newContext({serviceWorkers:'block'})
  const site='https://seat.lib.tsinghua.edu.cn',day='2026-12-14',mail='https://mail.example.org'
  const time='10:56-22:00'
  let mode='preview',clicks=0
  await context.exposeFunction('notifyTest',()=>{clicks++})
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url())
    const business=day+' 文科图书馆 '
    const structured='<a href="/session/logout">离开工作区</a>'
    const header=mode==='alternate'?business+'个人中心 安全退出 ':
      mode==='unknown'?'<article>个人中心 安全退出 <a href="/logout">退出登录</a></article>'+
        '<div aria-hidden="true">我的中心 退出登录</div>'+business+'帮助文章中提到了退出登录 ':
      mode==='structured'?structured+business:
      mode==='hydrating'&&url.pathname.endsWith('/89')?business+
        '<button id="guest">登录</button><script>setTimeout(()=>guest.outerHTML='+JSON.stringify(structured)+',360)</script>':
      (mode==='challenge'?'<input name="captcha">':mode==='conflict'?'<button>登录</button>':'')+'我的中心 退出登录 '+business
    let page
    if(url.origin===mail) page='<aside><li class="unread">59 收件箱</li></aside><li class="unread"><span class="title">收件箱 (59)</span></li>'+
      '<table><tr style="display:none" class="unread"><td>隐藏</td></tr><tr><td class="sender"><span data-unread="true">未读标志</span>甲</td><td class="subject">通知</td><td><input value="private"></td></tr><tr><td>乙</td><td>另一封信</td></tr></table>'
    else if(url.origin!==site) return route.abort()
    else if(url.pathname==='/user/index/index/from/index')page=centerSample(day,mode)
    else if(mode==='loggedOut') page='登录'
    else if(mode==='selectedMap' && url.pathname.endsWith('/89'))page=header+
      '<span id="libraryname">文科图书馆-二层-C区</span>'+time+
      '<button data-seat="F2C076" data-status="available" onclick="notifyTest()">F2C076 靠窗</button>'+
      '<script>history.replaceState(null,"","/web/seat3?startTime=10:56&endTime=22:00")</script>'
    else if(mode==='selected' && url.pathname.endsWith('/89'))page=header+
      '<span id="libraryname">文科图书馆-二楼</span><button onclick="location.href=\'/web/seat3?startTime=10:56&endTime=22:00\'">C区 空座:2</button>'
    else if(url.pathname.endsWith('/89')) page=header+'<button onclick="location.href=\'/web/seat2/area/91\'">F2 空闲:11</button>'
    else if(url.pathname.endsWith('/91')) page=header+'二层<button onclick="location.href=\'/web/seat3?startTime=10:56&endTime=22:00\'">C区 空座:2</button>'
    else if(url.pathname==='/web/seat3') page=header+'-二层-C区 '+time+
      '<button data-seat="F2C001" data-status="occupied">F2C001</button>'+
      '<button class="available" data-seat="F2C002">F2C002</button>'+
      '<button id="best" data-seat="F2C076" data-status="available" onclick="notifyTest();document.body.innerText=window.result">F2C076 靠窗</button>'+
      '<script>window.result="'+(mode==='uncertain'?'已提交':mode==='wrong'?day+' '+time+' F2C076 F2C002 预约成功':day+' '+time+' F2C076 预约成功')+'"</script>'
    else return route.abort()
    return route.fulfill({contentType:'text/html;charset=utf-8',body:'<!doctype html><meta charset="utf-8"><body>'+page+'</body>'})
  })
  const engine={context,mode:'background',taskSite:mail,sites:[site,mail],interactions:[site],launch:async()=>{}}
  const inbox=await context.newPage()
  await inbox.goto(mail)
  const obs=await observe(inbox,3,mail,true)
  engine.pages=new Map([[3,inbox]]);engine.observations=new Map([[3,obs]])
  const rows=await workflow(engine,{kind:'rows',tabId:3,origin:mail,observationId:obs.observationId})
  assert.equal(rows.rows[0].title,'通知')
  assert.equal(rows.rows[0].unread,true)
  assert.equal(rows.rows[0].mail,true)
  assert.equal(rows.rows[1].mail,false)
  assert.equal(rows.rows.length,2)
  assert.doesNotMatch(JSON.stringify(rows),/private|收件箱/)
  await release(obs)
  await inbox.setContent('<table><tr class="j-mail unread"><td class="fromto">甲</td>'+
    '<td class="subject-item"><span class="subject">通知</span><span class="summary">PRIVATE-BODY</span>'+
    '<a href="/message">92 封未读邮件</a></td></tr></table>')
  const filtered=await observe(inbox,3,mail,true)
  engine.observations.set(3,filtered)
  const first=await workflow(engine,{kind:'rows',tabId:3,origin:mail,observationId:filtered.observationId})
  assert.equal(first.rows[0].sender,'甲')
  assert.equal(first.rows[0].title,'通知')
  assert.doesNotMatch(JSON.stringify(first),/PRIVATE-BODY/)
  assert.ok(!filtered.value.controls.some(control=>control.name.includes('未读邮件')))
  await release(filtered)
  await inbox.setContent('<table><tr><th>发件人</th><th>主题</th><th>摘要</th></tr>'+
    '<tr data-unread="false"><td>甲</td><td>已阅通知</td><td><button title="标为未读">未读状态</button></td></tr>'+
    '<tr><td>乙</td><td>最近通知</td><td><button class="mark-unread" title="标为未读">切换</button></td></tr>'+
    '<tr class="unread"><td>丙</td><td>会议通知</td><td>PRIVATE-BODY</td></tr></table>')
  const table=await observe(inbox,3,mail,true)
  engine.observations.set(3,table)
  const messages=await workflow(engine,{kind:'rows',tabId:3,origin:mail,observationId:table.observationId})
  assert.deepEqual(messages.rows.map(row=>[row.sender,row.title,row.unread]),[['甲','已阅通知',false],['乙','最近通知',false],['丙','会议通知',true]])
  assert(!JSON.stringify(messages).includes('PRIVATE-BODY'))
  await release(table)
  await inbox.setContent('<h1>收件箱</h1><table><tr><th>发件人</th><th>主题</th><th>收件时间</th></tr>'+
    '<tr><td>甲</td><td>通知</td><td>昨天 12:31</td></tr>'+
    '<tr><td>乙</td><td>公告</td><td><time datetime="2026-12-15T21:00:00+08:00">21:00</time></td></tr></table>')
  const dated=await observe(inbox,3,mail,true)
  engine.observations.set(3,dated)
  const received=await workflow(engine,{kind:'rows',tabId:3,origin:mail,observationId:dated.observationId})
  assert.deepEqual(received.rows.map(row=>[row.folder,row.stamp]),[['inbox','昨天 12:31'],['inbox','2026-12-15T21:00:00+08:00']])
  await release(dated)
  const request={kind:'seats',venue:89,day,zone:'C',floor:2,seats:[],preferences:['window']}
  const reserve=preview=>workflow(engine,{kind:'reserve',ticket:preview.ticket,confirmed:true})
  for(mode of ['alternate','structured','hydrating','selected','selectedMap','challenge','conflict','unknown','expired']) {
    const result=await workflow(engine,request)
    if(mode==='challenge'||mode==='conflict') {
      assert.equal(result.state,'login')
      assert.equal(result.reason,mode==='challenge'?'account_verification':'account_conflict')
    } else if(mode==='unknown')assert.deepEqual(result,{state:'blocked',reason:'account_unknown',stage:'entry'})
    else {
      assert.equal(result.state,'preview',mode+JSON.stringify(result))
      if(mode==='expired'){
        await engine.booking.page.evaluate(()=>document.body.appendChild(document.createElement('input')).name='captcha')
        assert.equal((await reserve(result)).state,'stale')
      } else await workflow(engine,{kind:'discard',ticket:result.ticket})
    }
    assert.equal(clicks,0)
  }
  for (mode of ['loggedOut','stale','uncertain','wrong','success']) {
    const preview=await workflow(engine,request)
    if(mode==='loggedOut'){assert.equal(preview.state,'login');continue}
    assert.equal(preview.state,'preview')
    assert.equal(preview.code,'F2C076')
    if(mode==='stale') {
      assert.equal(clicks,0)
      await engine.booking.page.locator('#best').evaluate(el=>el.dataset.status='occupied')
    }
    const receipt=await reserve(preview)
    assert.equal(receipt.state,mode==='success'?'verified':mode==='stale'?'stale':'unknown',JSON.stringify(receipt))
    if(mode==='success')assert.equal(receipt.source,'center')
    if(mode==='wrong')assert.equal(receipt.reason,'absent')
    if(mode==='uncertain')assert.equal(receipt.reason,'status')
    await assert.rejects(()=>reserve(preview),/STALE/)
  }
  assert.equal(clicks,3)
  await inbox.setContent('<canvas width="100" height="100"><button data-seat="F2C001" data-x="30" data-y="30"></button></canvas><svg><g aria-label="F2C002"><rect fill="green" width="30" height="30"/></g></svg>')
  await inbox.evaluate(()=>{const ctx=document.querySelector('canvas').getContext('2d');ctx.fillStyle='green';ctx.fillRect(10,10,40,40)})
  const map=await inbox.evaluateHandle(seatMap,{site:mail,floor:2,zone:'C'})
  assert.deepEqual(await map.evaluate(rows=>rows.map(r=>r.code)),['F2C001','F2C002'])
  console.log('BROWSER_WORKFLOW_FIXTURE_OK')
} finally { await browser.close() }
