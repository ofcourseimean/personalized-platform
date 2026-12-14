import { expect, it } from 'vitest'
import { TaskBusinessFailure, TaskStepBlocked, verifyTaskToolOutcome } from './taskOutcome'

it('never treats a remote expiry as proof that a dispatched operation had no effect', () => {
  expect(() => verifyTaskToolOutcome('device.run', { phase: 'expired', taskId: 'fixture' })).toThrow(TaskStepBlocked)
})

it.each(['submitted', 'completed'])('ends an unverified %s file wait at its delivery deadline', phase => {
  const receipt = { action: 'find_file', phase, taskId: 'remote', answer: '已发送', deliveryDeadline: Date.now() - 1 }
  const check = (patch: object) => {
    try {
      verifyTaskToolOutcome('device.run', { ...receipt, ...patch })
      return 'verified'
    } catch (error) {
      if (!(error instanceof TaskStepBlocked)) throw error
      return error.phase
    }
  }
  expect(check({})).toBe('uncertain')
  expect(check({ file: { transfer: 'verified' } })).toBe('uncertain')
  expect(check({ deliveryDeadline: Date.now() + 60_000 })).toBe('waiting')
  expect(check({ phase: 'completed', file: { transfer: 'verified', savedPath: 'local.pdf' } })).toBe('verified')
})

it.each([
  ['system.open', { opened: true, status: 'submitted_to_default_handler' }],
  ['input.hotkey', { sent: true }],
  ['process.run', { success: false, exitCode: 3 }],
  ['process.run', { processId: 'detached', detached: true }],
  ['screen.capture', { path: 'C:\\capture.png' }],
  ['file.copy', {}],
  ['file.copy', { bytes: -1 }],
  ['todo.create', { created: false }],
])('holds %s for review when the tool envelope lacks a reliable completion receipt', (tool, result) => {
  expect(() => verifyTaskToolOutcome(tool, result, true)).toThrow(TaskStepBlocked)
})

it('accepts a verified artifact or a successful process exit and detects partial results', () => {
  expect(() => verifyTaskToolOutcome('file.copy', { bytes: 0 }, true)).not.toThrow()
  expect(() => verifyTaskToolOutcome('process.run', { success: true, exitCode: 0 })).not.toThrow()
  expect(() => verifyTaskToolOutcome('screen.capture', { outputVerified: true, path: 'C:\\capture.png' })).not.toThrow()
  expect(() => verifyTaskToolOutcome('file.count', { complete: false, count: 4 })).toThrow(TaskBusinessFailure)
  expect(() => verifyTaskToolOutcome('todo.list', [])).not.toThrow()
})
