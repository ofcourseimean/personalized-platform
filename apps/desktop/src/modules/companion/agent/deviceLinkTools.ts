import { matchDevice, recentlyActive, refreshedPeers } from '../../device-link/presence'
import type { DeviceLinkRow, LinkAction } from '@yiyu/sync'
import { getActiveDeviceLink, getRecentMirroredNotifications } from '../../device-link/runtime'
import type { AgentTool } from './toolRegistry'
import type { AgentToolCall } from './types'
import { object } from '../replies/safety'

const emptySchema = { type: 'object' as const, properties: {}, additionalProperties: false }

async function pickPeer(action: LinkAction, targetDevice?: string) {
  const client = getActiveDeviceLink()
  if (!client) throw new Error('跨端联动尚未连接。请先在设置中连接私人云中枢。')
  const snapshot = await refreshedPeers(client)
  if (!snapshot.online) throw Error('本机暂未连通云中枢，无法确认其他设备状态。')
  const peers = snapshot.peers.filter(p => p.identity)
  if (!peers.length) throw new Error('当前没有已配对且启用了联动的其他设备。')
  if (!targetDevice?.trim()) {
    const capable = peers.filter(peer => peer.identity?.actions.includes(action))
    if (capable.length === 1) return { client, peer: capable[0] }
    if (!capable.length) throw Error('已配对设备均未开启这项操作。')
    const online = capable.filter(peer => snapshot.online && recentlyActive(peer))
    if (online.length === 1) return { client, peer: online[0] }
    const choices = online.length ? online : capable
    const names = choices.map(p => `${p.name}（${p.identity?.platform ?? 'device'}）`).join('、')
    throw new Error(`有多台设备可执行这项操作（${names}），请指定要操作哪一台设备。`)
  }
  const partial = matchDevice(peers, targetDevice)
  if (partial.length === 1) return { client, peer: partial[0] }
  if (partial.length > 1) throw new Error(`有多个设备名称匹配「${targetDevice}」：${partial.map(p => p.name).join('、')}`)
  throw new Error(`找不到名为「${targetDevice}」的已配对设备；可用设备：${peers.map(p => p.name).join('、')}`)
}

// Resolve the actual recipient before displaying the prompt. Execution looks
// it up again, so a replacement device cannot inherit this confirmation.
export async function prepareAssist(call:AgentToolCall, message:string) {
  const args=object(call.arguments)
  if (call.name!=='device.run' || args.action!=='assist')return
  const device=typeof args.device==='string'?args.device.trim():''
  if (!device || !message.includes(device) || message!==args.goal || message.length>2000)
    throw Error('代办内容或设备与本轮原话不符，尚未派发。')
  const { client, peer }=await pickPeer('assist',device)
  const platform=/^(手机|平板|安卓|android)$/iu.test(device)?'android':/^(电脑|PC|windows)$/iu.test(device)?'windows':undefined
  if (platform ? peer.identity?.platform!==platform : device!==peer.name)
    throw Error('代办目标与原话不符，尚未派发。')
  if (!peer.identity?.actions.includes('assist'))throw Error(peer.name+' 尚未开启小鱼代办，无法在应用内操作。')
  const id=peer.id, key=peer.identity.publicKey
  return {
    prompt:{...call,arguments:{...args,device:peer.name}},
    matchesApprovedPeer:(recipient:string, publicKey:string, goal:string)=>
      client===getActiveDeviceLink() && id===recipient && key===publicKey && message===goal,
  }
}

function taskSummary(task: DeviceLinkRow, file?: DeviceLinkRow) {
  return {
    taskId: task.route.id,
    action: task.payload.type === 'task' ? task.payload.action : undefined,
    phase: task.phase,
    answer: task.answer ?? '',
    choices: task.choices,
    file: file?.payload.type === 'file'
      ? {
          name: file.payload.name,
          size: file.payload.size,
          transfer: file.transfer,
          savedPath: file.transfer === 'verified' ? file.savedPath : undefined,
        }
      : undefined,
  }
}

