import { beforeEach, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../domain/seed'
import { useLibraryStore } from '../../state/useLibraryStore'
import { desktopExecutor } from './desktopExecutor'

const mocks = vi.hoisted(() => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  return { invoke: vi.fn(), client: vi.fn() }
})
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('../companion/companionConversation', () => ({ sendRemoteCompanionTurn: vi.fn() }))
vi.mock('./runtime', () => ({ getActiveDeviceLink: mocks.client }))

beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.client.mockReset()
  const data = createSeedLibrary()
  data.companion.computer.enabled = true
  data.companion.computer.grants = [{ id: 'fixture-grant', createdAt: '2026-12-12', capability: 'file_read', targetKind: 'directory', mode: 'allow', target: 'C:\\approved' }]
  useLibraryStore.setState({ data })
})

const entry = { path: 'C:\\approved\\fixture.txt', name: 'fixture.txt', size: 27, isDirectory: false }
const request = { from: 'peer-a', taskId: 'file-task' }

it.each([{ entries: [entry], complete: false }, [entry]])('keeps a sole candidate available without claiming exhaustive matching %#', async receipt => {
  mocks.invoke.mockResolvedValueOnce(receipt)
  const result = await desktopExecutor.run('find_file', 'fixture', request)
  expect(result).toMatchObject({ phase: 'waiting', choices: [{ label: entry.name }] })
  expect(result.answer).toContain('搜索范围有限')
  expect(mocks.client).not.toHaveBeenCalled()
})

it('distinguishes a verified negative search from an incomplete search with no hits', async () => {
  mocks.invoke.mockResolvedValueOnce({ entries: [], complete: true }).mockResolvedValueOnce({ entries: [], complete: false })
  expect(await desktopExecutor.run('find_file', 'fixture', request)).toMatchObject({ phase: 'failed', answer: expect.stringContaining('未找到') })
  expect(await desktopExecutor.run('find_file', 'fixture', request)).toMatchObject({ phase: 'failed', answer: expect.stringContaining('尚不能判断') })
})
