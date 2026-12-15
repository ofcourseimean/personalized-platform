import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../domain/seed'
import { useLibraryStore } from '../../state/useLibraryStore'
import type { DeviceExecutor } from './runtime'

const { invoke, active, settings } = vi.hoisted(() => ({ invoke: vi.fn(), active: vi.fn(), settings: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('./runtime', () => ({ getActiveDeviceLink: active }))
vi.mock('./settings', () => ({ loadDeviceLinkSettings: settings }))
let executor: DeviceExecutor
const peer = { id: 'phone', identity: { publicKey: 'test-key' } }
const client = { getSnapshot: vi.fn(), offer: vi.fn(), files: { transfer: vi.fn() }, row: vi.fn() }
const file = (name: string, root = 'D') => ({ name, path: root+':\\个人\\家教\\'+name, modified: '123', size: 3, isDirectory: false })
const match = file('数学-3.pdf')
const run = (goal = '家教/数学-3', selected?: string) => executor.autoExecute!(
  { type: 'task', action: 'find_file', goal }, 'phone', 'job', new AbortController().signal, async () => {}, Date.now()+60000, selected,
)
beforeAll(async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  executor = (await import('./desktopExecutor')).desktopExecutor
})
afterAll(() => vi.unstubAllGlobals())
beforeEach(() => {
  vi.resetAllMocks()
  const data = createSeedLibrary()
  data.companion.computer.enabled = true
  data.companion.computer.profile = 'trusted_workstation'
  useLibraryStore.setState({ data })
  settings.mockReturnValue({ allowRemoteControl: true })
  active.mockReturnValue(client)
  client.getSnapshot.mockReturnValue({ peers: [peer] })
  client.offer.mockResolvedValue('id')
  client.row.mockResolvedValue({ transfer: 'verified' })
  invoke.mockImplementation(cmd => {
    if (cmd === 'search_fixed_files') return { entries: [match, file('数学-3-答案.pdf')], complete: true }
    if (cmd === 'device_link_read_file_chunk') return { size: 3, dataB64: 'YWJj' }
    throw Error(cmd)
  })
})
it.each(['数学-3','数学-3.PDF'])('returns only the unique exact match for %s', async query => {
  expect((await run('家教/'+query))?.phase).toBe('completed')
  expect(invoke.mock.calls.map(call => call[0])).toEqual(['search_fixed_files','device_link_read_file_chunk'])
  expect(invoke.mock.calls[0][1]).toMatchObject({ query, folder:'家教', policy:{ grants:[] } })
  expect(invoke.mock.calls[1][1].selection).toEqual({path:match.path,modified:'123',size:3})
  expect(client.offer).toHaveBeenCalledWith('phone',expect.objectContaining({name:match.name}),'job',expect.any(Object))
})
it.each([
  {entries:[file('数学-3笔记.txt')],complete:true},
  {entries:[match,file(match.name,'C')],complete:true},
  {entries:[match,file('数学-3.docx')],complete:true},
  {entries:[match],complete:false},
])('requires a choice before reading ambiguous, partial or fuzzy results %#', async result => {
  invoke.mockResolvedValueOnce(result)
  const outcome = await run()
  expect(outcome?.phase).toBe('waiting')
  expect(outcome?.choices).toHaveLength(result.entries.length)
  expect(JSON.stringify(outcome?.choices)).not.toContain('modified')
  if (result.entries[0].name === result.entries[1]?.name)
    expect(outcome?.choices?.[0].detail).not.toBe(outcome?.choices?.[1].detail)
  expect(invoke).toHaveBeenCalledOnce()
  expect(client.offer).not.toHaveBeenCalled()
  const id = outcome!.choices!.at(-1)!.id
  expect((await run('已选文件',outcome!.localChoicePaths![id]))?.phase).toBe('completed')
  expect(invoke.mock.calls[1][1].path).toBe(result.entries.at(-1)!.path)
})
it('rejects unpaired, disabled and traversal requests before search',async()=>{
  client.getSnapshot.mockReturnValueOnce({peers:[]})
  expect((await run())?.phase).toBe('failed')
  expect((await run('../数学-3'))?.phase).toBe('failed')
  settings.mockReturnValue({allowRemoteControl:false})
  expect((await run())?.phase).toBe('failed')
  expect(invoke).not.toHaveBeenCalled()
})
it.each(['profile','key','remote'])('rechecks %s between search and read',async change=>{
  invoke.mockImplementationOnce(()=>{
    if(change==='profile')useLibraryStore.getState().data.companion.computer.profile='standard'
    if(change==='remote')settings.mockReturnValue({allowRemoteControl:false})
    if(change==='key')client.getSnapshot.mockReturnValue({peers:[{...peer,identity:{publicKey:'other'}}]})
    return {entries:[match],complete:true}
  })
  expect((await run())?.phase).toBe('failed')
  expect(invoke).toHaveBeenCalledOnce()
  expect(client.offer).not.toHaveBeenCalled()
})
