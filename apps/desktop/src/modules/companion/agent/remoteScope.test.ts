import { describe, expect, it } from 'vitest'
import { remoteReceipt, remoteRegistry } from './remoteScope'
import { createCompanionToolRegistry } from './tools'
import type { AgentApplicationServices } from './applicationServices'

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