export function createDeviceLinkTools(): AgentTool[] {
  return [
    {
      definition: {
        name: 'device.list_peers',
        description: '列出当前已配对的其他设备名称、平台类型、最近心跳及支持的操作。online=null 表示未知，不能据此断言离线或不能传文件。',
        inputSchema: emptySchema,
        capability: 'read',
        risk: 'read_only',
        scope: 'none',
      },
      execute: async () => {
        const client = getActiveDeviceLink()
        if (!client) return { connected: false, peers: [] }
        const snapshot = await refreshedPeers(client)
        const now = Date.now()
        const peers = snapshot.peers
          .filter(p => p.identity)
          .map(p => ({
            id: p.id,
            name: p.name,
            platform: p.identity?.platform,
            online: snapshot.online && recentlyActive(p, now) ? true : null,
            status: !snapshot.online ? '本机暂未连通中枢' : recentlyActive(p, now) ? '在线' : '近期心跳未确认，不能判定离线',
            actions: p.identity?.actions ?? [],
          }))
        return { connected: snapshot.online, online: snapshot.online, peers }
      },
    },
    {
      definition: {
        name: 'device.notifications',
        description: '读取近期从手机/平板同步过来的微信、QQ 等第三方应用消息通知摘要。可按应用名（如微信、QQ）或关键词筛选。',
        inputSchema: {
          type: 'object',
          properties: {
            app: { type: 'string', description: '可选应用筛选，如 微信 或 QQ' },
            query: { type: 'string', description: '可选发信人或内容关键词' },
            limit: { type: 'number', minimum: 1, maximum: 30, description: '返回条数，默认 10' },
          },
          additionalProperties: false,
        },
        capability: 'read',
        risk: 'read_only',
        scope: 'none',
      },
      execute: (args) => {
        const appNeedle = typeof args.app === 'string' ? args.app.trim().toLowerCase() : ''
        const queryNeedle = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
        const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(30, Math.round(args.limit))) : 10
        const rows = getRecentMirroredNotifications(50).filter(row => {
          if (row.payload.type !== 'notification') return false
          if (appNeedle && !row.payload.app.toLowerCase().includes(appNeedle) && !row.payload.pkg.toLowerCase().includes(appNeedle)) return false
          if (queryNeedle && !`${row.payload.title} ${row.payload.text}`.toLowerCase().includes(queryNeedle)) return false
          return true
        })
        return rows.slice(0, limit).map(row => {
          const p = row.payload as Extract<typeof row.payload, { type: 'notification' }>
          return {
            id: row.route.id,
            app: p.app,
            sender: p.title,
            text: p.text,
            time: new Date(p.at).toLocaleString('zh-CN'),
            canReply: p.canReply,
          }
        })
      },
    },
    {
      definition: {
        name: 'device.task_status',
        description: '查询本机已发起的跨设备任务进度。使用 device.run 返回的 taskId，命令仍在等待时也可使用。只查询已有任务。',
        inputSchema: {
          type: 'object', properties: { taskId: { type: 'string', minLength: 1 } },
          required: ['taskId'], additionalProperties: false,
        },
        capability: 'read', risk: 'read_only', scope: 'none',
      },
      execute: async args => {
        const client = getActiveDeviceLink()
        if (!client) throw Error('跨端联动尚未连接。')
        const { task, file } = await client.taskProgress(String(args.taskId))
        return taskSummary(task, file)
      },
    },
    {
      definition: {
        name: 'device.choose_file',
        description: '在用户明确选择后，继续发送之前查到的那个文件。taskId 和 choice 必须来自该次匹配结果。先前只说查找时不要自行选择。',
        inputSchema: {
          type: 'object',
          properties: { taskId: { type: 'string', minLength: 1 }, choice: { type: 'string', minLength: 1 } },
          required: ['taskId', 'choice'], additionalProperties: false,
        },
        capability: 'external', risk: 'low', scope: 'none',
      },
      execute: async (args, _services, context) => {
        if (!context.confirmed) throw Error('请核对所选文件并确认发送。')
        const client = getActiveDeviceLink()
        if (!client) throw Error('跨端联动尚未连接。')
        const id = await client.chooseTaskFile(String(args.taskId), String(args.choice), context.signal)
        const { task, file } = await client.waitForTask(id, { signal: context.signal, timeoutMs: 60_000 })
        return taskSummary(task, file)
      },
    },
    {
      definition: {
        name: 'device.run',
        description: '让另一台已配对设备执行跨端操作。request_file 向手机或平板请求文件传回本机，goal 保留原文请求和顺序，需对端选取并确认。find_file 按名称查找文件，goal 只填原文文件名，指定目录时用 目录名/文件名。受信任工作站搜索固定盘，唯一精确匹配自动回传，open_app 只打开应用，指定应用内的操作（包括播放、搜索）整体用 assist，device 填原文设备，goal 必须是本轮原话。open_url 请求打开 HTTPS 网页，browser_query 只查询网页，下载附件和其他软件操作使用需要确认的 assist。必须依据 phase 回答，submitted 仅表示已发出，waiting 表示等待或需要用户补充，uncertain 表示结果待核对。查询已有任务用 device.task_status。有候选项时请让用户选择，再用 device.choose_file 续接。',
        inputSchema: {
          type: 'object',
          properties: {
            device: { type: 'string', description: '目标设备名称（只有一台其他设备时可省略）' },
            action: { type: 'string', enum: ['request_file', 'find_file', 'open_app', 'open_url', 'browser_query', 'assist'], description: '跨端操作类型' },
            goal: { type: 'string', minLength: 1, description: '文件名关键词、应用名称、HTTPS 网址或完整任务描述' },
          },
          required: ['action', 'goal'],
          additionalProperties: false,
        },
        capability: 'external',
        risk: 'low',
        scope: 'none',
      },
      execute: async (args, _services, context) => {
        const action = String(args.action) as LinkAction
        const goal = String(args.goal).trim()
        const { client, peer } = await pickPeer(action, typeof args.device === 'string' ? args.device : undefined)
        if (!peer.identity?.actions.includes(action)) {
          throw new Error(`${peer.name} 当前未开启「${action}」能力。`)
        }
        if (action === 'assist' && !context.confirmed) {
          throw new Error('跨端代办需要你在本设备确认后才能发往目标设备执行。')
        }
        if (action === 'assist' && context.matchesApprovedPeer && !context.matchesApprovedPeer(peer.id,peer.identity.publicKey,goal)) {
          throw Error('目标设备或任务已变化，请重新确认。')
        }
        const { task, file } = await client.sendTaskAndWait(
          peer.id,
          { action, goal, ...(action === 'assist' ? { confirmedBySender: true } : {}) },
          { timeoutMs: action === 'request_file' ? 12_000 : action === 'assist' || action === 'browser_query' ? 120_000 : 60_000, ...(context.signal ? { signal: context.signal } : {}) },
        )
        return {
          device: peer.name,
          ...taskSummary(task, file),
        }
      },
    },
  ]
}
