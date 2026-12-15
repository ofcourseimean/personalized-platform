import { beforeEach,describe,expect,it,vi } from 'vitest'
import { createSeedLibrary } from '../../domain/seed'
import type { CompanionData } from '../../domain/models'
import { resolveBrowserTask } from './taskGoal'
import { prepareBrowserTurn as continueBrowserTurn,rememberBrowserTurn,forgetBrowserTurn } from './taskSession'

function prepareBrowserTurn(message: string, companion: CompanionData, channel?: string) {
  const turn = continueBrowserTurn(message, companion, channel)
  return { ...turn, task: resolveBrowserTask(turn.message, companion) }
}
beforeEach(()=>{forgetBrowserTurn('main');forgetBrowserTurn('desktop');vi.useRealTimers()})
describe('private task slots without private page history',()=>{
  it('retains an unresolved attachment request when the user clarifies the course',()=>{
    const companion=createSeedLibrary().companion,origin='https://school.example.com'
    companion.browser={enabled:true,backend:'managed',sites:[origin],interactionSites:[origin],profiles:[{origin,label:'网络学堂',role:'portal'}]}
    const first=prepareBrowserTurn('去网络学堂找最新讲义，下载后打开',companion)
    rememberBrowserTurn(first.task,companion,'main',first.message)
    const second=prepareBrowserTurn('课程是概率论',companion)
    expect(second.task).toMatchObject({origins:[origin],downloadAllowed:true})
    expect(second.message).toContain('课程是概率论')
    expect(second.message).toContain('下载后打开')
  })
  it('continues an ambiguous target clarification, preserving unread purpose but not other channels',()=>{
    const companion=createSeedLibrary().companion;companion.browser={enabled:true,sites:['https://portal.example.com']}
    const first=prepareBrowserTurn('查看我的邮箱有未读邮件吗',companion)
    expect(first.task?.clarification).toBeTruthy();rememberBrowserTurn(first.task,companion,'main',first.message)
    expect(prepareBrowserTurn('就是https://portal.example.com/',companion,'desktop').task).toBeUndefined()
    const second=prepareBrowserTurn('就是https://portal.example.com/',companion)
    expect(second.task?.origins).toEqual(['https://portal.example.com']);expect(second.message).toContain('未读')
    rememberBrowserTurn(second.task,companion,'main',second.message)
    expect(prepareBrowserTurn('继续',companion).task?.origins).toEqual(['https://portal.example.com'])
  })
  it('lets the user settle an ambiguous mailbox locally by choosing an exact hostname or known name',()=>{
    const companion=createSeedLibrary().companion
    companion.browser={enabled:true,backend:'managed',sites:['https://mail.qq.com','https://webmail.example.com']}
    const goal='看看我的邮箱里有哪些未读邮件'
    const task=resolveBrowserTask(goal,companion)
    expect(task).toMatchObject({siteChoice:true,origins:[]})
    for(const [reply,origin] of [['就用「QQ邮箱」','https://mail.qq.com'],['选择 webmail.example.com','https://webmail.example.com']]){
      rememberBrowserTurn(task,companion,'main',goal)
      expect(continueBrowserTurn(reply,companion)).toMatchObject({message:goal,resolvedFromClarification:true,chosenTask:{objective:'mail',origins:[origin]}})
    }
  })
  it('does not merge precise domains, persist across revoked authority, or carry into unrelated requests',()=>{
    const companion=createSeedLibrary().companion;companion.browser={enabled:true,sites:['https://mail.example.com','https://mails.example.com']}
    let turn=prepareBrowserTurn('查查看我的邮箱 https://mail.example.com/',companion)
    rememberBrowserTurn(turn.task,companion,'main',turn.message)
    turn=prepareBrowserTurn('也就是https://mails.example.com/',companion);expect(turn.task?.origins).toEqual(['https://mails.example.com'])
    rememberBrowserTurn(turn.task,companion,'main',turn.message);companion.browser.enabled=false
    expect(prepareBrowserTurn('继续',companion).task).toBeUndefined()
    companion.browser.enabled=true;rememberBrowserTurn(turn.task,companion,'main',turn.message)
    expect(prepareBrowserTurn('你好',companion).task).toBeUndefined()
    expect(prepareBrowserTurn('继续',companion).task?.origins).toEqual(['https://mails.example.com'])
  })
  it('expires task slots and never remembers credential-bearing questions',()=>{
    vi.useFakeTimers();const companion=createSeedLibrary().companion;companion.browser={enabled:true,sites:['https://mail.example.com']}
    const turn=prepareBrowserTurn('查看我的邮箱 https://mail.example.com/',companion)
    rememberBrowserTurn(turn.task,companion,'main',turn.message);vi.advanceTimersByTime(300001)
    expect(prepareBrowserTurn('继续',companion).task).toBeUndefined()
    rememberBrowserTurn(turn.task,companion,'main','密码=PRIVATE');expect(prepareBrowserTurn('继续',companion).task).toBeUndefined();vi.useRealTimers()
  })
})

it('does not attach the previous private query to a fresh website decision',()=>{
  const companion=createSeedLibrary().companion
  companion.browser={enabled:true,sites:['https://mail.qq.com','https://mails.tsinghua.edu.cn','https://third.example.org']}
  const goal='看看我的邮箱里有哪些未读邮件'
  const task=resolveBrowserTask(goal,companion)
  expect(task?.siteChoice).toBe(true)
  rememberBrowserTurn(task,companion,'main',goal)
  for(const message of ['https://third.example.org/','这个网站帮我看看通知'])
    expect(continueBrowserTurn(message,companion,'main','choice')).toEqual({message,resolvedFromClarification:false})
})
