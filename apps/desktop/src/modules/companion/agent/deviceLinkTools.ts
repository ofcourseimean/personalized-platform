import type { LinkAction } from '@yiyu/sync'
import { getActiveDeviceLink, getRecentMirroredNotifications } from '../../device-link/runtime'
import type { AgentTool } from './toolRegistry'

const emptySchema = { type: 'object' as const, properties: {}, additionalProperties: false }

function pickPeer(targetDevice?: string) {
  const client = getActiveDeviceLink()
  if (!client) throw new Error('跨端联动尚未连接。请先在设置中连接私人云中枢。')
  const peers = client.getSnapshot().peers.filter(p => p.identity)
  if (!peers.length) throw new Error('当前没有已配对且启用了联动的其他设备。')
  if (!targetDevice?.trim()) {
    if (peers.length === 1) return { client, peer: peers[0] }
    const names = peers.map(p => `${p.name}（${p.identity?.platform ?? 'device'}）`).join('、')
    throw new Error(`有多台已配对设备（${names}），请指定要操作哪一台设备。`)
  }
  const needle = targetDevice.trim().toLowerCase()
  const exact = peers.filter(p => p.name.toLowerCase() === needle || p.id.toLowerCase() === needle)
  if (exact.length === 1) return { client, peer: exact[0] }
  const partial = peers.filter(p => p.name.toLowerCase().includes(needle) || p.identity?.platform.toLowerCase() === needle)
  if (partial.length === 1) return { client, peer: partial[0] }
  if (partial.length > 1) throw new Error(`有多个设备名称匹配「${targetDevice}」：${partial.map(p => p.name).join('、')}`)
  throw new Error(`找不到名为「${targetDevice}」的已配对设备；可用设备：${peers.map(p => p.name).join('、')}`)
}

export function createDeviceLinkTools(): AgentTool[] {
  return [
    {
      definition: {
        name: 'device.list_peers',
        description: '列出当前已配对的其他设备名称、平台类型、是否在线以及支持执行的跨端操作。',
        inputSchema: emptySchema,
        capability: 'read',
        risk: 'read_only',
        scope: 'none',
      },
      execute: () => {
        const client = getActiveDeviceLink()
        if (!client) return { connected: false, peers: [] }
        const now = Date.now()
        const peers = client.getSnapshot().peers
          .filter(p => p.identity)
          .map(p => ({
            id: p.id,
            name: p.name,
            platform: p.identity?.platform,
            online: now - p.seen < 45_000,
            actions: p.identity?.actions ?? [],
          }))
        return { connected: true, online: client.getSnapshot().online, peers }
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
        name: 'device.run',
        description: '让另一台已配对设备自动执行跨端操作并等待结果或传回文件：find_file（在目标设备已授权目录查找文件并自动回传）、open_app（打开应用）、open_url（打开 HTTPS 网页）、browser_query（用目标设备专用浏览器查询或下载附件）、assist（由目标设备上的小鱼接手多步软件操作并回传结论）。当目标设备在另一端查到多个同名文件返回 choices 时，可根据用户选择传 goal="path:..." 再调用一次。',
        inputSchema: {
          type: 'object',
          properties: {
            device: { type: 'string', description: '目标设备名称（只有一台其他设备时可省略）' },
            action: { type: 'string', enum: ['find_file', 'open_app', 'open_url', 'browser_query', 'assist'], description: '跨端操作类型' },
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
        const { client, peer } = pickPeer(typeof args.device === 'string' ? args.device : undefined)
        if (!peer.identity?.actions.includes(action)) {
          throw new Error(`${peer.name} 当前未开启「${action}」能力。`)
        }
        if (action === 'assist' && !context.confirmed) {
          throw new Error('跨端代办需要你在本设备确认后才能发往目标设备执行。')
        }
        const { task, file } = await client.sendTaskAndWait(
          peer.id,
          { action, goal, ...(action === 'assist' ? { confirmedBySender: true } : {}) },
          { timeoutMs: action === 'assist' || action === 'browser_query' ? 120_000 : 60_000 },
        )
        return {
          device: peer.name,
          action,
          phase: task.phase,
          answer: task.answer ?? '',
          choices: task.choices,
          file: file?.payload.type === 'file'
            ? {
                name: file.payload.name,
                size: file.payload.size,
                transfer: file.transfer,
                savedPath: file.savedPath,
              }
            : undefined,
        }
      },
    },
  ]
}
