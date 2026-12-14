import { describe, expect, it } from 'vitest'
import { createSeedLibrary } from '../../domain/seed'
import { bilibiliBrowserSites } from '../../domain/browser'
import { learned } from '../../domain/operations/fixtures'
import { bindBrowserSite, browserObjective, followedLiveIntent, requestsAttachment, resolveBrowserTask } from './taskGoal'
import { siteDirectory } from './siteDirectory'
import { interpretLiveStatus } from '../../domain/liveStatusIntent'
import { BrowserQueryFlow, browserPurposeBlock } from './queryFlow'

function companion(sites: string[]) { const data=createSeedLibrary();data.companion.browser={enabled:true,sites};return data.companion }
const envelope=(data:unknown)=>({success:true as const,data:{verified:true,data}})
describe('current task objective and target matrix',()=>{
  it.each(['看看B站我关注的up主最近有更新的是哪一位','B站关注主播有新视频吗','B站关注列表的投稿更新，不要直播','查看哔哩哔哩我的动态'])('does not substitute followed-live for updates: %s',message=>{
    expect(browserObjective(message)).toBe('updates');expect(followedLiveIntent(message)).toBe(false)
    expect(browserPurposeBlock(message,{id:'x',name:'browser.followed_live',arguments:{}})).toContain('不能回答视频更新')
    expect(resolveBrowserTask(message,companion([...bilibiliBrowserSites]))?.clarification).toContain('动态页')
  })
  it.each(['看一下现在B站我关注的up主有谁在开播','B站关注的主播谁在播','查看B站账号的直播列表','现在B站UP主里面，有谁在开播啊？','B站哪些UP主在直播','B站主播谁正在直播'])('allows actual live goals: %s',message=>{
    expect(browserObjective(message)).toBe('followed_live')
    expect(resolveBrowserTask(message,companion([...bilibiliBrowserSites]))?.origins).toEqual(bilibiliBrowserSites)
  })
  it('treats service domains as one aggregate purpose without conflating an individual streamer',()=>{
    const data=companion([...bilibiliBrowserSites,'https://t.bilibili.com','https://www.bilibili.com','https://mail.qq.com'])
    const message='现在B站UP主里面，有谁在开播啊？'
    expect(followedLiveIntent(message)).toBe(true);expect(resolveBrowserTask(message,data)?.origins).toEqual(bilibiliBrowserSites)
    expect(resolveBrowserTask(message,data)?.clarification).toBeUndefined()
    expect(browserObjective('B站天才美少女卡莎开播了没')).not.toBe('followed_live')
    expect(followedLiveIntent('B站某个主播开播了没')).toBe(false)
    expect(browserObjective('B站哪些UP主更新视频了，不要直播')).toBe('updates')
  })
  it.each(['现在B站有谁开播','现在 B 站都有谁开播啊','哔哩哔哩现在哪些在播','小鱼，B站谁这会儿开播了','B站正在直播的都有谁','现在B站有up主开播了吗','B站有没有主播正在直播','B站UP主有开播的吗','B站还有主播在播吗','看看哔哩哔哩哪些UP主在直播'])('defaults a live group to the current follow list: %s',message=>{
    expect(followedLiveIntent(message)).toBe(true)
    expect(resolveBrowserTask(message,companion([...bilibiliBrowserSites,'https://www.bilibili.com','https://t.bilibili.com']))?.origins).toEqual(bilibiliBrowserSites)
  })
  it.each(['B站UP主卡莎开播了吗','B站天才美少女卡莎开播了没','B站全站有谁开播','B站全站有哪些主播开播','推荐B站正在直播的UP主','不要查询B站有up主开播吗','帮我别查B站有谁开播','B站哪些UP主有新视频，不要直播'])('does not reinterpret named/public/negative/update requests as follows: %s',message=>{
    expect(followedLiveIntent(message)).toBe(false)
  })
  it.each(['去B站看看「卡莎」有没有开播呀？','卡莎在B站是不是已经直播啦？','B站我关注的主播卡莎开没开播','请问哔哩哔哩上的卡莎在播吗？','帮我查下卡莎现在播没播'])('routes this named live check to the precise public subject: %s',message=>{
    expect(interpretLiveStatus(message)).toEqual({kind:'named',name:'卡莎'})
    expect(resolveBrowserTask(message,companion([...bilibiliBrowserSites,'https://www.bilibili.com']))).toBeUndefined()
  })
  it.each(['卡莎昨天晚上开播了吗','我不想查B站卡莎有没有开播','帮我看看其他平台卡莎是不是在直播'])('does not use a current public status for another goal: %s',message=>{
    expect(interpretLiveStatus(message)).toBeUndefined()
  })
  it('uses human-facing pages for Bilibili page choices and keeps exact origin grants', () => {
    const data = companion([...bilibiliBrowserSites,'https://t.bilibili.com','https://www.bilibili.com'])
    expect(resolveBrowserTask('查看B站直播首页', data)?.origins).toEqual([bilibiliBrowserSites[0]])
    expect(resolveBrowserTask('查看B站动态', data)?.origins).toEqual(['https://t.bilibili.com'])
    const task = resolveBrowserTask('查看我的B站网页', data)
    expect(task?.clarification).toContain('你想在 B 站查什么')
    expect(task?.candidates).toEqual([bilibiliBrowserSites[0],'https://t.bilibili.com','https://www.bilibili.com'])
    expect(resolveBrowserTask('现在B站有谁开播', companion([bilibiliBrowserSites[0]]))?.clarification).toContain('尚未在一隅授权')
    expect(resolveBrowserTask('现在B站有谁开播 mail.example.com', data)?.origins).toEqual([])
    expect(resolveBrowserTask('查看B站 https://live.bilibili.com/42', data)).toMatchObject({origins:[bilibiliBrowserSites[0]],explicitPage:true})
  })
  it.each(['https://mail.qq.com','https://exmail.qq.com','https://wx.mail.qq.com','https://mail.google.com','https://outlook.live.com','https://outlook.office.com','https://mail.163.com','https://mail.126.com','https://webmail.example.com','https://owa.example.com','https://qiye.aliyun.com','https://mail.proton.me'])('resolves a unique bound mail site, not all authorised sites: %s',site=>{
    const task=resolveBrowserTask('查看一下我的邮箱里有新邮件吗',companion([...bilibiliBrowserSites,'https://github.com',site]))
    expect(task?.origins).toEqual([site]);expect(task?.clarification).toBeUndefined()
  })
  it('requires a mail choice but accepts a brand or exact origin',()=>{
    const data=companion(['https://mail.qq.com','https://outlook.live.com'])
    expect(resolveBrowserTask('检查我的邮箱',data)?.clarification).toContain('哪一个邮箱')
    expect(resolveBrowserTask('查看QQ邮箱有新邮件吗',data)?.origins).toEqual(['https://mail.qq.com'])
    expect(resolveBrowserTask('查查Outlook邮件',data)?.origins).toEqual(['https://outlook.live.com'])
    expect(resolveBrowserTask('查看mail.qq.com的邮件',data)?.origins).toEqual(['https://mail.qq.com'])
    expect(resolveBrowserTask('查看https://mail.qq.com.evil.net邮箱',data)?.origins).toEqual([])
    for(const url of ['http://mail.qq.com','https://user:password@mail.qq.com','https://mail.qq.com:8443'])expect(resolveBrowserTask(`查看${url}邮箱`,data)?.clarification).toContain('HTTPS页面链接')
    expect(resolveBrowserTask('检查邮箱',companion(['https://github.com']))?.origins).toEqual([])
  })
  it('supports arbitrary explicit websites, missing grants and no-op discussion',()=>{
    const data=companion(['https://portal.example.com','https://github.com'])
    expect(resolveBrowserTask('查看portal.example.com我的通知',data)?.origins).toEqual(['https://portal.example.com'])
    expect(resolveBrowserTask('查看GitHub通知',data)?.origins).toEqual(['https://github.com'])
    expect(resolveBrowserTask('查看missing.example.com我的通知',data)?.clarification).toContain('尚未')
    for(const message of ['你好','不要检查邮箱','讨论如何检查我的邮箱','如果让你看B站动态呢']) expect(resolveBrowserTask(message,data)).toBeUndefined()
    expect(resolveBrowserTask('读取https://www.wikipedia.org公开资料',data)).toBeUndefined()
    expect(browserObjective('查询B站客户端更新了什么功能')).not.toBe('updates')
  })
  it('uses the updates UI, and never lets a broad old live method bind another purpose',()=>{
    const data=companion([...bilibiliBrowserSites,'https://www.bilibili.com','https://t.bilibili.com'])
    data.operations=[{...learned(),scope:'browser',pattern:'browser.followed_live@https://live.bilibili.com',keywords:['我关注的up主']}]
    expect(resolveBrowserTask('看看B站我关注的up主最近更新',data)?.origins).toEqual(['https://t.bilibili.com'])
    data.browser!.sites=[...bilibiliBrowserSites]
    expect(resolveBrowserTask('看看B站我关注的up主最近更新',data)?.origins).toEqual([])
  })
  it('reuses a successful mailbox site on a custom hostname without treating unrelated methods as mail',()=>{
    const data=companion(['https://portal.example.com','https://github.com'])
    data.operations=[{...learned(),title:'检查我的邮箱',keywords:['邮箱','新邮件'],scope:'browser',pattern:'browser.tabs|browser.read_page@https://portal.example.com'}]
    expect(resolveBrowserTask('查看一下我的邮箱里有新邮件吗',data)?.origins).toEqual(['https://portal.example.com'])
    data.operations[0].title='检查通知';data.operations[0].keywords=['通知']
    expect(resolveBrowserTask('检查我的邮箱',data)?.origins).toEqual([])
  })
  it('resolves website roles rather than requiring standard hostname patterns, with precise grants',()=>{
    let data=companion(['https://mails.tsinghua.edu.cn'])
    expect(resolveBrowserTask('查看我的邮箱有未读邮件吗',data)?.origins).toEqual(['https://mails.tsinghua.edu.cn'])
    data=companion(['https://portal.example.com','https://inbox.example.com'])
    data.browser!.profiles=[{origin:'https://portal.example.com',role:'portal',label:'学校门户'},{origin:'https://inbox.example.com',role:'mail'}]
    expect(resolveBrowserTask('查看我的学校通知',data)?.origins).toEqual(['https://portal.example.com'])
    expect(resolveBrowserTask('查看我的邮箱有未读邮件吗',data)?.origins).toEqual(['https://inbox.example.com'])
    data.browser!.sites.push('https://shop.example.com');data.browser!.profiles.push({origin:'https://shop.example.com',role:'general',label:'网上商城'})
    expect(resolveBrowserTask('帮我看网上商城的订单',data)?.origins).toEqual(['https://shop.example.com'])
  })
  it('uses only a user-confirmed default role, overridden by a named site or exact URL',()=>{
    const data=companion(['https://mail.qq.com','https://mails.example.com']);data.browser!.preferredSites={mail:'https://mails.example.com'}
    expect(resolveBrowserTask('查看我的邮箱',data)?.origins).toEqual(['https://mails.example.com'])
    expect(resolveBrowserTask('查看QQ邮箱',data)?.origins).toEqual(['https://mail.qq.com'])
    expect(resolveBrowserTask('查看邮箱 https://mail.qq.com/',data)?.origins).toEqual(['https://mail.qq.com'])
    data.browser!.sites=['https://mail.qq.com'];expect(resolveBrowserTask('查看我的邮箱',data)?.origins).toEqual(['https://mail.qq.com'])
  })
  it('resolves arbitrary teaching portals by alias and restricts attachment actions to the managed backend',()=>{
    const site='https://classes.example.com'
    const data=companion([site,'https://portal.example.com'])
    Object.assign(data.browser!,{backend:'managed',interactionSites:[site],profiles:[{origin:site,role:'portal',label:'网络学堂'}]})
    const goal='去网络学堂找最新的讲义 notes.pdf，下载后打开，再打开它所在的文件夹'
    expect(resolveBrowserTask(goal,data)).toMatchObject({origins:[site],downloadAllowed:true})
    expect(resolveBrowserTask('查看网络学堂 https://classes.example.com/courses/42', data)).toMatchObject({origins:[site],explicitPage:true})
    expect(resolveBrowserTask('查看网络学堂课程，不要下载讲义',data)?.downloadAllowed).toBeUndefined()
    data.browser!.interactionSites=[]
    expect(resolveBrowserTask(goal,data)?.downloadAllowed).toBeUndefined()
  })
  it('binds exact URL and label mentions together in order without authorizing a missing or ambiguous site',()=>{
    const first='https://first.example.com',second='https://second.example.com',third='https://third.example.com'
    const data=companion([first,second])
    Object.assign(data.browser!,{backend:'managed', interactionSites:[second], profiles:[{origin:second,role:'portal',label:'课务台'}]})
    const query=`去课务台，然后查 ${first}/notices，分别核对通知`
    expect(resolveBrowserTask(query,data)).toMatchObject({origins:[second,first],stages:[{origin:second,interactionAllowed:true},{origin:first,explicitPage:true,interactionAllowed:false}]})
    expect(resolveBrowserTask(`${query}，也对比 ${third}/updates`,data)).toMatchObject({origins:[],candidates:[second,first,third],clarification:expect.stringContaining(third)})
    expect(resolveBrowserTask(`查询${first}/notices 和 ${first}/mail`,data)).toMatchObject({origins:[],clarification:expect.stringContaining('多个页面')})
  })
  it('keeps download questions read-only and uses the configured browser for an explicit private session', () => {
    const site='https://www.bilibili.com'
    const data=companion([site]);Object.assign(data.browser!,{backend:'managed',interactionSites:[site]})
    for (const question of ['查一下下载链接','哪儿有下载地址','历史下载记录','下载了吗','别自动下载']) expect(requestsAttachment(question)).toBe(false)
    expect(requestsAttachment('帮我下载这份作业，可以吗？')).toBe(true)
    const card=siteDirectory(data.browser!).find(item=>item.origin===site)!
    expect(bindBrowserSite('在专用浏览器查 B 站视频',data,card).publicSearch).toBeUndefined()
    expect(bindBrowserSite('查 B 站公开视频',data,card).publicSearch).toBe(true)
  })
})
describe('generic read-only current-page flow',()=>{
  const task={objective:'mail' as const,origins:['https://mail.qq.com'],candidates:['https://mail.qq.com']}
  it('uses the current returned id and stops empty or ambiguous mail pages without guessing',()=>{
    const flow=new BrowserQueryFlow(task,'查看我的邮箱有新邮件吗'),tabs=flow.initialCall!
    expect(tabs).toMatchObject({name:'browser.tabs',arguments:{origin:task.origins[0]}})
    expect(flow.advance(tabs,envelope([{tabId:42}]))?.nextCall).toMatchObject({name:'browser.read_page',arguments:{tabId:42}})
    expect(flow.advance(tabs,envelope([]))?.nextCall).toMatchObject({name:'browser.ensure_page'})
    expect(flow.advance(tabs,envelope([]))?.reply).toContain('目标结果仍未知')
    expect(flow.advance(tabs,envelope([{tabId:42,title:'Inbox',url:'https://mail.qq.com/account1'},{tabId:43,title:'Sent',url:'https://mail.qq.com/account2'}]))?.reply).toContain('多个页面或账号')
    expect(flow.advance(tabs,{success:false,error:{code:'PermissionDenied',message:'撤销'}})?.reply).toContain('没有继续遍历')
  })
  it('uses an explicit page only among returned tabs, and rejects unverified replies',()=>{
    const flow=new BrowserQueryFlow(task,'查看https://mail.qq.com/account2邮箱'),tabs=flow.initialCall!
    expect(flow.advance(tabs,envelope([{tabId:42,url:'https://mail.qq.com/account1'},{tabId:43,url:'https://mail.qq.com/account2'}]))?.nextCall).toMatchObject({arguments:{tabId:43}})
    expect(flow.advance(tabs,{success:true,data:{data:[{tabId:42}]}})?.reply).toContain('无法核验')
  })
})

it('routes explicit gestures to a granted site without inferring a site or granting interaction',()=>{
  const origin='https://diagram.example.org'
  const data=companion([origin])
  expect(resolveBrowserTask('在 '+origin+' 点击左边的区块',data)).toMatchObject({origins:[origin],interactionAllowed:false})
  for(const text of ['在 '+origin+' 不要点击','为什么点击 '+origin+' 会变色','点击左边的区块',
    '在 https://other.example.org 点击区块',origin+'/click'])
    expect(resolveBrowserTask(text,data)).toBeUndefined()
})
