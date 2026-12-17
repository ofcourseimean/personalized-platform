import { listInstruction, parseList, type ListSelection } from '../../browser-connection/workflows/listSelection'
import { hasReceiptPeriod, inboxInstruction, parseInboxQuery, type InboxQuery } from '../../browser-connection/workflows/mailDate'
import { quotedName, workflowInstruction, workflowIntent, type WorkflowIntent } from './workflowIntent'
import type { AgentToolDefinition, AgentModelProvider, AgentContextSnapshot } from './types'
import type { AgentActionIntent } from './directActions'

// The router may propose capability names, never executable arguments, grants,
// paths, URLs or model-written instructions for a subsequent model.
export type IntentPlan =
  | { mode:'chat'|'schedule'|'plan' }
  | { mode:'browser'; objective?:'mail'|'page'|'followed_live'|'updates'; summary?:'unread_total'; inbox?:InboxQuery; list?:ListSelection; creator?:string }
  | { mode:'read'|'act'; tools:string[]; deviceCommand?:import('./remoteDeviceTurn').DeviceCommand }
  | { mode:'live'|'live_room'|'folder'; subject:string }
  | { mode:'clarify'; question:string; missing?:keyof typeof questions }

export type TurnPlan = IntentPlan | WorkflowIntent

const questions = {
  city:'你想查哪个城市？', person:'你指的是哪位主播？', device:'要在哪台设备上操作？',
  site:'你想查看哪个网站？', target:'你想处理哪个对象？', time:'希望在什么时候执行？',
}
const eligible = (tool: AgentToolDefinition) => !tool.name.startsWith('browser.') && !tool.name.startsWith('companion.')
const readOnly = (tool: AgentToolDefinition) => tool.risk==='read_only' ||
  tool.name==='web.search' || tool.name==='web.read_page' || tool.name==='web.read_json'

export function routeInstruction(definitions: AgentToolDefinition[], previous: string[] = [], question?: string) {
  const names=definitions.filter(eligible)
  const describe=(tool:AgentToolDefinition)=>tool.name+'（'+tool.description.slice(0,32)+'）'
  return [
    '必须返回含 route 字段的单个 JSON 对象，如 {"route":{"mode":"chat"}}。下列 mode 示例都是 route 字段的值。非网站任务无需 site 字段。按整句话和明确目标选能力，不能只执行开头的动作。候选工具名只是能力描述，不代表获得授权。',
    '闲聊、讨论、否定、假设用 {"mode":"chat"}。查询、比较、筛选用 {"mode":"read","tools":["course.list","todo.list"]}，tools 按依赖列出本次必须查询的工具，最多6个。不要把查询变成写入或导航。',
    '即时操作用 {"mode":"act","tools":["具体工具名"]}。外部窗口用 computer.takeover，除专用传文件流程外，跨设备操作用 device.run，手机和平板已经指明设备。单独打开对端应用用 open_app，在手机应用内播放、搜索等操作（包括先打开再操作）整体用一次 device.run，交给对端 assist，不用本机搜索或 plan。从对端取文件到本机用 request_file，不要反向发送本机文件。多步写入、等待和录制用 {"mode":"plan"}；安排将来执行用 {"mode":"schedule"}，查询将来日期的数据仍是 read。',
    '定时或周期性执行必须能从原话确定执行时间。只说每天、每周或无法确定具体时间时返回 {"mode":"clarify","missing":"time"}，不猜默认时间。将网站记录同步进一隅（如网络学堂作业）时，立即同步用 plan，按时同步用 schedule 或追问时间，单纯查看网页才用 browser。排除条件不等于取消整个任务。',
    '明确要求打开本地某目录用 {"mode":"folder","subject":"原话中的目录名"}，查询目录里的内容不使用此模式。明确要打开某主播直播间用 {"mode":"live_room","subject":"原话中的完整昵称"}，具体主播实时状态用 {"mode":"live","subject":"原话中的完整昵称"}。授权网站或私人账号内容用 {"mode":"browser"}，不拿公网搜索代替；私人待办、课表、文件、记忆、执行回执用对应工具。只在用户明确要求回忆时用 memory.search。',
    '缺少关键条件且上下文不能确定用 {"mode":"clarify","missing":"city|person|device|site|target|time"} 选一个。不要填可执行参数、网址、私有内容或解释。对话历史只用于补全指代，不继承执行请求。',
    '去私人网站查账号信息，包括没有“查、看”等动词的数量、状态或顺序问题，用 {"mode":"browser","objective":"mail"}（邮箱）或 {"mode":"browser","objective":"page"}（其他网站）。选择候选编号时把 site 放在 route 外层。同一用途已配置的唯一或默认站点由本机绑定，缺网站用 missing:"site"，不要重复询问对象。',
    'B 站关注列表有谁开播用 {"mode":"browser","objective":"followed_live"}，关注动态更新用 {"mode":"browser","objective":"updates"}。这两种不填站点编号。本机按已配置的服务权限绑定。查某个人是否在播仍用 live。查指定 B 站创作者的最新动态用 {"mode":"browser","objective":"page","creator":"原话中的完整昵称"}，不填站点编号。',
    inboxInstruction,
    listInstruction,
    workflowInstruction,
    '只读工具 '+names.filter(readOnly).map(describe).join(' '),
    '其他工具 '+names.filter(t=>!readOnly(t)).map(describe).join(' '),
    question ? '上轮只询问了「'+question+'」。如果本轮在补充这个条件，结合问题判断查询类型，城市补充可用 web.search 查天气。新话题按新请求处理，不能据此执行写入。' : '',
    previous.length ? '上一轮已完成的读取类型（只供追问参考） '+previous.join(' ') : '',
  ].join('\n')
}

