import type { IntentPlan, TurnPlan } from './intentPlan'
import { inlineText, object, text } from '../replies/safety'
import { downloadPermissionHint } from '../../device-link/fileRequestHint'

export type DeviceCommand = { device:string; action:'open_app'|'request_file'|'assist'; goal:string }
type DevicePlan=Extract<IntentPlan,{mode:'read'|'act'|'clarify'}>
type Draft = { device?:string; goal?:string; expires:number }
const drafts = new Map<string,Draft>()
export function forgetDeviceTurn(channel:string) { drafts.delete(channel) }

// Only bind unambiguous, immediate commands. The model can propose tools but
// can't inject arguments into this path. Ambiguous prose stays with the router.
const appName = (value:string) => /^[\p{L}\p{N}][\p{L}\p{N} _+-]{0,47}$/u.test(value) &&
  !/手机|平板|安卓|然后|再把|并且|之后|打开|启动|运行|告诉|帮我|今天|明天|天气|查一下|发给|传给|预约|我想|谢谢|拒绝|改成|播放(?!器)|现在|那就|提醒|看看|查查|搜索|发消息|^(?:no|stop|cancel)$|文件|下载目录|网页|网址|网站|浏览器里|怎么|如何|为什么|不要|取消|算了|停止|不用|别开|没事|[吗呢么嘛]$|^(?:手机|平板|安卓|设备|那个|它|应用|软件)$/iu.test(value)

function appLabel(value:string){
  return value.trim().replace(/(?:一下)?(?:吧|谢谢|就好)?$/u,'').trim()
    .replace(/(?:应用程序|应用|软件|客户端|\s+app)$/iu,'').trim()
}

function requestedFile(command:string) {
  const match=command.match(/^(?:把|将|从|在|让|向|请求|取回|拿回|传回|发来|传来|获取|接收|下载|给我)?(?:我的?)?(手机|平板|安卓)(?:上|中|里)?的?(.{1,110})$/u)
  if (!match || /不要|别发|别传|取消|删除|然后|如果|明天|定时|[？?，,；;]/u.test(command))return
  if (!/文件|附件|文档|下载|照片|图片|视频|\.pdf|\.docx?/iu.test(match[2]))return
  if (/(?:发|传|发送|拿|取|拷贝|复制|带)(?:一下)?(?:给我|回来|过来|回本机|到(?:我的?)?(?:电脑|本机|这里|这台电脑|当前对话)(?:里|上)?)(?:吧)?$|(?:发我|传我|回传|传回|发回)$|^(?:取回|拿回|传回|发来|传来|获取|接收|请求)|^(?:向|让)(?:我的?)?(?:手机|平板|安卓)(?:请求|回传|传回|发来|发我|传我)/u.test(command))
    return match[1]
}

// Keep the whole app operation together. App resolution and execution belong
// to the receiving device. We only need an explicit device and an action here.
function appOperation(command:string) {
  const match=/^(?:(?:打开|启动|运行)(?:一下)?|在|用|让|把)?\s*(?:我的?)?(手机|平板|安卓)(?:上|里|中)?的?\s*(.+)$/u.exec(command)
  if (!match || /[?？\n]|不要|别(?:开|帮|播|放|搜)|取消|不用|如果|假如|怎么|如何|为什么|明天|定时|提醒我|预约|[吗呢么嘛]$|发消息|发给|转账|支付(?!宝)|删除/u.test(command)) return
  const rest=match[2].replace(/^(?:帮我|给我)?(?:打开|启动|运行)(?:一下)?\s*/u,'')
  // The app name must precede either the in-app verb or a second step.
  if (/^.+?(?:播放(?!器)|放一?首|听一?首|放歌|听歌|暂停|切歌|下一首|上一首|搜索|搜一?下|搜一搜|查找|查询|点开|点击|切换到|进入|查看|筛选|排序|浏览(?!器)|刷新|展开|(?:里|中|内)搜|然后|接着|并且|再打开|并打开)/u.test(rest)) return match[1]
}

export function remoteDeviceTurn(raw:string,channel:string,allowDraft:boolean,preview=false):DevicePlan|undefined {
  const draft=drafts.get(channel)
  if(!preview) drafts.delete(channel)
  const command=raw.trim().replace(/^(?:(?:请(?!求)|帮我|麻烦|帮忙|替我|给我)\s*)+/u,'').replace(/[。！!]\s*$/u,'').trim()
  const act=(device:string,action:DeviceCommand['action'],goal:string):DevicePlan =>
    ({mode:'act',tools:['device.run'],deviceCommand:{device,action,goal}})
  if (allowDraft && draft && draft.expires>Date.now()) {
    if (draft.goal && /^(?:手机|平板|安卓)$/u.test(command)) return act(command,'open_app',draft.goal)
    const answer=appLabel(command.replace(/^(?:打开|启动)\s*/u,''))
    if (draft.device && answer.length<=24 && appName(answer))
      return act(draft.device,'open_app',answer)
  }
  const source=requestedFile(command)
  if(source)return act(source,'request_file',raw.trim())
  const target=appOperation(command)
  if(target)return act(target,'assist',raw.trim())
  const match=command.match(/^(?:在|用|让|把)?(?:我的?)?(手机|平板|安卓|另一台设备|其他设备)(?:上|里|中)?(?:帮我)?\s*(?:打开|启动|运行)(?:一下)?\s*(.*)$/u)
    ?? command.match(/^(?:打开|启动|运行)(?:一下)?\s*(?:我的?)?(手机|平板|安卓|另一台设备|其他设备)(?:上|里|中)?的?\s*(.*)$/u)
    ?? command.match(/^(?:在|用)?(?:我的?)?(手机|平板|安卓)(?:上|里|中)?把\s*(.+?)\s*(?:打开|启动|运行)(?:一下)?(?:吧)?$/u)
    ?? command.match(/^把(?:我的?)?(手机|平板|安卓)(?:上|里|中)?的?\s*(.+?)\s*(?:打开|启动|运行)(?:一下)?(?:吧)?$/u)
  if (!match) return
  const device=match[1].endsWith('设备')?undefined:match[1]
  const goal=appLabel(match[2])
  if (goal && !appName(goal)) return
  if (device && goal) return act(device,'open_app',goal)
  if (!goal && !/(?:上|里|中)(?:打开|启动|运行)(?:一下)?$|(?:应用|软件|客户端)$/u.test(command)) return
  if (allowDraft && !preview) drafts.set(channel,{goal,device,expires:Date.now()+90_000})
  if(!allowDraft)return {mode:'clarify',question:'请在同一条指令里写明设备和应用名称。'}
  return {mode:'clarify',missing:device?'target':'device',question:device?'要在'+device+'上打开哪个应用？':'要在哪台设备上打开「'+goal+'」？'}
}

