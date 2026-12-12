import { describe, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { buildAgentAccess, buildAgentContext } from './context'
import { AgentPermissionEngine } from './permission'
import { createAgentTaskFromDraft } from './taskPlan'
import { proposeReadStep } from './taskReplan'
import { createCompanionToolRegistry } from './tools'
import type { AgentModelResponse } from './types'

function fixture(proposal: { toolName: string; arguments: object }) {
  const data = createSeedLibrary()
  data.companion.permissions.todos = data.companion.permissions.calendar = true
  const access = buildAgentAccess(data, [])
  const task = createAgentTaskFromDraft({
    title: '查看待办',
    goal: '看看还有哪些待办没完成',
    steps: [
      { title: '读取', action: 'tool.call', toolName: 'todo.list', arguments: { status: 'all' }, failurePolicy: 'replan' },
      { title: '保留后续', action: 'wait', durationMs: 1000 },
    ],
  }, new Date(), new Set(['todo.list']))
  const generate = vi.fn(async (): Promise<AgentModelResponse> => ({
    type: 'tool_call',
    call: { id: 'proposal', name: 'task.replace_read_step', arguments: { title: '读取未完成', ...proposal } },
  }))
  return {
    task, index: 0, tools: createCompanionToolRegistry().definitions(),
    permissions: new AgentPermissionEngine({ policy: { autoAllow: ['read'] }, resourcePermissions: data.companion.permissions, access }),
    provider: { id: 'fixture', generate, testConnection: async () => '' },
    context: buildAgentContext(data, access), signal: new AbortController().signal,
  }
}

describe('read step replanning', () => {
  it('replaces the failed read at the same index', async () => {
    const input = fixture({ toolName: 'todo.list', arguments: { status: 'pending' } })
    const proposal = await proposeReadStep(input)
    expect(proposal).toMatchObject({ id: input.task.steps[0].id, failurePolicy: 'ask', arguments: { status: 'pending' } })
    expect(input.task.steps[1].title).toBe('保留后续')
  })

  it.each([
    { toolName: 'todo.create', arguments: { title: '新增待办' } },
    { toolName: 'todo.list', arguments: { status: 'unavailable' } },
    { toolName: 'todo.list', arguments: { status: 'all' } },
    { toolName: 'calendar.list_events', arguments: {} },
    { toolName: 'todo.list', arguments: { status: '{{steps.1.result}}' } },
  ])('rejects a repeated, unavailable or invalid proposal', async change => {
    await expect(proposeReadStep(fixture(change))).rejects.toThrow()
  })
})
