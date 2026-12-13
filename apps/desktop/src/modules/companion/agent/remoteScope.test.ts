import { describe, expect, it } from 'vitest'
import { remoteReceipt, remoteRegistry } from './remoteScope'
import { createCompanionToolRegistry } from './tools'
import type { AgentApplicationServices } from './applicationServices'
import type { AgentToolResult } from './types'

describe('remote execution boundary', () => {
  it('restricts lookup and dispatch even when the local device grants broad access', async () => {
    const all = createCompanionToolRegistry()
    const browser = remoteRegistry(all, 'browser_query')
    expect(browser.lookup('browser.verify')).toBeTruthy()
    expect(browser.lookup('web.search')).toBeTruthy()
    for (const name of ['device.run', 'task.create', 'operation.prepare', 'system.open', 'file.search', 'app.open', 'computer.takeover']) {
      expect(browser.lookup(name)).toBeUndefined()
      expect(await browser.execute({ name, arguments: {}, id: '1' }, {} as AgentApplicationServices)).toMatchObject({ success: false, error: { code: 'ToolNotFound' } })
    }
    expect(browser.lookup('browser.act')?.definition.inputSchema.properties.operation.enum).not.toContain('download')
    expect(all.lookup('browser.act')?.definition.inputSchema.properties.operation.enum).toContain('download')
    const assist = remoteRegistry(all, 'assist')
    expect(assist.lookup('file.search')).toBeTruthy()
    expect(assist.lookup('device.run')).toBeUndefined()
    expect(assist.lookup('task.create')).toBeUndefined()
    for (const name of ['process.run', 'input.hotkey', 'file.write_text', 'clipboard.read', 'screen.capture']) {
      expect(assist.lookup(name)).toBeUndefined()
    }
  })
  it.each([
    ['browser.verify', true, true, 'completed'], ['browser.verify', true, false, 'uncertain'],
    ['browser.verify', false, true, 'failed'], ['browser.status', true, true, 'uncertain'],
    ['computer.takeover', true, true, 'waiting'], ['system.open', true, true, 'submitted'],
  ] as const)('checks the receipt for %s, success=%s, verified=%s', (name, success, goalVerified, phase) => {
    expect(remoteReceipt({ text: '已完成', execution: { phase: 'verified' }, session: { id: 's', createdAt: '', events: [
      { type: 'tool_result', timestamp: '', name, callId: '1', result: { success, data: { goalVerified } } },
    ] } }).phase).toBe(phase)
  })
  it('does not infer completion from prose or an empty reply', () => {
    for (const text of ['已完成', '', '没有找到']) {
      expect(remoteReceipt({ text, execution: { phase: 'handoff' }, session: { id: 's', createdAt: '', events: [] } }).phase).toBe('uncertain')
    }
  })
})

it('preserves unknown dispatch across a failed observation until evidence is verified', () => {
  const events = [
    { type: 'tool_result' as const, timestamp: '', name: 'browser.act', callId: '1', result: {
      success: false, error: { code: 'ExecutionFailed' as const, browserCode: 'BROWSER_ACTION_UNKNOWN', message: '等待核对' },
    } },
    { type: 'tool_result' as const, timestamp: '', name: 'browser.observe', callId: '2', result: { success: false } },
  ]
  const session = { id: 's', createdAt: '', events }
  expect(remoteReceipt({ text: '失败', execution: { phase: 'handoff' }, session }).phase).toBe('uncertain')
  expect(remoteReceipt({ text: '已核验', execution: { phase: 'verified' }, session: { ...session, events: [
    ...events, { type: 'tool_result', timestamp: '', name: 'browser.verify', callId: '3', result: { success: true, data: { goalVerified: true } } },
  ] } }).phase).toBe('completed')
})

it.each([
  ['BROWSER_MANAGED_LOGIN', 'login'],
  ['BROWSER_SITE_PERMISSION', 'permission'],
  ['BROWSER_OFFLINE', 'connection'],
  ['BROWSER_STALE', 'page_changed'],
  ['BROWSER_PAGE_PENDING', 'page_pending'],
] as const)('reports %s without copying diagnostics into the receipt', (browserCode, browserInterruption) => {
  expect(interruptedReceipt({ success: false, error: { code: 'ExecutionFailed', browserCode, message: 'PRIVATE-PAGE' } }))
    .toMatchObject({ phase: 'waiting', browserInterruption, answer: expect.not.stringContaining('PRIVATE-PAGE') })
})

it('keeps partially visible results and an unverified result distinct', () => {
  const read = { success: true, data: { verified: true, data: {} } }
  expect(interruptedReceipt(read, 'partial')).toMatchObject({ phase: 'waiting', browserInterruption: 'partial' })
  expect(interruptedReceipt(read)).toMatchObject({ phase: 'waiting', browserInterruption: 'unverified', answer: expect.not.stringContaining('完成') })
  expect(interruptedReceipt(read, 'needs_user', true)).toMatchObject({ phase: 'waiting', browserInterruption: 'privacy_review' })
})

it('does not allow a dispatched browser action to be retried without a verified result', () => {
  expect(remoteReceipt({
    text: '已点击',
    execution: { phase: 'handoff' },
    browserOutcome: 'needs_user',
    browserInterruption: 'page_pending',
    session: { id: 's', createdAt: '', events: [{
      type: 'tool_result', timestamp: '', name: 'browser.act', callId: '1',
      result: { success: true, data: { verified: true, data: { actionStatus: 'dispatched' } } },
    }] },
  }, 'browser_query')).toMatchObject({ phase: 'uncertain', browserInterruption: 'unknown_action' })
})

function interruptedReceipt(result: AgentToolResult, browserOutcome: 'partial' | 'needs_user' = 'needs_user', privacyDeclined = false) {
  return remoteReceipt({
    text: '已完成',
    execution: { phase: 'handoff' },
    browserOutcome,
    session: { id: 's', createdAt: '', events: [{ type: 'tool_result', timestamp: '', name: 'browser.observe', callId: '1', result }] },
  }, 'browser_query', privacyDeclined)
}
