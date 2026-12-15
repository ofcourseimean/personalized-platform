import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../domain/seed'
import { useLibraryStore } from '../../state/useLibraryStore'
import { sendRemoteCompanionTurn } from './remoteCompanionTurn'
import { runBrowserStep } from './tasks/browserStep'

const { invoke, generate } = vi.hoisted(() => ({ invoke: vi.fn(), generate: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('../../infrastructure/companionProvider', () => ({
  createCompanionProvider: () => ({ id: 'deepseek', generate, testConnection: async () => '' }),
}))
vi.mock('../../infrastructure/libraryRepository', () => ({ libraryRepository: { save: vi.fn(async () => {}) } }))

const options = {
  action: 'browser_query' as const, requestPermission: vi.fn(), requestPrivacyReview: vi.fn(), onVerifiedBrowserResult: vi.fn(),
}
const mailbox = 'https://mail.example.com'
const query = '查看我的邮箱有几封未读邮件'
const answer = (route: unknown) => ({ type: 'text', text: JSON.stringify({ route }) })

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  options.requestPermission.mockResolvedValue(false)
  options.requestPrivacyReview.mockResolvedValue(false)
  const data = createSeedLibrary()
  data.companion.provider.providerId = 'deepseek'
  data.companion.permissions.internet = true
  data.companion.browser = { enabled: true, backend: 'managed', semanticRouting: false, sites: [mailbox] }
  data.companion.messages = [{ id: 'local', role: 'user', content: 'LOCAL-HISTORY', contextSummary: '', createdAt: '' }]
  Object.assign(data.settings.trust, { externalAiProcessing: true, outboundReviewMode: 'balanced' })
  useLibraryStore.setState({ data })
  invoke.mockImplementation(async (name, args) => {
    if (name === 'managed_browser_configure') return { epoch: 3 }
    if (name !== 'managed_browser_request') throw Error('unexpected native command')
    return { origin: args.request.origin, verified: true,
      data: args.request.kind === 'tabs' ? [{ tabId: 4 }] : { loginState: 'managed_login' } }
  })
})
afterEach(() => vi.unstubAllGlobals())

it.each([true, false])('routes remote text before browser access without local history (site routing %s)', async semantic => {
  useLibraryStore.getState().data.companion.browser!.semanticRouting = semantic
  generate.mockResolvedValueOnce(answer({ mode: 'browser' }))
  const result = await sendRemoteCompanionTurn(query, options)
  expect(result).toMatchObject({ phase: 'waiting', browserInterruption: 'login' })
  expect(generate).toHaveBeenCalledOnce()
  expect(generate.mock.calls[0][0].tools).toEqual([])
  expect(JSON.stringify(generate.mock.calls)).not.toMatch(/LOCAL-HISTORY|mail\.example\.com/)
  expect(generate.mock.invocationCallOrder[0]).toBeLessThan(invoke.mock.invocationCallOrder[0])
  expect(invoke.mock.calls.filter(([name]) => name === 'managed_browser_request').map(([, args]) => args.request.origin))
    .toEqual([mailbox, mailbox])
  expect(options.onVerifiedBrowserResult).not.toHaveBeenCalled()
})

it.each([
  answer({ mode: 'chat' }),
  answer({ mode: 'act', tools: ['system.open'] }),
  answer({ mode: 'read', tools: ['file.read_text'] }),
  answer({ mode: 'schedule' }),
  { type: 'text', text: 'invalid JSON' },
])('never substitutes local mailbox rules or expands a remote query when routing declines it %#', async response => {
  generate.mockResolvedValueOnce(response)
  expect((await sendRemoteCompanionTurn(query, options)).phase).toBe('waiting')
  expect(invoke).not.toHaveBeenCalled()
  expect(options.requestPermission).not.toHaveBeenCalled()
  expect(options.onVerifiedBrowserResult).not.toHaveBeenCalled()
})

it('keeps a remote assist from starting desktop-only transfers', async () => {
  generate.mockResolvedValueOnce(answer({ mode: 'transfer', device: '手机', query: '讲义' }))
  const receipt = await sendRemoteCompanionTurn('把讲义发给手机', { ...options, action: 'assist' })
  expect(receipt.phase).toBe('waiting')
  expect(receipt.answer).toContain('设备联动')
  expect(invoke).not.toHaveBeenCalled()
})

it('reports a recognized but unsupported remote schedule without dispatching an immediate task', async () => {
  generate.mockResolvedValueOnce(answer({ mode: 'schedule' }))
  const receipt = await sendRemoteCompanionTurn('每天八点同步网络学堂未交作业', { ...options, action: 'assist' })
  expect(receipt.phase).toBe('waiting')
  expect(receipt.answer).toContain('目标电脑')
  expect(receipt.answer).toContain('定时任务')
  expect(invoke).not.toHaveBeenCalled()
  expect(options.requestPermission).not.toHaveBeenCalled()
})

it('respects a selected task list read even when its search term names a mailbox', async () => {
  useLibraryStore.getState().data.companion.permissions.todos = true
  generate.mockResolvedValueOnce(answer({ mode: 'read', tools: ['todo.list'] }))
    .mockResolvedValueOnce({ type: 'tool_call', call: { id: 'todos', name: 'todo.list', arguments: {} } })
    .mockResolvedValueOnce({ type: 'text', text: JSON.stringify({ version: 1, blocks: [{ type: 'paragraph', text: '已核对待办。' }] }) })
  await sendRemoteCompanionTurn('查一下我的待办里有没有“检查邮箱”', { ...options, action: 'assist' })
  expect(generate.mock.calls[1][0].tools).toEqual([expect.objectContaining({ name: 'todo.list' })])
  expect(generate.mock.calls[2][0].messages).toContainEqual(expect.objectContaining({ role: 'tool', toolName: 'todo.list' }))
  expect(invoke).not.toHaveBeenCalled()
  expect(options.onVerifiedBrowserResult).not.toHaveBeenCalled()
})

it('stops at the routing review and never asks the browser to read after refusal', async () => {
  useLibraryStore.getState().data.companion.browser!.confirmQueryEgress = true
  expect(await sendRemoteCompanionTurn(query, options)).toMatchObject({ phase: 'waiting', browserInterruption: 'privacy_review' })
  expect(options.requestPrivacyReview).toHaveBeenCalledOnce()
  expect(generate).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
})

it('checks remote authorization again when the model returns', async () => {
  let revoked = false
  generate.mockImplementationOnce(async () => { revoked = true; return answer({ mode: 'browser' }) })
  const assertAllowed = () => { if (revoked) throw Error('remote revoked') }
  await expect(sendRemoteCompanionTurn(query, { ...options, assertAllowed })).rejects.toThrow('remote revoked')
  expect(invoke).not.toHaveBeenCalled()
})

it('keeps automated browser steps isolated and does not deliver an unverified answer', async () => {
  generate.mockResolvedValueOnce(answer({ mode: 'browser' }))
  const deliver = vi.fn()
  await expect(runBrowserStep({
    id: 'step', title: '查询', text: query, action: 'browser.query', status: 'running', failurePolicy: 'stop',
  }, new AbortController().signal, () => {}, deliver)).rejects.toThrow('登录')
  expect(generate).toHaveBeenCalledOnce()
  expect(deliver).not.toHaveBeenCalled()
})
