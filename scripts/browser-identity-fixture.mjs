// Synthetic HTTPS origins are mapped to one ephemeral loopback server. No
// real website receives requests. Run with a disposable test key and cert.
import assert from 'node:assert/strict'
import {createServer} from 'node:https'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {BrowserEngine} from '../apps/desktop/browser-runtime/engine.mjs'
import {workflow} from '../apps/desktop/browser-runtime/workflow.mjs'
const {chromium}=createRequire(new URL('../apps/desktop/package.json',import.meta.url))('playwright-core')
const root=await mkdtemp(join(tmpdir(),'yiyu-auth-check-'))
const site='https://seat.lib.tsinghua.edu.cn',id='https://id.tsinghua.edu.cn'
const day='2026-12-14'
let mode='',posts=0,blocked=0,signed=false,visits=0
const server=createServer({key:await readFile(process.argv[2]),cert:await readFile(process.argv[3])},(req,res)=>{
  req.resume()
  res.setHeader('content-type','text/html;charset=utf-8')
  const host='https://'+req.headers.host
  if(host===site && req.method==='POST'){blocked++;return res.end('error')}
  if(host===site && req.url==='/callback'){signed=true;return res.end('我的中心')}
  if(host===site && signed)return res.end('退出登录 '+day+' 文科图书馆')
  if(host===site && ['variant','multiple','unsupported'].includes(mode)){
    const href=mode==='unsupported'?'/other':id+'/do/off/ui/auth/login/form/fixture'
    const link='<a aria-label="Sign in" href="'+href+'">进入个人空间</a>'
    return res.end(mode==='multiple'?link+link:link)
  }
  if(host===site && (mode==='link'||mode==='denied'))return res.end('<a href="'+id+'/do/off/ui/auth/login/form/fixture">登录</a>')
  if(host===site){res.writeHead(302,{Location:id+'/do/off/ui/auth/login/form/fixture'});return res.end()}
  if(host!==id){blocked++;return res.end('unexpected')}
  if(req.method==='POST'){
    posts++
    res.writeHead(mode==='redirect307'?307:302,{Location:site+'/callback'})
    return res.end()
  }
  visits++
  res.end('您即将登录 '+(mode==='other'?'其他系统':'图书馆座位预约系统')+
    '<form method="post"><input required value="sample"><input required type="password" value="demo">'+
    (mode==='challenge'?'<input autocomplete="one-time-code">':'')+'<button>登录</button></form>')
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const port=server.address().port
const engine=new BrowserEngine(root,options=>chromium.launchPersistentContext(root,{
  ...options,...(process.env.YIYU_UI_BROWSER_PATH?{channel:undefined,executablePath:process.env.YIYU_UI_BROWSER_PATH,chromiumSandbox:false}:{}),
  ignoreHTTPSErrors:true,args:['--host-resolver-rules=MAP * 127.0.0.1:'+port,'--no-proxy-server'],
}))
try{
  const config={sites:[site],interactions:[site],logins:[site]}
  const preview=()=>workflow(engine,{kind:'seats',venue:89,day,floor:null})
  mode='denied'
  await engine.configure(config)
  assert.equal((await preview()).state,'login')
  assert.equal(visits,0)
  await engine.configure({...config,identities:[site]})
  for(mode of ['other','challenge','multiple','unsupported','variant','link','redirect','redirect307']){
    signed=false
    const before=posts
    const result=await preview()
    assert.equal(result.state,['variant','link','redirect'].includes(mode)?'floor':'login',mode+JSON.stringify(result))
    assert.equal(posts-before,['other','challenge','multiple','unsupported'].includes(mode)?0:1)
    if(mode==='redirect307'){
      assert.equal((await preview()).state,'login')
      assert.equal(posts-before,1)
    }
    assert.equal(blocked,0)
    assert.equal([...engine.pages.values()].some(page=>page.url().startsWith(id)),false)
    await engine.close()
  }
  console.log('IDENTITY_OK denied, mismatch, challenge, link, redirect, 307, no replay')
} finally {await engine.close();server.close();await rm(root,{recursive:true,force:true})}
