// Isolated offline regression. No account or campus connection required.
import { syncBuiltinESMExports } from 'node:module'
import dns from 'node:dns/promises'
import assert from 'node:assert/strict'
dns.lookup=async()=>[{address:'203.0.113.25'}]
syncBuiltinESMExports()
const {chromium} = await import('playwright-core')
const {readAssignments} = await import('../browser-runtime/learning-assignments.mjs')
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined})
const site='https://learn.tsinghua.edu.cn', provider='https://id.tsinghua.edu.cn'
try {
for (const mode of ['notGranted','trusted','filled','wrongService','challenge','wrongCallback','single']) {
  const context=await browser.newContext({serviceWorkers:'block',offline:true})
  let active=false,ids=0,posts=0,queries=0
  const engine={sites:[site],mode:'background',launch:async()=>{},logins:[site],interactions:[site],identities:mode==='notGranted'?['https://seat.lib.tsinghua.edu.cn']:[site],loginAttempts:new Set(),async newTaskPage(){
    const page=await context.newPage()
    const route=page.route.bind(page)
    page.route=(pattern,fn)=>route(pattern,r=>fn(new Proxy(r,{get(target,prop){return prop==='continue'?()=>r.fallback():Reflect.get(target,prop)}})))
    return page
  }}
  const start=provider+'/do/off/ui/auth/login/form/bb5df85216504820be7bba2b0ae1535b/0'
  const arrival=site+'/f/j_spring_security_thauth_roaming_entry'
  const relocate=url=>'<script>location.replace('+JSON.stringify(url)+')</script>'
  await context.route('**/*', async route=>{
    const request=route.request(),url=new URL(request.url())
    const html=body=>route.fulfill({contentType:'text/html; charset=utf-8',body})
    if (url.origin===provider){
      if(url.href===start){
        ids++
        if(mode==='trusted')return html(relocate(arrival))
        const heading=mode==='wrongService'?'图书馆座位预约系统':'网络学堂2018'
        const fields=mode==='single'?'':'<input type="text" value="mock" required><input type="password" value="mock" required>'
        return html('<h3>您即将登录 '+heading+'</h3><form method="post" action="/do/off/ui/auth/login/check'+(mode==='single'?'Single':'')+'">'+fields+(mode==='challenge'?'<input name="captcha"/>':'')+'<button type="submit">登录</button></form>')
      }
      if(request.method()==='POST'){
        posts++
        return html(relocate(mode==='wrongCallback' ? site+'/unrelated' : arrival))
      }
    }
    if(url.href===arrival){
      active=true
      return html('<p>Completed fixture</p>')
    }
    if(url.origin!==site) return route.abort()
    if (request.isNavigationRequest()){
      if (!active) return html('<a>登录</a>')
      return html('<a class="user-log">测试</a><section class="fl up-img-info"><p></p><p><label>测试院系</label></p></section><a href="?abc=xyz&_csrf=FAKElocal">TEST</a>')
    }
    if(url.pathname.endsWith('/getCurrentAndNextSemester'))return route.fulfill({json:{message:'success',result:{id:'2026-1'}}})
    if(url.pathname.endsWith('/zh'))return route.fulfill({json:{message:'success',resultList:[{wlkcid:'001',kcm:'数学'}]}})
    queries++
    return route.fulfill({json:{result:'success',object:{aaData:[]}}})
  })
  let result,err
  try {result=await readAssignments(engine)}catch(error){err=error.message}
  console.log(mode, {ids,posts,active,queries,courses:result?.courses,err})
  if(['trusted','filled','single'].includes(mode)) {
    assert.equal(result?.courses,1)
    assert.equal(queries,3)
  } else assert.equal(result,undefined)
  assert.equal(posts,['filled','wrongCallback','single'].includes(mode)?1:0)
  assert.equal(ids,mode==='notGranted'?0:1)
  await context.close()
}
} finally {await browser.close()}
