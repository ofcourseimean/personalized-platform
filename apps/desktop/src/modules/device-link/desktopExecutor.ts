import { invoke } from '@tauri-apps/api/core'
import { FILE_CHUNK, FILE_LIMIT, type DeviceLinkRow, type DeviceTaskOutcome, type LinkAction } from '@yiyu/sync'
import { findAuthorizedFiles, readAuthorizedFileAsFile, type NativeFileEntry } from './authorizedFiles'
import { loadDeviceLinkSettings } from './settings'
import { getActiveDeviceLink, type DeviceExecutor } from './runtime'

const native = '__TAURI_INTERNALS__' in window

function b64FromBytes(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 16_384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16_384))
  }
  return btoa(binary)
}

async function sendLocalFileBack(
  from: string, taskId: string, entry: NativeFileEntry, guard: () => void, signal?: AbortSignal,
): Promise<DeviceTaskOutcome> {
  const client = getActiveDeviceLink()
  if (!client) return { phase: 'failed', answer: '目标电脑联动客户端未就绪。' }
  if (entry.size > FILE_LIMIT) {
    return { phase: 'failed', answer: `找到了《${entry.name}》，但文件超过 64 MiB 传输上限。` }
  }
  const file = await readAuthorizedFileAsFile(entry.path, entry.name, guard)
  guard()
  const fileId = await client.offer(from, file, taskId)
  await client.files.transfer(fileId, signal)
  guard()
  const transferred = await client.row(fileId)
  if (transferred?.transfer === 'verified') {
    return { phase: 'completed', answer: `接收设备已校验《${entry.name}》。`, attachment: fileId }
  }
  if (transferred?.transfer === 'uploaded') {
    return { phase: 'submitted', answer: `已找到并上传《${entry.name}》，等待接收设备确认。`, attachment: fileId }
  }
  return { phase: 'waiting', answer: `已找到《${entry.name}》，传输暂未完成。可在「设备联动」续传。`, attachment: fileId }
}

