import type { AgentToolCall } from '../../companion/agent/types'
import type { LocalSession } from './local'
import { queryList } from './list'

export const mailTools = new Set(['browser.tabs','browser.ensure_page','browser.read_page','browser.observe','browser.locate','browser.act'])

// A planner can explore inbox navigation. A message, a number or a model's
// proposed answer is never exposed as a substitute for a locally verified row.
export function mailPlanner(session:LocalSession, goal:string) {
  let observation=''
  let tab=0
  const allowed = new Set<string>()
  return {
    permits(call:AgentToolCall) {
      if (!mailTools.has(call.name)) return false
      if (call.name!=='browser.act') return true
      const a=call.arguments as Record<string,unknown> | undefined
      return a?.origin===session.origin && a.tabId===tab && a.observationId===observation &&
        allowed.has(a.elementId+'|'+a.operation)
    },
    async inspect(snapshot:{tabId:number;data:unknown}) {
      session.guard()
      const page=snapshot.data as {observationId:string; controls?:Array<{name:string;id:string;operation:string}>}
      tab=snapshot.tabId
      observation=page.observationId
      allowed.clear()
      for (const c of page.controls??[]) {
        const label=c.name.normalize('NFKC').replace(/[\s():：\d]/gu,'')
        if (c.operation==='scroll' || ['invoke','navigate'].includes(c.operation) &&
            /^(?:收件箱|收信|邮件列表|全部邮件|我的邮件|邮件中心|返回列表|刷新|筛选|(?:仅看|只看|全部)?封?未读(?:邮件)?封?|inbox|unread|allmail|filter|refresh)$/iu.test(label)) {
          allowed.add(c.id+'|'+c.operation)
        }
      }
      const result=await queryList(session,goal,true,snapshot)
      session.guard()
      return typeof result==='string' ? result : undefined
    },
  }
}
export type MailPlanner = ReturnType<typeof mailPlanner>
