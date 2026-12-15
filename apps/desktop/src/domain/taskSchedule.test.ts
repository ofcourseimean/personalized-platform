import { describe, expect, it } from 'vitest'
import { createAgentTaskFromDraft } from '../modules/companion/agent/taskPlan'
import { createCompanionToolRegistry } from '../modules/companion/agent/tools'
import { dueTime, nextOccurrence } from './taskSchedule'

const at = '2026-12-13T20:00:00+08:00'
function makeTask(repeat = 'daily', time = at, toolName = 'todo.list') {
  return createAgentTaskFromDraft({
    title: '查看待办', goal: '查询', schedule: { at: time, repeat },
    steps: [{ title: '待办', action: 'tool.call', toolName, arguments: {} }],
  }, new Date('2026-12-12T00:00:00Z'), createCompanionToolRegistry().definitions())
}
describe('delayed and recurring tasks', () => {
  it('rejects malformed schedules, past dates and operations outside the scheduled read scope', () => {
    for (const time of ['2026-12-11T20:00+08:00','2027-02-30T09:00+08:00','2026-12-22']) expect(() => makeTask('daily',time)).toThrow()
    expect(() => makeTask('hourly')).toThrow()
    expect(() => makeTask('daily', at, 'todo.create')).toThrow()
  })
  it('uses live tool capabilities, not a fixed set of four tool names', () => {
    expect(makeTask('daily', at, 'asset.list').steps[0].toolName).toBe('asset.list')
    for (const name of ['assignment.create', 'assignment.set_submitted', 'device.run']) {
      expect(() => makeTask('daily', at, name)).toThrow()
    }
  })
  it('uses the later deadline, skips missed occurrences and clears old receipts', () => {
    const task = makeTask()
    const now = Date.parse('2026-12-16T20:01:00+08:00')
    Object.assign(task.steps[0], { waitUntil: now, status: 'completed', confirmed: true, result: ['private'] })
    expect(dueTime(task)).toBe(now)
    const next = nextOccurrence(task, now)
    expect(next.schedule?.at).toBe(Date.parse('2026-12-17T20:00:00+08:00'))
    expect(next.schedule?.summary).toContain('1 项')
    expect(next.steps?.[0].confirmed).toBeUndefined()
    expect(JSON.stringify(next)).not.toContain('private')
    expect(nextOccurrence(makeTask('once'), now)).toEqual({})
    expect(nextOccurrence(makeTask('weekly'), now).schedule?.at).toBe(Date.parse(at) + 7 * 86400000)
  })
})
