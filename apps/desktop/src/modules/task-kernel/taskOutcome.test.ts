import { expect, it } from 'vitest'
import { TaskStepBlocked, verifyTaskToolOutcome } from './taskOutcome'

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
