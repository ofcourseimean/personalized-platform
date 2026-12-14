import { describe, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import type { AgentTaskStep } from '../../../domain/models'
import { buildAgentAccess, buildAgentContext } from './context'
import { AgentPermissionEngine } from './permission'
import { createAgentTaskFromDraft, type AgentTaskStepDraft } from './taskPlan'
import { proposeReadSuffix, remainingReplans, taskReplanLimit } from './taskReplan'
import { taskReadFingerprint } from './taskArguments'
import { createCompanionToolRegistry } from './tools'
import type { AgentModelRequest, AgentModelResponse } from './types'

const failedRead: AgentTaskStepDraft = { title: '读取', action: 'tool.call', toolName: 'todo.list', arguments: { status: 'all' }, failurePolicy: 'replan' }
const read = (toolName: string, args: Record<string, unknown> = {}) => ({ title: '读取', toolName, arguments: args })

function fixture(steps: ReturnType<typeof read>[], tail: AgentTaskStepDraft[] = [], replaceCount = 1) {
  const data = createSeedLibrary()
  data.companion.permissions.todos = data.companion.permissions.calendar = true
  const access = buildAgentAccess(data, [])
  const task = createAgentTaskFromDraft({
    title: '查看待办', goal: '看看还有哪些待办没完成',
    steps: [failedRead, ...tail, { title: '保留后续', action: 'wait', durationMs: 1000 }],
  }, new Date(), new Set(['todo.list', 'todo.create', 'calendar.list_events']))
  const generate = vi.fn(async (_request: AgentModelRequest): Promise<AgentModelResponse> => ({
    type: 'tool_call',
    call: { id: 'proposal', name: 'task.replace_read_steps', arguments: { replaceCount, steps } },
  }))
  return {
    data, task, index: 0, tools: createCompanionToolRegistry().definitions(),
    permissions: new AgentPermissionEngine({ policy: { autoAllow: ['read'] }, resourcePermissions: data.companion.permissions, access }),
    provider: { id: 'fixture', generate, testConnection: async () => '' },
    context: buildAgentContext(data, access), signal: new AbortController().signal, failure: 'read_failed' as const,
  }
}

describe('read suffix replanning', () => {
  it('replaces several reads, uses a previous result, and preserves completed and protected steps', async () => {
    const input = fixture([
      read('todo.list', { status: 'pending', date: '{{steps.0.0.date}}' }),
      read('calendar.list_events', { from: '{{steps.1.0.date}}' }),
      read('assignment.list', { status: 'pending' }),
    ], [{ title: '日历', action: 'tool.call', toolName: 'calendar.list_events', arguments: {} }], 2)
    const earlier: AgentTaskStep = { ...input.task.steps[0], id: 'already-completed', status: 'completed', result: [{ date: '1993-08-08', content: 'private contents' }] }
    input.task.steps.unshift(earlier)
    input.index = 1
    const steps = await proposeReadSuffix(input)
    expect(steps[0]).toBe(earlier)
    expect(steps[1]).toMatchObject({ id: input.task.steps[1].id, failurePolicy: 'replan', toolName: 'todo.list', arguments: { status: 'pending' } })
    expect(steps.slice(1, 4).map(step => step.toolName)).toEqual(['todo.list', 'calendar.list_events', 'assignment.list'])
    expect(steps.at(-1)).toBe(input.task.steps.at(-1))
    expect(JSON.stringify(input.provider.generate.mock.calls)).toContain('0.date')
    expect(JSON.stringify(input.provider.generate.mock.calls)).not.toMatch(/private contents|1993-08-08/)
  })

  it.each([
    read('todo.create', { title: '新增待办' }),
    read('todo.list', { status: 'unavailable' }),
    read('todo.list', { status: 'all' }),
    read('calendar.list_events'),
    read('todo.list', { status: '{{steps.1.result}}' }),
  ])('rejects a repeated, out-of-scope or invalid proposal', async change => {
    await expect(proposeReadSuffix(fixture([change]))).rejects.toThrow()
  })

  it('rejects previously attempted calls, revoked permissions and changes to protected references', async () => {
    const proposal = read('todo.list', { status: 'pending' })
    const repeated = fixture([proposal])
    repeated.task.replanSeen = [taskReadFingerprint(proposal.toolName, proposal.arguments)]
    await expect(proposeReadSuffix(repeated)).rejects.toThrow('重复')
    const revoked = fixture([proposal])
    revoked.data.companion.permissions.fullAccess = false
    revoked.data.companion.permissions.todos = false
    await expect(proposeReadSuffix(revoked)).rejects.toThrow('没有可调整')
    expect(revoked.provider.generate).not.toHaveBeenCalled()
    const protectedWrite = { title: '写入', action: 'tool.call' as const, toolName: 'todo.create', arguments: { title: '{{steps.0.0.title}}' } }
    await expect(proposeReadSuffix(fixture([proposal], [protectedWrite]))).rejects.toThrow('依赖')
  })
})

it('earns bounded replans only from completed reads with results', () => {
  const { task, tools } = fixture([])
  task.steps = Array.from({ length: 12 }, (_, i) => ({ ...task.steps[0], id: String(i), status: 'completed', result: [] }))
  expect(taskReplanLimit(task, 0, tools)).toBe(2)
  expect(taskReplanLimit(task, 3, tools)).toBe(3)
  task.steps[1].toolName = 'todo.create'
  expect(taskReplanLimit(task, 3, tools)).toBe(2)
  task.steps[1].toolName = 'todo.list'
  task.steps[1].dispatchPending = true
  expect(taskReplanLimit(task, 3, tools)).toBe(2)
  expect(taskReplanLimit(task, 12, tools)).toBe(5)
  task.receiptReviewCount = 3
  expect(remainingReplans(task, 12, tools)).toEqual({ receiptReviews: 0, replans: 2 })
  task.replanCount = 2
  expect(remainingReplans(task, 12, tools)).toEqual({ receiptReviews: 0, replans: 0 })
})

it('cannot borrow a scope from a later step outside the actual replacement',async()=>{
  const input=fixture([read('calendar.list_events')],[{title:'日历',action:'tool.call',toolName:'calendar.list_events',arguments:{}}])
  await expect(proposeReadSuffix(input)).rejects.toThrow('工具或参数')
})
