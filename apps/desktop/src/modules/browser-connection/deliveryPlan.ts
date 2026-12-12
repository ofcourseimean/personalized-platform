import type { AgentToolCall } from '../companion/agent/types'
import { classifyFormIntent } from './forms/intent'
import { requestsAttachment, type BrowserTaskGoal } from './taskGoal'

type ResultDelivery = { query: string; kind: 'device'|'todo'; destination?: string }

export function parseBrowserDelivery(message: string): ResultDelivery | undefined {
  const clean = message.trim().replace(/[。！？!?]+$/u,'').replace(/(?:[,，]\s*)?(?:可以吗|行吗|吗|吧)$/u,'').trim()
  const connector = /(?:[，,；;]\s*(?:查完(?:后)?|完成后|然后|接着|再|并(?:且)?)?|(?:查完(?:后)?|完成后|然后|接着|再|并(?:且)?))\s*(?:(?:把|将)(?:这(?:个|次|些))?(?:查询)?(?:结果|结论|摘要|信息)\s*)?/u
  const matches = [...clean.matchAll(new RegExp(connector.source,'gu'))].reverse()
  for (const match of matches) {
    const query = clean.slice(0, match.index).trim()
    const suffix = clean.slice(match.index + match[0].length).trim().replace(/^(?:帮我|替我|请)\s*/u,'')
    if (!query || requestsAttachment(query) || classifyFormIntent(query) === 'review' || /不要|不用|无需|暂不|先别/u.test(suffix)) continue
    if (/^(?:添加到|加到|记到|记为|保存为|写入|创建|建立|生成)(?:我的|一条|一个)?(?:待办|代办)(?:事项)?$/u.test(suffix)) return { query, kind:'todo' }
    const device = /^(?:发给|发送给|发送到|传到|传给|转给|同步到|交给)(?:我(?:的)?)?\s*(.{1,60})$/u.exec(suffix)?.[1]?.trim()
    if (device && /手机|平板|电脑|设备|\b(?:iPhone|iPad|Android|Windows|PC)\b/iu.test(device) && !/https?:|[@#]|邮箱|邮件|网页|群/u.test(device)) return { query, kind:'device', destination:device }
  }
}

export function prepareBrowserDelivery(delivery: ResultDelivery, task?: BrowserTaskGoal): AgentToolCall | undefined {
  if (!task?.origins.length || task.clarification || task.downloadAllowed || task.creator || task.objective === 'followed_live') return
  if (task.origins.length > 1 && !task.stages) return
  const source = '{{steps.0.browserResult}}'
  const heading = delivery.kind === 'device' ? '查询网页并交接到设备' : '查询网页并准备待办'
  const query = task.origins.length === 1 && !delivery.query.includes(new URL(task.origins[0]).hostname)
    ? `${delivery.query} ${task.origins[0]}` : delivery.query
  return { id:`browser-delivery-${crypto.randomUUID()}`, name:'task.create', arguments:{ title:heading,goal:heading,steps:[
    { title:'查询并核验授权网页',action:'browser.query',text:query },
    { title:delivery.kind === 'device' ? '核对结果并选择设备' : '核对结果并确认待办', action:'result.deliver', deliveryKind:delivery.kind, source,
      ...(delivery.destination ? { destination:delivery.destination } : {}) },
  ]} }
}
