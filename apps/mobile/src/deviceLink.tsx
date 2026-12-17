import { useLayoutEffect } from 'react'
import { AndroidLinkSettings } from './AndroidLinkSettings'
import { fileRequestHint } from '../../desktop/src/modules/device-link/fileRequestHint'
import {
  decode,
  encode,
  fetchTransport,
  finalTaskPhase,
  LINK_PATH,
  FILE_CHUNK,
  type DeviceTaskOutcome,
  type LinkCryptoProvider,
  type LinkEnvelope,
  type NativeFileReceipt,
  type Transport,
  type SyncConfig,
} from '@yiyu/sync'
import { DeviceLinkDesk } from '../../desktop/src/modules/device-link/DeviceLinkDesk'
import { useDeviceLink, useLinkView, type DeviceExecutor } from '../../desktop/src/modules/device-link/runtime'
import type { MobileNative } from './native'

type NativeResult = { id: string; status: DeviceTaskOutcome['phase'] | 'received' | 'running'; note: string }
const nativeTerminal = (status: NativeResult['status']): status is Exclude<DeviceTaskOutcome['phase'], 'waiting'> => finalTaskPhase(status)
function bytesToBase64(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 16_384) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 16_384))
  }
  return btoa(binary)
}

function makeNativeCrypto(bridge: MobileNative): LinkCryptoProvider {
  return {
    getPublicKey() {
      const pub = bridge.linkPublicKey?.() ?? ''
      if (!pub) throw Error('未能获取手机原生联动密钥。')
      return pub
    },
    seal(peerId, peerPublicKey, aad, data) {
      const raw = bridge.linkSeal?.(peerId, peerPublicKey, encode(aad), encode(data)) ?? ''
      if (!raw) throw Error('原生联动加密失败。')
      return JSON.parse(raw) as { iv: string; body: string }
    },
    open(peerId, peerPublicKey, aad, packet) {
      const raw = bridge.linkOpen?.(peerId, peerPublicKey, encode(aad), packet.iv, packet.body) ?? ''
      if (!raw) throw Error('原生联动解密失败。')
      const parsed = JSON.parse(raw) as { data?: string }
      if (!parsed.data) throw Error('原生联动解密结果为空。')
      return decode(parsed.data)
    },
  }
}

function waitForNative(id: string, start: () => void, timeout = 15_000, options?: {
  signal: AbortSignal
  cancel: () => void
  progress: (result: NativeResult) => void
}) {
  return new Promise<NativeResult>((resolve, reject) => {
    const clean = () => {
      window.removeEventListener('yiyu-device-link', receive)
      options?.signal.removeEventListener('abort', onAbort)
      window.clearTimeout(timer)
    }
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<NativeResult>).detail
      if (detail?.id !== id) return
      if (options && !nativeTerminal(detail.status)) {
        options.progress(detail)
        return
      }
      clean()
      resolve(detail)
    }
    const onAbort = () => {
      clean()
      options?.cancel()
      reject(new DOMException('已取消手机代办。', 'AbortError'))
    }
    const timer = window.setTimeout(() => { clean(); reject(Error('手机端回执尚未送达，请在联动记录中查看。')) }, timeout)
    window.addEventListener('yiyu-device-link', receive)
    if (options?.signal.aborted) { onAbort(); return }
    options?.signal.addEventListener('abort', onAbort, { once: true })
    try { start() } catch (error) { clean(); reject(error) }
  })
}

function transportWithNativeInbox(bridge?: MobileNative): Transport {
  if (!bridge?.linkBufferedEvents || !bridge.linkAcknowledgeBufferedEvents) return fetchTransport
  return async (url, path, token, body, options) => {
    const request = body as { operation?: string; ack?: string[]; wait?: number }
    if (path !== LINK_PATH || request?.operation !== 'poll') return fetchTransport(url, path, token, body, options)
    const buffered = JSON.parse(bridge.linkBufferedEvents!()) as LinkEnvelope[]
    const result = await fetchTransport(url, path, token, buffered.length ? { ...request, wait: 0 } : body, options) as { events?: LinkEnvelope[] }
    const ack = request.ack ?? []
    if (ack.length) bridge.linkAcknowledgeBufferedEvents!(JSON.stringify(ack))
    if (!buffered.length || !Array.isArray(result.events) || result.events.length > 16) return result
    const events = new Map<string, LinkEnvelope>()
    buffered.filter(envelope => !ack.includes(envelope.id)).forEach(envelope => events.set(envelope.id, envelope))
    result.events.forEach(envelope => events.set(envelope.id, envelope))
    return { ...result, events: [...events.values()].slice(0, 16) }
  }
}

