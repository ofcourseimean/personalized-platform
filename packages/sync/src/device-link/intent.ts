import { linkUrl, type LinkAction } from './protocol'
import type { DeviceLinkPeer } from './types'

export type DeviceLinkIntent =
  | { peers: DeviceLinkPeer[]; text: string; action?: LinkAction }
  | { error: string }

export function deviceLinkIntent(raw: string, peers: readonly DeviceLinkPeer[]): DeviceLinkIntent | undefined {
  const text = raw.trim().replace(/^(?:小鱼[，,：:]?\s*)/, '')
  // Address a paired device explicitly so ordinary conversation stays in its own lane.
  const lead = /^(?:帮我(?:让|在)|请(?:让|在|发给)|发给|告诉|让|在|从|给)\s*/.exec(text)
  if (!lead) return
  const request = text.slice(lead[0].length)
  const matching = peers.filter(peer => peer.name && request.startsWith(peer.name)).sort((a, b) => b.name.length - a.name.length)
  const all = /^(?:所有设备|全部设备)[：:,，\s]*/.exec(request)
  const target = matching[0]?.name
  if (!all && !target) return
  if (!all && matching.filter(peer => peer.name === target).length !== 1) return { error: '有同名设备。请在设备联动中选择目标。' }
  const chosen = all ? peers.filter(peer => peer.identity) : matching.filter(peer => peer.name === target && peer.identity)
  if (!chosen.length) return { error: '目标设备还未启用联动。请先在该设备更新并打开一隅。' }
  const rest = request.slice(all?.[0].length ?? target?.length ?? 0).replace(/^[，,:：\s]+/, '').trim()
  if (!rest) return { error: '请补充要发送的内容或交给设备的任务。' }
  if (/发给|告诉|^给/.test(lead[0])) return { peers: chosen, text: rest.replace(/^(?:发消息|发一条消息|说)[，,:：\s]*/, '') }
  const opening = /^(?:帮我|给我|上)?\s*(?:打开|启动)\s*(.+?)(?:一下)?[。！!]?$/s.exec(rest)
  if (all) return { error: '应用或文件任务需要指定一台目标设备。' }
  if (opening) return { peers: chosen, text: opening[1].trim(), action: linkUrl(opening[1].trim()) ? 'open_url' : 'open_app' }
  return { peers: chosen, text: rest.replace(/^上\s*/, ''), action: /^(?:把|发来|传|找).{0,100}(?:文件|附件|文档).{0,20}(?:发给我|传过来|给我|发送)?$/u.test(rest) ? 'request_file' : 'assist' }
}
