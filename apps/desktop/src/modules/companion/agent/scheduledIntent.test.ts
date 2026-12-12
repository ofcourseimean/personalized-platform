import { expect, it } from 'vitest'
import { isScheduledRequest, scheduledRegistry } from './scheduledIntent'
import { createCompanionToolRegistry } from './tools'
import type { AgentApplicationServices } from './applicationServices'

it('distinguishes a future action from an inquiry about a schedule', () => {
  for (const text of ['每天晚上八点检查邮箱', '每周五提醒我交作业', '明天14:20帮我查一下日程']) expect(isScheduledRequest(text)).toBe(true)
  for (const text of ['查一下每天有几节课', '不要每天提醒我', '每周五是什么课']) expect(isScheduledRequest(text)).toBe(false)
})
it('isolates scheduling and refuses an immediate plan when the model forgets the time', async () => {
  const registry = scheduledRegistry(createCompanionToolRegistry())
  expect(registry.definitions().map(tool => tool.name)).toEqual(['task.create'])
  const result = await registry.execute({ id: 't', name: 'task.create', arguments: { title: '任务', goal: '检查', steps: [] } }, {} as AgentApplicationServices)
  expect(result.error?.code).toBe('InvalidArguments')
})
