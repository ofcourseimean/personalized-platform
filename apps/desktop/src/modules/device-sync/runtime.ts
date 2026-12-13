import { create } from 'zustand'
import { connect, conflicts, invite, loadState, readPairing, recover, saveEnrollment, saveState, stableJson, SyncClient, type SyncProgress, type SyncState } from '@yiyu/sync'
import { libraryRepository } from '../../infrastructure/libraryRepository'
import { hasUncommittedEdits } from '../../state/chapterWrites'
import { useLibraryStore } from '../../state/useLibraryStore'
import { mergeLibrary, projectLibrary } from './libraryProjection'
import { desktopConfigHandoff, stopDesktopConfigHandoff } from './config/nativeAdapter'
import type { SyncConfig } from '@yiyu/sync'
import { transport } from './transport'

export { transport }
interface DeviceSyncView { state: SyncState | null; busy: boolean; error: string; captureError?: string; configError?: string; lastSync?: string; syncStatus?: SyncProgress['status'] }
export const useDeviceSync = create<DeviceSyncView>(() => ({ state: null, busy: false, error: '' }))
let client: SyncClient | null = null
let started: Promise<void> | undefined
let inFlight: Promise<void> | undefined
let paused = false
let captureTimer: ReturnType<typeof setTimeout> | undefined
const fail = (error: unknown) => { useDeviceSync.setState({ error: error instanceof Error ? error.message : '同步暂不可用；本机资料保留。' }) }
const libraryScope = () => useLibraryStore.getState().health?.libraryPath ?? 'browser-preview'
const committedRecords = () => projectLibrary(libraryRepository.committedData ?? useLibraryStore.getState().data)
export function isDeviceSyncActive(config: SyncConfig) {
  return !!client && !paused && client.state.config.device === config.device && client.state.config.space === config.space && client.state.config.url === config.url && config.libraryScope === libraryScope()
}
function install(state: SyncState) {
  client = new SyncClient(state, {
    read: committedRecords,
    persist: saveState,
    committed: value => useDeviceSync.setState({ state: value }),
    transport,
    apply: async records => {
      const store = useLibraryStore.getState()
      const focused = document.activeElement?.matches('input,textarea,[contenteditable="true"]')
      if (focused || hasUncommittedEdits() || store.saveStatus === 'saving' || store.saveStatus === 'error') return false
      // Capture jobs queued while a request was in flight must run first.
      if (stableJson(projectLibrary(store.data)) !== stableJson(client?.state.baseline)) return false
      const data = mergeLibrary(store.data, records)
      if (JSON.stringify(data) === JSON.stringify(store.data)) return true
      useLibraryStore.setState({ data, saveStatus: 'saving' })
      try {
        await libraryRepository.save(data, 'sync')
        if (useLibraryStore.getState().data === data) useLibraryStore.setState({ saveStatus: 'saved' })
        return true
      } catch (error) {
        if (useLibraryStore.getState().data === data) useLibraryStore.setState({ data: store.data, saveStatus: store.saveStatus })
        throw error
      }
    },
  })
  useDeviceSync.setState({ state, lastSync: state.lastCaughtUp })
}
export function startDeviceSync() {
  if (started) return started
  started = (async () => {
    const state = await loadState()
    if (state && state.config.libraryScope !== libraryScope()) {
      useDeviceSync.setState({ state, error: '本机资料库位置已变化，已停止同步，避免把另一份资料传入原中枢。请先保留恢复包，再断开并重新连接。' })
    } else if (state) install(state)
    libraryRepository.onCommitted(() => {
      if (!client || paused) return
      const owner = client
      clearTimeout(captureTimer)
      captureTimer = setTimeout(() => {
        if (owner === client && !paused && isDeviceSyncActive(owner.state.config)) void owner.capture(committedRecords).then(
          () => useDeviceSync.setState({ captureError: undefined }),
          () => useDeviceSync.setState({ captureError: '本机已保存，修改尚未进入同步队列。可点「现在同步」重试。' }),
        )
      }, 2000)
    })
  })().catch(fail)
  return started
}
export async function syncNow() {
  if (inFlight || !client || paused) return inFlight
  clearTimeout(captureTimer)
  useDeviceSync.setState({ busy: true, error: '' })
  const owner = client
  inFlight = owner.syncForeground(() => !document.hidden && !paused && owner === client, progress => {
    useDeviceSync.setState({ syncStatus: progress.status, ...(progress.status === 'caught-up' ? { lastSync: new Date().toISOString() } : {}) })
  }, () => useDeviceSync.setState({ captureError: undefined })).then(async () => {
    if (!paused && owner === client) {
      try { await desktopConfigHandoff(owner.state.config)?.tick(); useDeviceSync.setState({ configError: '' }) }
      catch { useDeviceSync.setState({ configError: '配置交接暂未完成，请在配置交接中检查，并确认中枢已更新。' }) }
    }
  }).catch(fail).finally(() => { inFlight = undefined; useDeviceSync.setState({ busy: false }) })
  return inFlight
}
export async function joinDevice(raw: string, name: string, url?: string) {
  if (client) throw new Error('本机已连接中枢；请勿重复加入。')
  let isRecovery = false
  if (!url) {
    try { isRecovery = typeof JSON.parse(raw)?.recovery === 'string' }
    catch { throw new Error('邀请或恢复包格式无效。请完整复制。') }
  }
  const pairing = url || isRecovery ? undefined : readPairing(raw)
  const state = isRecovery ? await recover(raw, name, transport) : await connect(url ?? pairing!.url, pairing?.invite ?? raw.trim(), name, transport, pairing)
  if (url) state.config.recovery = raw.trim()
  state.config.libraryScope = libraryScope()
  // Local save can fail: do not start networking without durable device state.
  await saveState(state)
  install(state)
  await saveEnrollment(null).catch(() => undefined)
}
export async function createDeviceInvite() {
  if (!client) throw new Error('请先连接中枢。')
  return invite(client.state, transport)
}
export async function resolveConflict(key: string, id: string) {
  if (!client) return
  await client.resolve(key, id)
  await syncNow()
}
export async function disconnectDevice() {
  paused = true
  clearTimeout(captureTimer)
  try {
    await stopDesktopConfigHandoff()
    await inFlight
    await client?.idle()
    await saveState(null)
    client = null
    useDeviceSync.setState({ state: null, error: '', captureError: undefined, configError: undefined, lastSync: undefined, syncStatus: undefined })
  } finally { paused = false }
}
export function conflictKeys() { return client ? conflicts(client.state) : [] }
export async function moveDeviceHub(url: string) {
  if (!client || paused) throw new Error('请先连接原中枢。')
  paused = true
  useDeviceSync.setState({ busy: true, error: '' })
  try { await inFlight; await client.moveEndpoint(url) }
  finally { paused = false; useDeviceSync.setState({ busy: false }) }
  await syncNow()
}
