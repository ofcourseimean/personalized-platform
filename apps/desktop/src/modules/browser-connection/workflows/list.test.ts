import { expect, it, vi } from 'vitest'
import { BrowserRecovery } from '../taskRecovery'
import type { LocalSession } from './local'
import { queryList } from './list'

const goal='查一下我邮箱里第一封未读邮件是什么'
const origin='https://mail.example.org'
const tabId=5
const message={sender:'教务',title:'会议通知',unread:true,mail:true}
const counter={sender:'',title:'',stamp:'',excerpt:'59 收件箱',unread:true}
const inbox={id:'c1',operation:'navigate',name:'59 收件箱'}
const page={observationId:'first',text:'未读 59 收件箱',url:origin+'/list',controls:[inbox]}
const snapshot={tabId,data:page}

function setup(rows:unknown[],data:object={...page,controls:[]}) {
  let revision=0
  const request=vi.fn(async (_request:{observationId:string})=>({rows}))
  const read=vi.fn(async ({kind}:{kind:string})=>({
    origin,verified:true,data:kind==='ensure' ? [{tabId}] : kind==='act' ? {actionStatus:'dispatched'} :
      {...data,observationId:'fresh-'+(++revision)},
  }))
  const session={origin,request,read,task:{objective:'mail',origins:[origin],interactionAllowed:true},
    guard:vi.fn(),login:()=> '需要登录',recovery:new BrowserRecovery()} as unknown as LocalSession
  return {request,read,session}
}

it('rejects unread folder counters in both structured rows and unstructured text',async()=>{
  for(const rows of [[],[counter],[{...counter,title:'５９ 收件箱'}],[{...counter,title:'待办',mail:false}]]){
    const {session}=setup(rows)
    expect(await queryList(session,goal,true)).toEqual({reply:expect.stringContaining('总数不足以判断')})
  }
})

it('recognizes explicit field labels on one line, ignoring unrelated unread text and private excerpts',async()=>{
  const {session}=setup([],{...page,text:'未读 59 收件箱\n[未读] 发件人：教务 主题：会议通知'})
  expect(await queryList(session,goal,true)).toBe('第1封未读邮件是 教务 · 会议通知')
  const sender=setup([{...message,title:'',excerpt:'PRIVATE-BODY'}])
  expect(await queryList(sender.session,goal,true)).toBe('第1封未读邮件是 教务')
})

it('can still navigate through a count-prefixed folder and return a data-free miss after verified navigation',async()=>{
  vi.useFakeTimers()
  try {
    const {session,read}=setup([counter],page)
    const pending=queryList(session,goal,true)
    await vi.runAllTimersAsync()
    expect(await pending).toEqual({reply:expect.stringContaining('总数不足以判断')})
    const kinds=read.mock.calls.map(([r])=>r.kind)
    expect(kinds.slice(0,4)).toEqual(['ensure','observe','act','observe'])
    expect(kinds.filter(kind=>kind==='act')).toHaveLength(1)
  }finally{vi.useRealTimers()}
})

it('keeps uncertain actions and login interruptions out of fallback exploration',async()=>{
  const {session,read}=setup([],page)
  const normal=read.getMockImplementation()!
  read.mockImplementation(async request=>{
    if(request.kind==='act')throw {browserCode:'BROWSER_ACTION_UNKNOWN'}
    return normal(request)
  })
  expect(await queryList(session,goal,true)).toContain('操作可能已经发出')
  expect(read).toHaveBeenCalledTimes(3)
  const login=setup([],{...page,loginState:'managed_login'})
  expect(await queryList(login.session,goal,true)).toBe('需要登录')
  expect(login.request).not.toHaveBeenCalled()
})

it('checks only the supplied tab twice and chooses a real message ahead of sidebars and known read rows',async()=>{
  const {session,request,read}=setup([counter,{...message,knownRead:true,title:'已读'},message])
  expect(await queryList(session,goal,true,snapshot)).toBe('第1封未读邮件是 教务 · 会议通知')
  expect(request.mock.calls.map(([r])=>r.observationId)).toEqual(['first','fresh-1'])
  expect(read).toHaveBeenCalledExactlyOnceWith({kind:'observe',origin,tabId})
})

it('does not navigate or restart on a miss, a changed page or an expired observation',async()=>{
  const miss=setup([counter])
  expect(await queryList(miss.session,goal,true,snapshot)).toHaveProperty('reply')
  expect(miss.read).not.toHaveBeenCalled()
  const changed=setup([message],{...page,url:origin+'/other'})
  expect(await queryList(changed.session,goal,true,snapshot)).toHaveProperty('reply')
  expect(changed.request).toHaveBeenCalledTimes(1)
  const stale=setup([message])
  stale.request.mockRejectedValueOnce({browserCode:'BROWSER_STALE'})
  expect(await queryList(stale.session,goal,true,snapshot)).toHaveProperty('reply')
  expect(stale.read).not.toHaveBeenCalled()
})

it('requires two matching observations for both an empty list and a first unread row',async()=>{
  const empty={...page,text:'0 封未读邮件',controls:[]}
  const zero=setup([],empty)
  expect(await queryList(zero.session,goal,true,{tabId,data:empty})).toBe('当前页面显示没有未读邮件。')
  expect(zero.request).toHaveBeenCalledTimes(2)
  const changed=setup([message])
  changed.request.mockResolvedValueOnce({rows:[{...message,title:'列表刷新前'}]})
  expect(await queryList(changed.session,goal,true,snapshot)).toHaveProperty('reply')
  expect(changed.request).toHaveBeenCalledTimes(2)
})