function makeExecutor(bridge?: MobileNative): DeviceExecutor {
  const hasNativeCrypto = Boolean(bridge?.linkPublicKey && bridge?.linkSeal && bridge?.linkOpen)
  const actions = bridge?.linkRun
    ? [
        'open_app' as const,
        'open_url' as const,
        'request_file' as const,
        ...(bridge.linkReplyNotification ? ['notify_reply' as const] : []),
        ...(bridge.linkCapabilities?.() === 'assist' ? ['assist' as const] : []),
      ]
    : ['request_file' as const]

  const run: DeviceExecutor['run'] = async (action, goal, meta) => {
    if (!bridge?.linkRun) return { phase: 'failed', answer: '请在手机或平板的一隅应用内执行。' }
    const id = crypto.randomUUID()
    const timeout = action === 'assist' ? 120_000 : 15_000
    const result = await waitForNative(id, () => {
      if (bridge.linkRunConfirmed) bridge.linkRunConfirmed(id, action, goal, Boolean(meta?.confirmedBySender))
      else bridge.linkRun?.(id, action, goal)
    }, timeout)
    return { phase: result.status === 'running' || result.status === 'received' ? 'waiting' : result.status, answer: result.note }
  }

  return {
    platform: bridge?.linkRun ? 'android' : 'preview',
    actions,
    crypto: hasNativeCrypto && bridge ? makeNativeCrypto(bridge) : undefined,
    autoReceiveFile: () => true,
    cancelNativeTask: bridge?.linkCancelTask ? (id, from) => { bridge.linkCancelTask!(id, from) } : undefined,
    run,
    autoExecute: bridge?.linkRun
      ? async (task, from, taskId, signal, reportProgress, expires) => {
          if (task.action === 'request_file') {
            return fileRequestHint(task.goal, () => bridge.linkDownloadAccess?.() ?? 'unsupported')
          }
          if (task.action === 'assist' && !task.confirmedBySender) {
            return { phase: 'failed', answer: '请先在发起设备确认本次手机代办。' }
          }
          if (bridge.linkRunRemoteTask && (task.action === 'assist' || task.action === 'open_app' || task.action === 'open_url')) {
            let accepted = false
            try {
              const result = await waitForNative(taskId, () => {
                accepted = bridge.linkRunRemoteTask!(taskId, from, expires, task.action, task.goal, Boolean(task.confirmedBySender))
                if (!accepted) throw Error('手机暂时无法记录本次联动任务。')
                void reportProgress({ phase: 'waiting', answer: '', nativeReported: true }).catch(() => undefined)
              }, 210_000, {
                signal,
                cancel: () => { bridge.linkCancelTask?.(taskId, from) },
                progress: update => {
                  if (update.status === 'waiting') {
                    void reportProgress({ phase: 'waiting', answer: update.note, nativeReported: true }).catch(() => undefined)
                  }
                },
              })
              if (nativeTerminal(result.status)) return { phase: result.status, answer: result.note, nativeReported: true }
            } catch (error) {
              if (signal.aborted) throw error
              if (!accepted) return { phase: 'failed', answer: '手机暂时无法记录本次联动任务。' }
              return { phase: 'uncertain', answer: '手机端回执暂未送达，请在联动记录中核对。', nativeReported: true }
            }
            return { phase: 'uncertain', answer: '手机端返回了无法核对的状态。', nativeReported: true }
          }
          if (task.action === 'open_app' || task.action === 'open_url') {
            return run(task.action, task.goal, { from, taskId })
          }
          if (task.action === 'assist') {
            if (!task.confirmedBySender) {
              return { phase: 'failed', answer: '跨端手机代办需要在发起设备先确认后再执行。' }
            }
            return run('assist', task.goal, { from, taskId, confirmedBySender: true })
          }
          return undefined
        }
      : undefined,
    replyNotification: bridge?.linkReplyNotification
      ? async req => {
          try {
            const parsed = JSON.parse(bridge.linkReplyNotification!(req.key, req.text)) as { ok?: boolean; note?: string }
            return { ok: Boolean(parsed.ok), note: parsed.note ?? '已尝试回复通知。' }
          } catch {
            return { ok: false, note: '手机快捷回复调用失败。' }
          }
        }
      : undefined,
    readNativeFileReceipts: bridge?.linkReceivedFiles && bridge.linkCommitReceivedFile
      ? ({ space, device }) => {
          try { return JSON.parse(bridge.linkReceivedFiles!(space, device)) as NativeFileReceipt[] }
          catch { return [] }
        }
      : undefined,
    retainNativeFileOffer: bridge?.linkRetainFileOffer
      ? envelope => { bridge.linkRetainFileOffer!(JSON.stringify(envelope)) }
      : undefined,
    cancelNativeFile: bridge?.linkCancelFile
      ? row => { bridge.linkCancelFile!(JSON.stringify(row.route)) }
      : undefined,
    save: bridge?.linkStage && (bridge?.linkAutoSave || bridge?.linkSave || bridge?.linkCommitReceivedFile)
      ? async (name, blob, row) => {
          const id = crypto.randomUUID()
          try {
            for (let offset = 0; offset < Math.max(1, blob.size); offset += FILE_CHUNK) {
              const bytes = new Uint8Array(await blob.slice(offset, offset + FILE_CHUNK).arrayBuffer())
              if (!bridge.linkStage?.(id, name, bytesToBase64(bytes))) throw Error('本机文件准备失败。')
            }
            if (bridge.linkCommitReceivedFile && bridge.linkReceivedFiles && row.payload.type === 'file') {
              const savedPath = bridge.linkCommitReceivedFile(id, JSON.stringify(row.route), JSON.stringify(row.payload))
              if (!savedPath) throw Error('自动保存到 Download/一隅 失败。')
              return savedPath
            }
            if (bridge.linkAutoSave) {
              const parsed = JSON.parse(bridge.linkAutoSave(id, name, blob.type || 'application/octet-stream')) as {
                ok?: boolean; uri?: string; label?: string; error?: string
              }
              if (!parsed.ok) throw Error(parsed.error || '自动保存到 Download/一隅 失败。')
              return parsed.uri || parsed.label
            }
            const result = await waitForNative(id, () => bridge.linkSave?.(id), 5 * 60_000)
            if (result.status !== 'completed') throw Error(result.note)
            return result.note
          } finally { bridge.linkDiscard?.(id) }
        }
      : undefined,
    openSaved: bridge?.linkOpenSaved
      ? async target => {
          if (!bridge.linkOpenSaved!(target)) throw Error('未能打开已保存的文件，请前往系统文件管理「Download/一隅」查看。')
        }
      : undefined,
  }
}

const executor = makeExecutor(window.YiyuMobile)
const linkTransport = transportWithNativeInbox(window.YiyuMobile)

export function MobileDeviceLink({ config, onConnect }: { config?: SyncConfig; onConnect(): void }) {
  const connection = useDeviceLink(config, linkTransport, executor)
  const view = useLinkView(connection.client)

  useLayoutEffect(() => {
    if (!config || !window.YiyuMobile?.syncLinkNativeConfig) return
    if (!view.ready) {
      window.YiyuMobile.syncLinkNativeConfig(JSON.stringify(config))
      return
    }
    const peers = Object.fromEntries(
      view.peers
        .filter(peer => peer.identity?.publicKey)
        .map(peer => [
          peer.id,
          {
            name: peer.name,
            publicKey: peer.identity!.publicKey,
            platform: peer.identity!.platform,
            actions: peer.identity!.actions,
          },
        ]),
    )
    window.YiyuMobile.syncLinkNativeConfig(JSON.stringify({ ...config, peers }))
  }, [config, view.peers, view.ready])

  return (
    <DeviceLinkDesk
      {...connection}
      connected={Boolean(config)}
      executor={executor}
      onConnect={onConnect}
      settingsExtra={<AndroidLinkSettings />}
    />
  )
}
