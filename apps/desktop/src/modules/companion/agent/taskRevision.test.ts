import { expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { buildAgentAccess, buildAgentContext } from './context'
import { AgentPermissionEngine } from './permission'
import { createAgentTaskFromDraft } from './taskPlan'
import { createCompanionToolRegistry } from './tools'
import { proposeReadSuffix } from './taskReplan'
import { approveTaskRevision, consumeTaskRevision } from './taskRevisionConsent'
import { resolveAuthorizedTaskArguments } from './taskActionRegistry'
import { taskArtifactFromResult } from '../../task-kernel/taskArtifacts'
import type { AgentModelRequest, AgentModelResponse } from './types'

const source = '{{steps.0.artifact.path}}'
const destination = 'D:\\private\\approved.pdf'
function fixture(args: Record<string, unknown> = { source }) {
  const data = createSeedLibrary()
  data.companion.computer.enabled = true
  const registry = createCompanionToolRegistry()
  const tools = registry.definitions()
  const access = buildAgentAccess(data, [])
  const permissions = new AgentPermissionEngine({
    access, policy: { autoAllow: ['read'] }, resourcePermissions: data.companion.permissions, computer: data.companion.computer,
  })
  const task = createAgentTaskFromDraft({
    title: '设备回传', goal: '取回报告，核对后复制到原定位置',
    steps: [
      { title: '设备查找', action: 'tool.call', toolName: 'device.run', arguments: { action: 'find_file', goal: '报告' }, failurePolicy: 'replan' },
      { title: '复制', action: 'tool.call', toolName: 'file.copy', arguments: { source: 'waiting', destination } },
    ],
  }, new Date(), tools)
  const result = { taskId: 'private-id', action: 'find_file', phase: 'completed', file: { savedPath: 'D:\\received\\personal.pdf', transfer: 'verified' } }
  Object.assign(task.steps[0], { status: 'completed', result })
  task.artifacts.push(taskArtifactFromResult(task.steps[0], result)!)
  task.currentStep = 1
  const generate = vi.fn(async (_input: AgentModelRequest): Promise<AgentModelResponse> => ({
    type: 'tool_call', call: { id: 'proposal', name: 'task.revise_steps', arguments: {
      replaceCount: 1, steps: [{ title: '复制核验产物', toolName: 'file.copy', arguments: args }],
    } },
  }))
  return {
    task, permissions, tools, index: 1, signal: new AbortController().signal, failure: 'receipt' as const,
    context: buildAgentContext(data, access), provider: { id: 'fixture', generate, testConnection: async () => '' },
  }
}

it('binds a verified device artifact locally without disclosing paths or inheriting an approval', async () => {
  const input = fixture()
  const steps = await proposeReadSuffix(input)
  expect(steps[0]).toBe(input.task.steps[0])
  expect(steps[1]).toMatchObject({ replanned: true, status: 'pending', failurePolicy: 'ask', arguments: { source, destination } })
  const request = JSON.stringify(input.provider.generate.mock.calls)
  expect(request).toContain('artifact.path')
  expect(request).not.toMatch(/private-id|approved.pdf|personal.pdf/)
  const task = { ...input.task, steps, status: 'paused' as const }
  const args = resolveAuthorizedTaskArguments(steps[1].arguments, task, 1, name => input.tools.find(tool => tool.name === name), input.permissions)
  expect(args).toEqual({ source: 'D:\\received\\personal.pdf', destination })
  steps[1].confirmationRequired = true
  expect(approveTaskRevision(task, args)).toBe(true)
  steps[1].confirmed = true
  expect(consumeTaskRevision(task, steps[1], { destination: 'D:\\other' })).toBeFalsy()
  expect(consumeTaskRevision(task, steps[1], args)).toBeFalsy()
  approveTaskRevision(task, args)
  expect(consumeTaskRevision(task, JSON.parse(JSON.stringify(steps[1])), args)).toBeFalsy()
  expect(consumeTaskRevision(task, steps[1], args)).toBe(true)
  expect(consumeTaskRevision(task, steps[1], args)).toBeFalsy()
})

it('rejects changed targets, raw paths, ambiguous or missing evidence, and unresolved dispatches', async () => {
  for (const args of [{ source, destination: 'D:\\other' }, { source: 'D:\\other' }, { source: '{{steps.0.file.savedPath}}' }]) {
    await expect(proposeReadSuffix(fixture(args))).rejects.toThrow()
  }
  const absent = fixture()
  absent.task.artifacts = []
  await expect(proposeReadSuffix(absent)).rejects.toThrow('唯一')
  const ambiguous = fixture()
  ambiguous.task.artifacts.push(ambiguous.task.artifacts[0])
  await expect(proposeReadSuffix(ambiguous)).rejects.toThrow('唯一')
  const unknown = fixture()
  unknown.task.steps[0].dispatchPending = true
  await expect(proposeReadSuffix(unknown)).rejects.toThrow()
  expect(unknown.provider.generate).not.toHaveBeenCalled()
})

it('checks the receipt producer before sharing even result counts after resuming', async () => {
  const input = fixture()
  const prior = input.task.steps[0]
  Object.assign(prior, { toolName: 'todo.list', arguments: {}, result: [] })
  input.task.artifacts = []
  const check = input.permissions.check.bind(input.permissions)
  vi.spyOn(input.permissions, 'check').mockImplementation((tool, args) =>
    tool.name === 'todo.list' ? { allowed: false, reason: '已撤销' } : check(tool, args))
  await expect(proposeReadSuffix(input)).rejects.toThrow('前序结果的授权已改变')
  expect(input.provider.generate).not.toHaveBeenCalled()
})

it('binds the calendar date into a proposed todo locally and stops if the date is missing', async () => {
  const input = fixture()
  const { task, tools, permissions } = input
  task.goal = '查日历和待办，按日历第一项日期创建待办“带上报告”'
  const first = { date: '2027-01-23', title: '私密日程' }
  Object.assign(task.steps[0], { toolName: 'calendar.list_events', arguments: {}, result: [first] })
  Object.assign(task.steps[1], { toolName: 'todo.list', arguments: {} })
  task.artifacts = []
  input.provider.generate.mockResolvedValue({ type: 'tool_call', call: { id: 'proposal', name: 'task.revise_steps', arguments: {
    replaceCount: 1, steps: [
      { title: '查看待办', toolName: 'todo.list', arguments: {} },
      { title: '新增待办', toolName: 'todo.create', arguments: { title: '带上报告', dueDate: '{{steps.0.0.date}}' } },
    ],
  } } })
  const steps = await proposeReadSuffix(input)
  expect(JSON.stringify(input.provider.generate.mock.calls)).not.toMatch(/2027-01-23|私密日程/)
  expect(resolveAuthorizedTaskArguments(steps[2].arguments, { ...task, steps }, 2, name => tools.find(tool => tool.name === name), permissions))
    .toEqual({ title: '带上报告', dueDate: first.date })
  task.steps[0].result = []
  await expect(proposeReadSuffix(input)).rejects.toThrow('字段不存在')
})