async function runDesktopAction(
  action: LinkAction,
  goal: string,
  meta?: { from: string; taskId: string; confirmedBySender?: boolean; signal?: AbortSignal; selectedFilePath?: string },
  trustedRemote = false,
): Promise<DeviceTaskOutcome> {
  if (!native) return { phase: 'failed', answer: '此动作仅在 Windows 桌面应用中可用。' }
  const guard = () => {
    meta?.signal?.throwIfAborted()
    const settings = loadDeviceLinkSettings()
    if (trustedRemote && !settings.allowRemoteControl) throw Error('目标电脑已在跨端设置中关闭「允许其他设备自动执行」。')
    if (trustedRemote && action === 'assist' && !settings.allowRemoteAssist) throw Error('目标电脑已关闭远程代办操作。')
  }

  try {
    guard()
    if (action === 'open_app') {
      await invoke('device_link_open_app', { name: goal, trustedRemote })
      return { phase: 'submitted', answer: `已请求 Windows 打开「${goal}」。` }
    }
    if (action === 'open_url') {
      await invoke('device_link_open_url', { url: goal, trustedRemote })
      return { phase: 'submitted', answer: `已请求 Windows 打开网页：${goal}` }
    }
    if (action === 'find_file') {
      if (!meta) return { phase: 'failed', answer: '缺少发送方路由信息。' }
      const exact = meta.selectedFilePath
      if (exact) {
        const name = exact.split(/[/\\]/).pop() || 'file'
        const { hits, complete } = await findAuthorizedFiles(name, guard)
        const target = hits.find(h => h.path === exact)
        if (!target) return { phase: 'failed', answer: complete ? '未在已授权目录中找到该文件。' : '本次只搜索了部分目录，尚不能核对所选文件。' }
        return await sendLocalFileBack(meta.from, meta.taskId, target, guard, meta.signal)
      }
      const { hits, complete } = await findAuthorizedFiles(goal, guard)
      if (!hits.length) return { phase: 'failed', answer: complete
        ? `在目标电脑已授权目录中未找到包含「${goal}」的文件。`
        : '本次只搜索了部分目录，尚不能判断是否有匹配文件。' }
      if (complete && hits.length === 1) return await sendLocalFileBack(meta.from, meta.taskId, hits[0], guard, meta.signal)
      const choices = hits.slice(0, 8).map(hit => ({
        id: crypto.randomUUID(),
        label: hit.name,
        detail: hit.path.split(/[/\\]/u).at(-2),
        path: hit.path,
      }))
      return {
        phase: 'waiting',
        answer: `${complete ? '在目标电脑找到' : '在已查目录中找到'} ${hits.length} 个匹配文件。${complete ? '请选出要传回的文件。' : '搜索范围有限，请先核对并选择要传回的文件。'}`,
        choices: choices.map(({ id, label, detail }) => ({ id, label, detail })),
        localChoicePaths: Object.fromEntries(choices.map(choice => [choice.id, choice.path])),
      }
    }
    if (action === 'browser_query' || action === 'assist') {
      if (action === 'assist' && trustedRemote && !meta?.confirmedBySender) {
        return { phase: 'failed', answer: '跨端电脑代办必须先在发起设备确认后才能执行。' }
      }
      const { sendRemoteCompanionTurn } = await import('../companion/remoteCompanionTurn')
      guard()
      return await sendRemoteCompanionTurn(goal, {
        action, signal: meta?.signal, assertAllowed: guard,
        requestPermission: async ({ tool }) => {
          if (tool.computer?.destructive || tool.capability === 'delete' || tool.risk === 'high' || tool.risk === 'critical') return false
          return action === 'browser_query' ? tool.name.startsWith('browser.') || tool.name.startsWith('web.') : Boolean(meta?.confirmedBySender)
        },
        requestPrivacyReview: async () => false,
      })
    }
    return { phase: 'failed', answer: '此设备暂不支持该操作。' }
  } catch (error) {
    return { phase: 'failed', answer: error instanceof Error ? error.message : String(error) }
  }
}

export const desktopExecutor: DeviceExecutor = {
  platform: native ? 'windows' : 'preview',
  actions: native ? ['open_app', 'open_url', 'find_file', 'browser_query', 'assist', 'request_file'] : ['request_file'],
  run: (action, goal, meta) => runDesktopAction(action, goal, meta, false),
  autoExecute: (task, from, taskId, signal, _progress, _expires, selectedFilePath) =>
    runDesktopAction(task.action, task.goal, { from, taskId, confirmedBySender: task.confirmedBySender, signal, selectedFilePath }, true),
  autoReceiveFile: (row: DeviceLinkRow) => {
    const settings = loadDeviceLinkSettings()
    if (!settings.autoDownloadFiles || row.payload.type !== 'file') return false
    return row.payload.size <= settings.autoDownloadLimitMb * 1024 * 1024
  },
  save: native
    ? async (name, blob, row) => {
        const id = row.route.id
        const settings = loadDeviceLinkSettings()
        try {
          for (let offset = 0; offset < Math.max(1, blob.size); offset += FILE_CHUNK) {
            const chunkBytes = blob.size === 0 ? new Uint8Array(0) : new Uint8Array(await blob.slice(offset, offset + FILE_CHUNK).arrayBuffer())
            await invoke('device_link_stage_file', {
              id,
              name,
              chunkB64: b64FromBytes(chunkBytes),
            })
            if (blob.size === 0) break
          }
          return await invoke<string>('device_link_commit_file', {
            id,
            directory: settings.receiveDir || null,
          })
        } catch (error) {
          await invoke('device_link_discard_file', { id }).catch(() => undefined)
          throw error
        }
      }
    : undefined,
  openSaved: native
    ? async (path, revealInFolder = false) => {
        const settings = loadDeviceLinkSettings()
        await invoke('device_link_open_saved_file', {
          path,
          directory: settings.receiveDir || null,
          revealInFolder,
        })
      }
    : undefined,
}