export function validateIntent(raw:unknown, text:string, definitions: AgentToolDefinition[]):TurnPlan|undefined {
  if (!raw || typeof raw!=='object' || Array.isArray(raw)) return
  const {mode,tools,subject,missing}=raw as Record<string,unknown>
  const size=Object.keys(raw).length
  if (size===1 && (mode==='chat'||mode==='browser'||mode==='schedule'||mode==='plan')) return {mode}
  if (mode==='browser' && size===2 && 'objective' in raw && (raw.objective==='mail'||raw.objective==='page'||raw.objective==='followed_live'||raw.objective==='updates'))return {mode,objective:raw.objective}
  if(mode==='browser' && size===3 && 'objective' in raw && raw.objective==='mail' && 'inbox' in raw){
    const inbox=parseInboxQuery(raw.inbox,text)
    if(!inbox)return
    // A well-formed but ungrounded date is not permission to filter.
    // Retain only the mailbox binding and offer the scoped local tools.
    return hasReceiptPeriod(text,raw.inbox)?{mode,objective:'mail',inbox}:{mode,objective:'mail'}
  }
  if(mode==='browser' && size===3 && 'objective' in raw && raw.objective==='mail' && 'summary' in raw && raw.summary==='unread_total'){
    return hasReceiptPeriod(text)?{mode,objective:'mail'}:{mode,objective:'mail',summary:raw.summary}
  }
  if(mode==='browser' && size===3 && 'objective' in raw && raw.objective==='mail' && 'list' in raw){
    const list=parseList(raw.list)
    return list ? {mode,objective:'mail',list} : undefined
  }
  if(mode==='browser' && size===3 && 'objective' in raw && raw.objective==='page' && 'creator' in raw &&
    quotedName(raw.creator,text,40) && /^[\p{L}\p{N}_· -]{2,40}$/u.test(raw.creator) &&
    !/密码|令牌|验证码|不要|取消|别查|假如|如果/u.test(text))return {mode,objective:'page',creator:raw.creator}
  const workflow=workflowIntent(raw as Record<string,unknown>,text)
  if(workflow)return workflow
  if (size!==2) return
  if (mode==='clarify' && typeof missing==='string' && Object.hasOwn(questions,missing)) return {mode,missing:missing as keyof typeof questions,question:questions[missing as keyof typeof questions]}
  if (mode==='folder' && quotedName(subject,text) && !/别|不要|不用|假如|如何|怎么|如果|为什么|删除|清空|取消|举例/u.test(text))return {mode,subject}
  if (mode==='live_room' && /不要|取消|如果|假如|怎么|如何|别打开/u.test(text))return
  if ((mode==='live'||mode==='live_room') && typeof subject==='string' && /^[\p{L}\p{N}_· -]{2,40}$/u.test(subject) && text.includes(subject) && subject.trim()===subject) return {mode,subject}
  if (mode!=='read' && mode!=='act')return
  if (!Array.isArray(tools) || !tools.length || tools.length>6 || new Set(tools).size!==tools.length) return
  const available=definitions.filter(eligible)
  if (!tools.every(name=>available.some(tool=>tool.name===name && (mode==='act'||readOnly(tool))))) return
  if (mode==='act' && tools.every(name=>available.some(tool=>tool.name===name && readOnly(tool)))) return
  return {mode,tools}
}

