// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { setup } from './linkTestFixture'

const { active, invoke } = vi.hoisted(() => ({ active: vi.fn(), invoke: vi.fn() }))
vi.mock('./runtime', () => ({ getActiveDeviceLink: active }))
vi.mock('./settings', () => ({ loadDeviceLinkSettings: () => ({ allowRemoteControl: true }) }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('../../state/useLibraryStore', () => ({
  useLibraryStore: { getState: () => ({ data: { companion: { computer: {
    enabled: true, profile: 'trusted_workstation', grants: [],
  } } } }) },
}))
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks() })

it.each([false, true])('returns encrypted bytes to the requesting phone only (duplicate %s)', async duplicate => {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
  const { desktopExecutor } = await import('./desktopExecutor')
  const saved: string[] = []
  const { A, B, C, owner } = await setup({
    onATask: desktopExecutor.autoExecute,
    autoReceiveOnB: true,
    onBSave: async (name, blob) => { saved.push(await blob.text()); return 'Downloads/' + name },
  })
  active.mockReturnValue(A)
  const files = (duplicate ? ['第一周','第二周'] : ['第二周']).map(dir => ({
    name: '讲义.txt', path: 'D:\\资料\\'+dir+'\\讲义.txt', size: 3, modified: '111', isDirectory: false,
  }))
  invoke.mockImplementation((command, args) => {
    if (command === 'search_fixed_files' && args.folder === '资料' && args.query === '讲义')
      return { entries: files, complete: true }
    if (command === 'device_link_read_file_chunk' && args.selection.path === files.at(-1)!.path)
      return { size: 3, dataB64: btoa('abc') }
    throw Error('unexpected access')
  })
  A.startRealtime(50)
  B.startRealtime(50)
  const result = await B.sendTaskAndWait(owner.device, { action: 'find_file', goal: '资料/讲义' }, { timeoutMs: 2000 })
  let task = result.task
  if (duplicate) {
    expect(task.phase).toBe('waiting')
    expect(invoke).toHaveBeenCalledOnce()
    expect(task.localChoicePaths).toBeUndefined()
    expect(task.choices?.map(item => item.detail)).toEqual(['第一周','第二周'])
    const child = await B.chooseTaskFile(task.route.id, task.choices![1].id)
    task = (await B.waitForTask(child, { timeoutMs: 2000 })).task
  }
  expect(task.attachment, task.answer).toBeTruthy()
  const id = task.attachment!
  expect(saved).toEqual(['abc'])
  expect((await B.row(id))?.transfer).toBe('verified')
  expect((await B.row(id))?.savedPath).toBe('Downloads/讲义.txt')
  expect(await C.row(id)).toBeUndefined()
  expect(invoke).toHaveBeenCalledTimes(2)
})
