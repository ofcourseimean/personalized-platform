import { parseList } from './listSelection'
import { queryList } from './list'
import type { CompanionTurnOptions } from '../../companion/companionConversation'
import type { AgentMessage, AgentToolCall, AgentToolDefinition } from '../../companion/agent/types'
import { localBrowserFailure } from '../nativeError'
import type { BrowserServices } from '../services'
import { queryInbox } from './inbox'
import { localSession } from './local'
import { queryUnreadTotal } from './unread'
import { hasReceiptPeriod, parseInboxQuery } from './mailDate'

// A routing response may have identified only the mailbox. Offer the same
// local verifier once an authorized observation is available in that turn.
export const unreadTool:AgentToolDefinition={
  name:'browser.unread_total',capability:'read',risk:'read_only',scope:'web',
  description:'查询当前整个邮箱的未读总数或是否还有未读邮件。由本机核对未读计数，不打开邮件。不能用于按收件时间、发件人或主题筛选，或查某封邮件。',
  inputSchema:{type:'object',additionalProperties:false,properties:{}},
}
export const inboxTool:AgentToolDefinition={
  name:'browser.query_inbox',capability:'read',risk:'read_only',scope:'web',
  description:'按北京时间段核对收件箱邮件。日期范围含首尾两天，单日使用相同日期。存在性、数量、列表都由本机查验，不需要网页提供日期筛选框。发件人和主题筛选仅使用用户原文片段。',
  inputSchema:{type:'object',additionalProperties:false,required:['start','end','answer','unread'],properties:{
    period:{type:'string',description:'用户原话中的收件日期范围'},start:{type:'string',description:'起始日 YYYY-MM-DD'},end:{type:'string',description:'结束日 YYYY-MM-DD'},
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
  return async(raw:unknown,name:string)=>{
    if(name===unreadTool.name){
      if(hasReceiptPeriod(goal)||!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length)
        return '按条件查询不能使用全邮箱的未读总数。'
      try{
        const session=localSession(goal,task,options,services)
        const answer=await queryUnreadTotal(session,goal)
        session.guard()
        if(answer.verified||answer.unsupported)task.summary='unread_total'
        return answer
      }catch(error){
        options.signal?.throwIfAborted()
        return localBrowserFailure(error)
      }
    }
    if(name===listTool.name){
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
    const query=name===inboxTool.name && hasReceiptPeriod(goal,raw) && parseInboxQuery(raw,goal)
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

// A local reader can decline unfamiliar markup once. The model resumes
// within the same authorized task, without another shot at that adapter.
export type MailboxResult=string|{reply:string;verified?:boolean;unsupported?:boolean}

export function mailboxOptions(goal:string,adapterMiss:boolean){
  const dated=hasReceiptPeriod(goal)
  const tools=adapterMiss?[]:dated?[inboxTool]:[unreadTool,listTool]
  function fallback(){
    tools.length=0
    return '未识别现成计数布局。在原邮箱重新观察并核对未读字段，可用 browser.extract 的 fieldId，或用 browser.verify 核对明确统计。不要打开单封邮件、用列表行数代替总数或假设收件日期。'
  }
  function resume(messages:AgentMessage[],call:AgentToolCall) {
    messages.push({role:'assistant',content:'',toolCallId:call.id,toolName:call.name,toolCall:call},
      {role:'tool',toolCallId:call.id,toolName:call.name,content:JSON.stringify({success:true,data:{supported:false}})},
      {role:'system',content:fallback()})
  }
  return {tools,resume,instruction:adapterMiss?fallback():dated?
    '用户指定了收件时间，用 browser.query_inbox 核对日期，不用未读总数回答。':
    '核实当前未读总数可用 browser.unread_total，不补收件日期。按列表位置查某封信时用 browser.query_mail_rows。'}
}