// A local match supplies a hint, not an authorization. Only a valid tool
// route may consume the binding. A mistaken clarification gets one repair.
export function deviceBinding(raw:string,channel:string,allowDraft:boolean){
  const candidate=remoteDeviceTurn(raw,channel,allowDraft,true)
  if(!candidate)return
  const complete=candidate.mode==='act'
  const assist=complete && candidate.deviceCommand?.action==='assist'
  const run=(plan?:TurnPlan)=>plan?.mode==='act' && plan.tools.includes('device.run') && plan.tools.every(t=>t==='device.run'||t==='device.list_peers')
  const hint=complete
    ? '原文或本会话上一轮的缺项补充中有设备和目标候选，可能对应 '+candidate.deviceCommand?.action+'。设备类别足以定位，重名由本机判断。'
    : '可能在请求远端打开应用，尚缺'+(candidate.mode==='clarify' && candidate.missing==='device'?'设备':'应用名称')+'。'
  return {
    instruction:'\n'+hint+(assist?'打开后播放、搜索等属于同一条对端应用操作，未指定曲名的播放也可以交给对端。不要拆成计划、网页或本机操作。':'')+'仍需独立判断是否要求立即执行。确实要执行且目标齐全时返回 {"mode":"act","tools":["device.run"]}。讨论、否定、插话或取消不能沿用该动作。',
    repair(plan?:TurnPlan,site=false){
      if(assist && (site || plan?.mode==='browser'||plan?.mode==='plan'||plan?.mode==='read'||plan?.mode==='act'&&!run(plan)||plan?.mode==='clarify'&&plan.missing==='site'))return true
      return complete && ((plan?.mode==='clarify' && (plan.missing==='device'||plan.missing==='target')) ||
        plan?.mode==='transfer' || (plan?.mode==='read' && plan.tools.length===1 && plan.tools[0]==='device.list_peers'))
    },
    resolve(plan?:TurnPlan,site=false){
      if(!site && (run(plan) ||
        (!complete && plan?.mode==='clarify' && (plan.missing==='target'||plan.missing==='device'))))
        return remoteDeviceTurn(raw,channel,allowDraft)
      if(this.repair(plan,site))return {mode:'clarify' as const,question:'没有核对清楚跨设备操作，尚未派发。'}
    },
  }
}

export function deviceReceipt(data:unknown) {
  const row=object(data), file=object(row.file)
  const peer=inlineText(text(row.device,60)??'目标设备')
  const note=text(row.answer,300)
  if(row.action==='assist'){
    const phases:Record<string,string>={queued:'已排队',received:'已接收，等待执行',running:'正在执行',waiting:'等待处理',
      submitted:'已提交，尚未核实结果',uncertain:'执行结果待核实',failed:'执行失败',expired:'任务已过期',cancelled:'任务已取消'}
    if(row.phase==='completed' && note)return peer+' · '+inlineText(note)
    const phase=text(row.phase)
    return peer+' · '+(phase && Object.hasOwn(phases,phase)?phases[phase]:'尚未核实结果')+(note?'。'+inlineText(note):'。')
  }
  if(row.action==='request_file'){
    if(row.phase==='cancelled')return peer+'已取消这次文件请求。'
    if(row.phase==='expired')return '文件请求已过期，请重新发起。'
    if(row.phase==='failed'||row.phase==='uncertain')return peer+'的文件还没有确认收到。'+(note?inlineText(note):'')
    if(row.phase==='completed' && file.transfer==='verified' && typeof file.size==='number' && file.size>0 && text(file.savedPath))
      return '已收到并校验「'+inlineText(text(file.name)??'文件')+'」，保存位置为 '+inlineText(String(file.savedPath))+'。'
    if(row.phase==='waiting' && note===downloadPermissionHint)return note
    if(row.phase==='waiting'||row.phase==='received'||row.phase==='running')
      return '已向'+peer+'请求文件。请在该设备的「跨端联动 → 快传」核对文件并确认回传。'
    if(row.phase==='completed'||row.phase==='submitted')return '文件暂未确认保存，请在「跨端联动」查看接收进度。'
  }
  if(row.phase==='waiting' && row.action==='open_app' && (!note || note.startsWith('仍在等待目标设备回执')))
    return '还没收到'+peer+'的启动回执。请解锁并打开一隅，查看「跨端联动」里的待处理任务。要连续接收指令，请在跨端设置中开启后台在线。'
  return peer+' · '+(note?inlineText(note):'还没有可核对的执行回执。')
}
