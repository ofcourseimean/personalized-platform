import { referencesChoice } from './continuation'
import { FILE_LIMIT } from '@yiyu/sync'
import { moduleStatus } from '../../../domain/moduleAvailability'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { getActiveDeviceLink } from '../../device-link/runtime'
import { matchDevice, refreshedPeers } from '../../device-link/presence'
import { isExactFileName } from '../../device-link/fileRequest'
import type { NativeFileEntry } from '../../device-link/authorizedFiles'
import type { AgentPermissionRequest } from './types'
import { clearTransferTurn, pending, timers, type Target, type Pending } from './transferChoices'

type Options = { signal?: AbortSignal; requestPermission?: (request: AgentPermissionRequest) => Promise<boolean> }
const clean = (value: string) => value.trim().replace(/^["“「《]|["”」》]$/gu, '')
const normalized = (value: string) => value.trim().toLowerCase().replaceAll('/', '\\')

export function outboundFile(text: string): Target | undefined {
  const match = /^(?:(?:请你|请|帮我|麻烦|替我)\s*){0,3}(?:把|将)?\s*(.+?)\s*(?:发送|发|传送|传|同步)(?:一下)?(?:到|给|至)\s*(?:我的?)?(.+?)(?:上|里)?[吧。！!]*$/u.exec(text.trim())
  if (!match || /不要|别|不发|不传|取消|如果|能否|可以吗|怎么|如何|[?？,，；;\n]/u.test(text)) return
  const device = clean(match[2])
  const source = match[1].trim().replace(/^(?:本地|电脑上?)(?:的)?/u,'')
  const scoped = /^(.+?)(?:文件夹|目录)(?:里面|里|中|内|下)?的?(.+)$/u.exec(source)
  const query = clean((scoped?.[2] ?? source).trim().replace(/^(?:这份文件|文件)[：: ]*/u, ''))
  if (!query || !device || /[\\/]/.test(query) || query.length > 180 || device.length > 100) return
  if (!scoped && !/文件|文档|试卷|[.][a-z0-9]{1,9}$|[-_][0-9]+$/iu.test(source)) return
  if (!/手机|平板|安卓|电脑|windows|pad|android/iu.test(device) &&
      !getActiveDeviceLink()?.getSnapshot().peers.some(p => p.name === device)) return
  return { query, folder: scoped ? clean(scoped[1]) : undefined, device }
}

export function ordinalIndex(text: string) {
  const result = /^(?:就|那就)?(?:发|传|选|用|要|选择)?\s*第?\s*([1-8一二三四五六七八])\s*(?:个|项|份|台|部)?(?:文件)?[吧。！!]*$/u.exec(text.trim())
  return result ? (Number(result[1]) || '一二三四五六七八'.indexOf(result[1]) + 1) - 1 : undefined
}

function prompt(channel: string, state: Pending) {
  pending.set(channel, state)
  timers.set(channel, setTimeout(() => clearTransferTurn(channel), Math.max(0, state.expires - Date.now())))
  const labels = state.files?.map(file => file.name) ?? state.devices.map(peer => peer.name)
  const items = labels.map((label, i) => {
    const duplicate = labels.indexOf(label) !== labels.lastIndexOf(label)
    const detail = state.files ? state.files[i].path : state.devices[i].id.slice(-6)
    return `${i+1}. ${label}${duplicate ? '（' + detail + '）' : ''}`
  })
  return (state.files ? '要发给「'+state.devices[0].name+'」的是哪份文件？' : '要发到哪台设备？') + '\n\n' + items.join('\n')
}

function policy() {
  const data = useLibraryStore.getState().data
  const module = moduleStatus(data.settings.modules, 'companion')
  const computer = data.companion.computer
  if (!module.enabled || !module.available || !computer?.enabled) return
  return JSON.stringify([computer.profile, computer.grants])
}

function inFolder(file: NativeFileEntry, folder?: string) {
  if (!folder) return true
  const parent = normalized(file.path).split('\\').slice(0,-1)
  if (parent.includes(normalized(folder))) return true
  return useLibraryStore.getState().data.companion.computer.grants.some(g =>
    g.mode === 'allow' && g.capability === 'file_read' && g.targetKind === 'directory' &&
    normalized(g.alias || '') === normalized(folder) &&
    normalized(file.path).startsWith(normalized(g.target).replace(/\\+$/, '') + '\\'))
}

// A choice is single-use, local to this chat lane and bound to the original device key.
export function prepareTransferTurn(text: string, channel: string, options: Options, selection?: Target | null, choice?:number) {
  const previous = pending.get(channel)
  clearTransferTurn(channel)
  const target = selection === undefined ? outboundFile(text) : selection
  if (target) return () => execute(channel, options, target)
  if (!previous) return
  if (previous.expires <= Date.now() || previous.client !== getActiveDeviceLink() || previous.policy !== policy())
    return ordinalIndex(text) === undefined ? undefined : async () => '上次的选择已失效，请重新指定文件和设备。'
  const labels = previous.files?.map(f => f.name) ?? previous.devices.map(p => p.name)
  const exact = labels.indexOf(clean(text))
  if(choice!==undefined){
    const selected=choice-1
    if(selected>=labels.length || !(exact===selected && labels.lastIndexOf(clean(text))===selected ||
        exact===-1 && referencesChoice(text,choice)))return async()=>prompt(channel,previous)
    return ()=>execute(channel,options,previous.target,previous,selected)
  }
  const index = ordinalIndex(text)
  if (index === undefined && (exact < 0 || labels.lastIndexOf(clean(text)) !== exact)) {
    if (exact >= 0 || /^第[零一二三四五六七八九十0-9]+[份台个项部]?$/u.test(text.trim()))
      return async () => prompt(channel, previous)
    return
  }
  return () => execute(channel, options, previous.target, previous, index ?? exact)
}

