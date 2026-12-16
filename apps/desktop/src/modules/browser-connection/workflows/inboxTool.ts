import { parseList } from './listSelection'
import { queryList } from './list'
import type { CompanionTurnOptions } from '../../companion/companionConversation'
import type { AgentToolDefinition } from '../../companion/agent/types'
import { localBrowserFailure } from '../nativeError'
import type { BrowserServices } from '../services'
import { queryInbox } from './inbox'
import { localSession } from './local'
import { parseInboxQuery } from './mailDate'

// A routing response may have identified only the mailbox. Offer the same
// local verifier once an authorized observation is available in that turn.
export const inboxTool:AgentToolDefinition={
  name:'browser.query_inbox',capability:'read',risk:'read_only',scope:'web',
  description:'按北京时间段核对收件箱邮件。日期范围含首尾两天，单日使用相同日期。存在性、数量、列表都由本机查验，不需要网页提供日期筛选框。发件人和主题筛选仅使用用户原文片段。',
  inputSchema:{type:'object',additionalProperties:false,required:['start','end','answer','unread'],properties:{
    start:{type:'string',description:'起始日 YYYY-MM-DD'},end:{type:'string',description:'结束日 YYYY-MM-DD'},
    answer:{type:'string',enum:['exists','count','list']},unread:{type:'boolean',description:'仅要求未读邮件时为 true'},
    sender:{type:'string'},subject:{type:'string'},ordinal:{type:'number',minimum:1,maximum:36},
  }},
}

export const listTool:AgentToolDefinition={
  name:'browser.query_mail_rows',capability:'read',risk:'read_only',scope:'web',
  description:'在已绑定邮箱本机核实列表中的邮件。按序号、连续条数和未读筛选，返回可核实的标题、发件人和时间。不要用于正文或日期查询。',
  inputSchema:{type:'object',additionalProperties:false,required:['ordinal','unread'],properties:{
    ordinal:{type:'number',minimum:1,maximum:36},limit:{type:'number',minimum:1,maximum:10},unread:{type:'boolean'},
  }},
}

export function inboxVerifier(services:BrowserServices,goal:string,options:CompanionTurnOptions) {
  const task=services.browserTaskGoal
  if(task?.objective!=='mail'||task.origins.length!==1||task.stages||task.clarification||task.downloadAllowed||
    task.intent==='review_form'||!services.browserRead||!services.assertBrowserAuthority)return
  return async(raw:unknown,rows=false)=>{
    if(rows){
      const list=parseList(raw)
      if(!list)return '请指定要查看的邮件序号和范围。'
      try{
        const session=localSession(goal,{...task,list},options,services)
        const answer=await queryList(session,goal,true)
        session.guard()
        task.list=list
        return typeof answer==='string'?answer:answer.reply
      }catch(error){
        options.signal?.throwIfAborted()
        return localBrowserFailure(error)
      }
    }
    const query=parseInboxQuery(raw,goal)
    if(!query)return '没能核对邮件的筛选条件，请补充收件日期或范围。'
    try {
      const session=localSession(goal,{...task,inbox:query},options,services)
      const answer=await queryInbox(session,goal,query)
      session.guard()
      task.inbox=query
      return answer
    }catch(error){
      options.signal?.throwIfAborted()
      return localBrowserFailure(error)
    }
  }
}
