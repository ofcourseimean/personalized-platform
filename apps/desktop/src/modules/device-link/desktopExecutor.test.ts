import { beforeEach, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../domain/seed'
import { useLibraryStore } from '../../state/useLibraryStore'
import { desktopExecutor } from './desktopExecutor'

const mocks = vi.hoisted(() => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  return { invoke: vi.fn(), client: vi.fn(), remoteTurn: vi.fn() }
})
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('../companion/remoteCompanionTurn', () => ({ sendRemoteCompanionTurn: mocks.remoteTurn }))
vi.mock('./runtime', () => ({ getActiveDeviceLink: mocks.client }))

beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.client.mockReset().mockReturnValue({
    getSnapshot: () => ({ peers: [{ id:'peer-a', identity:{ publicKey:'fixture-key' } }] }),
    offer: vi.fn(),
  })
  mocks.remoteTurn.mockReset()
  const data = createSeedLibrary()
  data.companion.computer.enabled = true
  data.companion.computer.profile = 'standard'
  data.companion.computer.grants = [{ id: 'fixture-grant', createdAt: '2026-12-12', capability: 'file_read', targetKind: 'directory', mode: 'allow', target: 'C:\\approved' }]
  useLibraryStore.setState({ data })
})

const entry = { path: 'C:\\approved\\fixture.txt', name: 'fixture.txt', size: 27, isDirectory: false }
const request = { from: 'peer-a', taskId: 'file-task' }

it('loads the remote runner for the first browser request and preserves its receipt', async () => {
  expect(mocks.remoteTurn).not.toHaveBeenCalled()
  const receipt = { phase: 'waiting', answer: '目标页面需要手动登录。' }
  const controller = new AbortController()
  mocks.remoteTurn.mockResolvedValueOnce(receipt)
  await expect(desktopExecutor.run('browser_query', '查询已授权的页面', { ...request, signal: controller.signal }))
    .resolves.toEqual(receipt)
  expect(mocks.remoteTurn).toHaveBeenCalledExactlyOnceWith('查询已授权的页面', expect.objectContaining({
    action: 'browser_query', signal: controller.signal, assertAllowed: expect.any(Function),
  }))
})

it.each([{ entries: [entry], complete: false }, [entry]])('keeps a sole candidate available without claiming exhaustive matching %#', async receipt => {
  mocks.invoke.mockResolvedValueOnce(receipt)
  const result = await desktopExecutor.run('find_file', 'fixture', request)
  expect(result).toMatchObject({ phase: 'waiting', choices: [{ label: entry.name }] })
  expect(result.answer).toContain('搜索范围有限')
  expect(mocks.client().offer).not.toHaveBeenCalled()
  expect(mocks.invoke).toHaveBeenCalledOnce()
})

it('distinguishes a verified negative search from an incomplete search with no hits', async () => {
  mocks.invoke.mockResolvedValueOnce({ entries: [], complete: true }).mockResolvedValueOnce({ entries: [], complete: false })
  expect(await desktopExecutor.run('find_file', 'fixture', request)).toMatchObject({ phase: 'failed', answer: expect.stringContaining('未找到') })
  expect(await desktopExecutor.run('find_file', 'fixture', request)).toMatchObject({ phase: 'failed', answer: expect.stringContaining('尚不能判断') })
})
