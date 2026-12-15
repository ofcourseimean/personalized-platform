import type { AgentTask, AgentTaskStep } from './models'

import { syncSummary, taskSource } from './taskSources'

type Schedule = NonNullable<AgentTask['schedule']>

export function parseSchedule(input: unknown, steps: AgentTaskStep[], now: Date, reads: ReadonlySet<string> = new Set()): Schedule {
  const { at, repeat } = (input ?? {}) as Record<string, unknown>
  if (typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?\+08:00$/.test(at)
    || !Number.isFinite(Date.parse(at)) || Date.parse(at) <= now.getTime()
    || new Date(Date.parse(at) + 8 * 3600000).toISOString().slice(0, 16) !== at.slice(0, 16)
    || (repeat !== 'once' && repeat !== 'daily' && repeat !== 'weekly')) {
    throw new Error('请指定未来的首次执行时间（北京时间 +08:00）和重复方式。')
  }
  if (!steps.length || !steps.every(step => step.action === 'speech.say' || step.action === 'browser.query' ||
    (steps.length === 1 && taskSource(step) && step.sync?.version === taskSource(step)?.version) ||
    (step.action === 'tool.call' && reads.has(step.toolName ?? '')))) {
    throw new Error('定时任务支持授权网页查询、本机只读工具、已登记的来源同步或固定旁白。')
  }
  return { at: Date.parse(at), repeat }
}

export function dueTime(task: AgentTask) {
  return Math.max(task.schedule?.at ?? 0, task.steps[task.currentStep]?.waitUntil ?? 0)
}

export function nextOccurrence(task: AgentTask, now = Date.now()): Partial<AgentTask> {
  const schedule = task.schedule
  if (!schedule || schedule.repeat === 'once') return {}
  const period = schedule.repeat === 'daily' ? 86400000 : 7 * 86400000
  const elapsed = Math.max(0, now - schedule.at)
  const at = schedule.at + (Math.floor(elapsed / period) + 1) * period
  const summary = syncSummary(task.steps[0]) || task.steps.flatMap(step => Array.isArray(step.result) ? [step.title + ' ' + step.result.length + ' 项'] : []).join('，')
  return {
    status: 'queued', runId: undefined, completedAt: undefined, currentStep: 0, receiptReviewCount: 0, replanCount: 0, replanSeen: undefined,
    schedule: { at, repeat: schedule.repeat, lastRun: now, summary: summary || '上次执行完毕' },
    steps: task.steps.map(step => ({
      ...step, status: 'pending', startedAt: undefined, completedAt: undefined, error: undefined,
      result: undefined, confirmed: undefined, confirmationRequired: undefined, dispatchPending: undefined,
      waitUntil: undefined, blocked: undefined, conditionCheck: undefined, retryCount: undefined,
    })),
  }
}

export function occupiesExecutor(task: AgentTask) {
  return task.status === 'running' || task.status === 'preparing' || (task.status === 'queued' && dueTime(task) <= Date.now())
}
