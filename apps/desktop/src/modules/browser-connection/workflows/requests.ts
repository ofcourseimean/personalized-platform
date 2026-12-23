import type { CompanionData } from '../../../domain/models'
import { siteDirectory } from '../siteDirectory'
import { bindBrowserSite, resolveBrowserTask, type BrowserTaskGoal } from '../taskGoal'
import { librarySeatOrigin } from '../librarySeats'

const number = '零一二三四五六七八九'
// This is a value shape for an already asked question, never a booking trigger.
export function isFloorAnswer(text: string) {
  return /^(?:[一二三四五六七八九1-9]\s*[层楼]|F[1-9])(?:\s*[A-Z]\s*区)?[。.!！\s]*$/iu.test(text.trim())
}

export function position(text: string, previous = 0) {
  const match = /第\s*([一二三四五六七八九十]|\d{1,2})\s*(?:封|条|个|项|行)/u.exec(text)
  if (match) return Number(match[1]) || (match[1] === '十' ? 10 : number.indexOf(match[1]))
  if (/下一?[封条项个行]/u.test(text)) return previous + 1
  if (/上一?[封条项个行]/u.test(text)) return previous - 1
  return 1
}
export function listFollowup(text: string) {
  return /^(?:那|再|看看|请问|帮我看看|给我看下|查一下|看看那)?\s*(?:第\s*(?:[一二三四五六七八九十]|\d{1,2})|上[一]?|下[一]?)\s*[封条项个行](?:的|是|呢|未读|邮件|标题|发件人|谁|发的|时间|主题|叫什么|哪一个|消息|通知|公告|内容|什么|哪封|哪条|呀|啊|[?？。！!\s])*$/u.test(text)
}
export function wantsMailRow(text: string) {
  return /(?:第\s*(?:[一二三四五六七八九十]|\d{1,2})\s*[封条项个行]|[上下]一?封|最新一封|列出|前[一二三四五六七八九十\d]+封)/u.test(text)
    && !/标为|移到|下载|来自|关于|搜索|筛选|回复|转发|删除|发送|标记|打开|正文|摘要|总结|内容|写了什么|附件|取消|不要|不用|如何|怎么|为什么|如果/u.test(text)
}

export function localListTask(text: string, companion: CompanionData, choice?: BrowserTaskGoal) {
  if (!wantsMailRow(text) || !companion.browser?.enabled) return
  const task = choice ?? resolveBrowserTask('查看' + text, companion)
  if (task?.origins.length !== 1 || task.clarification || task.stages || task.downloadAllowed || task.creator) return
  if (task.objective === 'mail' && /未读|收件箱|邮件|邮箱/u.test(text)) return task
  if (task.objective === 'page' && /通知|公告|列表|表格/u.test(text)) return task
}
export function bindPrevious(text: string, companion: CompanionData, origin: string) {
  const card = companion.browser && siteDirectory(companion.browser).find(site => site.origin === origin)
  if (card) return bindBrowserSite(text,companion,card)
  return resolveBrowserTask('查看'+text+' '+origin,companion)
}

export function seatRequest(text: string) {
  if (/不需要|不要|不用|取消|别|怎么|如何|为什么|如果|能否|可不可以|能不能|教程|预约规则|是否|查一下|帮我查|看看|是否|还有|查看|有没有|有空|剩余|已经|了吗|历史|提醒我|定时|每天|每周|https?:|[?？]/u.test(text)) return
  if (!/(?:图书馆|文科馆|北馆|西馆|法律馆|金融馆|美术馆)/u.test(text)) return
  if (/(?:记住|记下|以后|偏好|平时|喜欢|默认)/u.test(text) && !/按.*偏好.*(?:预约|订)|(?:预约|订).*按.*偏好/u.test(text)) return 'preference'
  if (/(?:预约|预订|订座|订个|约个|约一下|约明天|约今天|订一个|帮我约|帮我订)/u.test(text)) return 'book'
}

export function seatAuthorization(task: BrowserTaskGoal) {
  return task.origins.length===1 && task.origins[0]===librarySeatOrigin && task.interactionAllowed && !task.clarification
}
