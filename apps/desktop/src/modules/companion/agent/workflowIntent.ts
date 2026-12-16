import { continuation, type Continuation } from './continuation'
import type { Target } from './transferChoices'

// Routing may quote spans of this turn. It cannot supply a path, an identity,
// browser origin, ticket, authorization, or a rewritten instruction.
export type WorkflowIntent =
  | Continuation
  | { mode:'cancel' }
  | { mode:'file_lookup'; query:string; folder?:string }
  | { mode:'transfer'; target:Target }
  | { mode:'count'; subject:string; prefix:string; documents:boolean }
  | { mode:'seat'; action:'book'|'preference' }
  | { mode:'browser_status' }

export const workflowInstruction = [
  '以下专用流程也可作为 route。按目标判断，语序不重要。引用字段必须是本轮原话中的连续片段，不替用户补充名称或路径。',
  '将本机已有文件传到配对设备用 {"mode":"transfer","device":"手机","query":"原文中的文件名","folder":"原文中的目录名"}。query 仅文件名或检索词，folder 仅目录名，未指定目录时省略。设备可以在句首或句尾，手机、平板、电脑本身就是有效目标，具体重名由本机列出。不要用 device.run 代替。查询结果转交设备用 browser。',
  '只按名称找本机文件或询问文件位置用 {"mode":"file_lookup","query":"原文文件名","folder":"原文目录名"}，未指定目录省略 folder。不要用它读取内容或发送。',
  '统计目录内以某文字开头的文件用 {"mode":"count","subject":"目录名","prefix":"前缀","documents":false}。仅限文档、试卷时 documents 为 true。',
  '要求预订图书馆座位用 {"mode":"seat","action":"book"}，明确保存座位偏好用 action 为 preference。预约日期不等于定时执行。仅查看余位、预约记录或邮箱等用 browser。查看浏览器连接状态用 {"mode":"browser_status"}。',
  '对话、举例、否定、仅询问做法不能发起动作。除 browser 外不要选网站。不能返回工具参数、授权或虚构的对象。',
].join('\n')

export function quotedName(value:unknown,text:string,max=180):value is string {
  return typeof value==='string' && value.trim()===value && value.length>0 && value.length<=max &&
    value!=='.' && value!=='..' && !/[\\/:*?"<>|\p{C}]/u.test(value) && text.includes(value)
}

export function workflowIntent(raw:Record<string,unknown>,text:string):WorkflowIntent|undefined {
  const {mode,device,query,folder,action,subject,prefix,documents}=raw
  const size=Object.keys(raw).length
  if(mode==='cancel' && size===1)return {mode}
  if(mode==='continue')return continuation(raw)
  if(mode==='browser_status' && size===1)return {mode}
  if(mode==='count' && size===4 && quotedName(subject,text) && quotedName(prefix,text,100) && typeof documents==='boolean')
    return {mode,subject,prefix,documents}
  if(mode==='file_lookup' && quotedName(query,text) && !/不要|不用|别找|取消/u.test(text)){
    // A literal title such as 翻译清单.pdf or 目录.docx is data. Keep
    // refusals in scope and still require an explicitly named parent folder.
    const command=text.replace(query,'').replace(quotedName(folder,text)?folder:'','')
    if(/举例|翻译/u.test(command))return
    if(size===2 && !/文件夹|目录/u.test(command))return {mode,query}
    if(size===3 && quotedName(folder,text))return {mode,query,folder}
  }
  const command=mode==='transfer' && quotedName(query,text) ? text.replace(query,'').replace(quotedName(folder,text)?folder:'','') : text
  if(/不要|不用|不需要|不必|别(?:再|给|帮|发|传|订|约)|不发|不传|取消|如果|假如|怎么|如何|为什么|举例|解释/u.test(text))return
  if(mode==='transfer' && quotedName(device,text,100) && quotedName(query,text) && device!==query){
    if(/^我的?$/u.test(device) || /教程|翻译|示例|并且|然后|同时|再发|也发/u.test(command))return
    if(size===3 && !/文件夹|目录/u.test(command))return {mode,target:{device,query}}
    if(size===4 && quotedName(folder,text))return {mode,target:{device,query,folder}}
  }
  if(mode==='seat' && size===2 && (action==='book'||action==='preference') &&
    /图书馆|文科馆|北馆|西馆|法律馆|金融馆|美术馆/u.test(text))return {mode,action}
}