async function execute(channel: string, options: Options, target: Target, previous?: Pending, index = 0) {
  const client = getActiveDeviceLink()
  if (!client) return '设备联动还没连接，请先在设置里连接云中枢。'
  const signature = policy()
  if (!signature) return '请先开启小鱼的电脑能力。'
  const signal = options.signal ?? new AbortController().signal
  let offered = false
  let locating = false
  try {
    const guard = () => {
      signal.throwIfAborted()
      if (getActiveDeviceLink() !== client || policy() !== signature) throw Error('权限或连接已变化')
    }
    if (previous && (previous.client !== client || previous.policy !== signature || previous.expires <= Date.now()))
      return '上次的选择已失效，请重新指定文件和设备。'
    const snapshot = await refreshedPeers(client)
    guard()
    if (!snapshot.online) return '电脑暂时连不上云中枢，无法确认接收端状态。文件未发送。'
    const peers = snapshot.peers.filter(p => p.identity?.publicKey).map(p => structuredClone(p))
    const named = previous?.devices ?? matchDevice(peers,target.device)
    const alias = target.device.replace(/^我的?/u,'').trim()
    const devices = named.length || previous || !alias ? named : matchDevice(peers,alias)
    if (!devices.length) return '没有找到可确认的「'+target.device+'」，请提供设备联动里的设备名。'
    if (devices.length > 8) return '匹配设备较多，请在发送请求里指定完整设备名。'
    const state = { client, target, policy: signature, expires: previous?.expires ?? Date.now()+300_000, devices }
    if (!previous && devices.length > 1) return prompt(channel, state)
    const peer = devices[previous?.files ? 0 : index]
    if (!peer) return prompt(channel, state)
    const check = () => {
      guard()
      if (!peer.identity || !client.getSnapshot().peers.some(p => p.id === peer.id && p.identity?.publicKey === peer.identity?.publicKey))
        throw Error('接收设备已变化')
    }
    check()
    const { findAuthorizedFiles, readAuthorizedFileAsFile } = await import('../../device-link/authorizedFiles')
    locating = true
    const { hits, complete, directory, cancelled, trusted } = await findAuthorizedFiles(target.query, check, target.folder,
      { interactive:!!options.requestPermission, directory:previous?.directory })
    locating = false
    if (cancelled) return '已取消选择文件夹，没有读取或发送文件。'
    const rank = (file: NativeFileEntry) => {
      const name = normalized(file.name)
      const query = normalized(target.query)
      return name === query ? 0 : name.replace(/\.[^.]+$/u, '') === query ? 1 : 2
    }
    const files = hits.filter(file => inFolder(file, target.folder)).map(file => ({ ...file }))
      .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
    if (!files.length) return complete ? (trusted ? '在本机固定盘' : '在已授权的指定范围内')+'没找到「'+target.query+'」。' : '部分目录未能查完，暂未找到文件。'
    if (files.length > 8 && !previous?.files) return '匹配文件超过八份，请补充完整文件名或更具体的目录。'
    if (!previous?.files && (files.length > 1 || (trusted ? !isExactFileName(files[0].name, target.query) : !complete))) return prompt(channel,{...state,devices:[peer],files,directory})
    const selected = previous?.files ? previous.files[index] : files[0]
    if (!selected && previous) return prompt(channel, previous)
    if (!files.some(file => file.path === selected.path && file.size === selected.size && file.name === selected.name && file.modified === selected.modified))
      return '之前选的文件已经变化，请重新选择。没有发送。'
    if (selected.size > FILE_LIMIT) return '文件超过 64 MiB 的联动传输上限。'
    check()
    const name = 'device.send_file'
    const allowed = await options.requestPermission?.({
      call: { id: crypto.randomUUID(), name, arguments: { path: selected.path, device: peer.name, deviceId: peer.id.slice(-6) } },
      tool: { name, description:'把所选本机文件加密传给配对设备', inputSchema:{type:'object',properties:{}}, capability:'external',risk:'medium',scope:'none' },
    })
    if (!allowed) return '未确认发送，文件仍在本机。'
    check()
    const file = await readAuthorizedFileAsFile(selected.path, selected.name, check, directory, selected)
    check()
    if (file.size !== selected.size) return '文件大小已变化，请重新选择。没有发送。'
    const id = await client.offer(peer.id, file, undefined, { id:crypto.randomUUID(), signal, assertAllowed:check })
    offered = true
    await client.files.transfer(id, signal)
    const row = await client.row(id)
    if (row?.transfer === 'verified') return '「'+peer.name+'」已接收并校验《'+selected.name+'》。'
    if (row?.transfer === 'rejected') return '接收设备拒收了《'+selected.name+'》。'
    if (row?.transfer === 'cancelled') return '已取消传输《'+selected.name+'》。'
    if (row?.transfer === 'uploaded') return '《'+selected.name+'》已加密上传，等待「'+peer.name+'」接收。'
    return '传输尚未完成，请在设备联动中查看进度或续传。'
  } catch {
    signal.throwIfAborted()
    if (locating) return '没能完成文件查找。请检查电脑权限和接收设备后重试。文件未发送。'
    return offered ? '传输结果待核对，请先查看设备联动里的原记录。' : '未能完成发送，请检查电脑目录授权和设备联动连接。'
  }
}