// A rejected structured proposal must not silently unlock unrestricted tools.
export function checkedPlan(raw:unknown, text:string, definitions:AgentToolDefinition[]):TurnPlan {
  return validateIntent(raw,text,definitions) ?? {mode:'clarify',question:'模型返回的任务格式或能力无效，尚未执行操作。请重试。'}
}

export async function requestIntent(provider:AgentModelProvider, message:string, instruction:string,
  localTime: AgentContextSnapshot['localTime'], definitions:AgentToolDefinition[], signal?:AbortSignal,original=message) {
  const timeout=AbortSignal.timeout(12_000)
  const response=await provider.generate({
    context:{page:'intent-routing',companion:{name:'小鱼'},localTime}, tools:[],
    messages:[{role:'system',content:'只判断用户的意图，返回 {"route":{...}}。无权执行任何动作。\n'+instruction},
      {role:'user',content:message}],
  },{signal:signal?AbortSignal.any([signal,timeout]):timeout})
  signal?.throwIfAborted()
  if (response.type!=='text'||response.text.length>1024) return
  try {
    const value=JSON.parse(response.text.trim().replace(/^```(?:json)?\s*|\s*```$/giu,''))
    if (Object.hasOwn(value,'route')) return Object.keys(value).length===1 ? checkedPlan(value.route,original,definitions) : {mode:'clarify' as const,question:'模型回复中包含冲突的任务字段，尚未执行操作。'}
    if (Object.hasOwn(value,'mode')) return checkedPlan(value,original,definitions)
  } catch { /* Malformed output cannot create an action. */ }
}

export function applyIntent(plan:IntentPlan|undefined, fallback:AgentActionIntent):AgentActionIntent {
  if (!plan) return fallback
  if(plan.mode==='act' && plan.deviceCommand) return {expectsTool:true,directCall:{id:crypto.randomUUID(),name:'device.run',arguments:{...plan.deviceCommand}}}
  if (plan.mode==='live_room') return {expectsTool:true,liveRoomName:plan.subject}
  if (plan.mode==='live') return {expectsTool:true,liveStatusName:plan.subject}
  if (plan.mode==='plan'||plan.mode==='schedule') return {expectsTool:true,requiresTaskPlan:true}
  return {expectsTool:plan.mode==='read'||plan.mode==='act'}
}

export function plannedTools(plan:IntentPlan|undefined, definitions:AgentToolDefinition[]) {
  if (!plan || plan.mode==='live' || plan.mode==='live_room') return definitions
  if (plan.mode==='schedule'||plan.mode==='plan') return definitions.filter(t=>t.name==='task.create')
  if (plan.mode!=='read' && plan.mode!=='act') return []
  const allowed=new Set(plan.tools)
  if (allowed.has('web.search')) {
    allowed.add('web.read_page')
    allowed.add('web.read_json')
  }
  if (allowed.has('device.run')) allowed.add('device.list_peers')
  return definitions.filter(t=>allowed.has(t.name))
}

export class IntentExecution {
  private readonly remaining:Set<string>
  private readonly allowed:Set<string>
  private readonly writes:Set<string>
  private repaired=false
  private redirected=false
  constructor(plan:IntentPlan|undefined, tools:AgentToolDefinition[]) {
    this.writes=new Set(tools.filter(t=>!readOnly(t)).map(t=>t.name))
    this.allowed=new Set(tools.map(t=>t.name))
    this.remaining=new Set(plan?.mode==='read'||plan?.mode==='act' ? plan.tools :
      plan?.mode==='plan'||plan?.mode==='schedule' ? ['task.create'] : [])
  }
  get pending() {return this.remaining.size>0}
  get instruction() {
    return '本轮还需要核对 '+[...this.remaining].join('、')+'。先取得各项实际回执，独立查询不需要创建任务。根据本轮原话、北京时间和允许的上下文填参。不要重复已经派发的动作。缺关键参数时只问一个具体问题。'
  }
  requireRead(name:string, replace?:string) {
    if (replace) {
      this.remaining.delete(replace)
      this.allowed.delete(replace)
    }
    this.remaining.add(name)
    this.allowed.add(name)
    this.repaired=false
  }
  accept(name:string) {
    this.remaining.delete(name)
    if (this.writes.has(name)) this.allowed.delete(name)
  }
  permits(name:string) {
    if (!this.allowed.has(name)) return false
    return !this.writes.has(name) || this.remaining.values().next().value===name
  }
  redirect() {
    if (this.redirected) return false
    this.redirected=true
    return true
  }
  repair() {
    if (this.repaired) return false
    this.repaired=true
    return true
  }
}
