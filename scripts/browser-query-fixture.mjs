import assert from 'node:assert/strict'
import { unreadListGrant } from '../apps/desktop/browser-runtime/mail-list-read.mjs'
import { resolveLive } from '../apps/desktop/browser-runtime/named-live.mjs'

const origin='https://mails.tsinghua.edu.cn'
const frame={url:()=>origin+'/'}
const page={mainFrame:()=>frame}
const observation={observationId:'current',value:{controls:[{id:1,operation:'invoke',name:'92 封未读邮件'}]}}
const action={observationId:'current',elementId:1,operation:'invoke'}
const url=origin+'/coremail/XT/jsp/mail.jsp?func=searchMessages&sid=fixture'
const body='start=0&limit=20&summaryWindowSize=&fid=1%2C2%2C3&expandFrom=false&read=false'
const request={frame:()=>frame,method:()=>'POST',resourceType:()=>'xhr',redirectedFrom:()=>null,url:()=>url,
  headers:()=>({'content-type':'application/x-www-form-urlencoded; charset=UTF-8'}),postData:()=>body}
assert.equal(unreadListGrant(page,origin,observation,{...action,elementId:2}),undefined)
assert.equal(unreadListGrant(page,origin,observation,{...action,observationId:'old'}),undefined)
const allow=unreadListGrant(page,origin,observation,action)
for(const changes of [{url:()=>url+'&func=readMessage'},{url:()=>url.replace('searchMessages','deleteMessages')},
  {url:()=>url.replace('mails.','www.')},{frame:()=>({...frame})},{redirectedFrom:()=>request},
  {postData:()=>body+'&read=true'},{postData:()=>body.replace('false','true')},{method:()=>'PUT'}])
  assert.equal(allow({...request,...changes}),false)
assert.equal(allow(request),true)
assert.equal(allow(request),false)

const names=[{mid:2,uname:'海边小鱼'},{mid:3,uname:'小鱼丸'}]
function reader({list=names,total=list.length,results=[],uid=2,live_status=1}={}){
  return async url=>{
    assert.match(url,/^https:\/\/api\.(?:live\.)?bilibili\.com\//)
    if(url.includes('/nav'))return {code:0,data:{isLogin:true,mid:1}}
    if(url.includes('/followings'))return {code:0,data:{total,list}}
    if(url.includes('/search/type'))return {code:0,data:{result:results}}
    if(url.includes('/Master/'))return {code:0,data:{info:{uid:2,uname:names[0].uname},room_id:4}}
    assert.ok(url.endsWith('/Room/get_info?room_id=4'))
    return {code:0,data:{uid,room_id:4,live_status}}
  }
}
assert.equal((await resolveLive(reader(),'小鱼')).state,'ambiguous')
assert.equal((await resolveLive(reader(),'海边')).status,'live')
assert.equal((await resolveLive(reader(),'　海边　')).status,'live')
await assert.rejects(resolveLive(reader(),' a '), /BROWSER_ARGUMENT/)
assert.equal((await resolveLive(reader({total:3}),'海边')).state,'incomplete')
assert.equal((await resolveLive(reader({total:0,list:[],results:names}),'海边小鱼')).status,'live')
assert.equal((await resolveLive(reader({uid:22}),'海边小鱼')).state,'unknown')
assert.equal((await resolveLive(reader({live_status:0}),'海边小鱼')).status,'offline')
assert.equal((await resolveLive(reader({live_status:2}),'海边小鱼')).status,'replay')
assert.equal((await resolveLive(reader({live_status:null}),'海边小鱼')).state,'unknown')
console.log('Browser list grant and named live checks passed')
