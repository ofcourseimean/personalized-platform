import { taskSource } from '../../../domain/taskSources'
import { parseSchedule } from '../../../domain/taskSchedule'
import type { AgentTask, AgentTaskAction, AgentTaskCondition, AgentTaskFailurePolicy, AgentTaskStep } from '../../../domain/models'
import { agentDestinations } from './featureContract'
import { normalizeTaskCondition } from '../../task-kernel/taskCondition'
import { assertPriorTaskReferences } from '../../task-kernel/taskReferences'
import { browserResultIndex } from '../../task-kernel/taskDelivery'
import { taskReadCanPlan } from './taskActionRegistry'
import { validateTaskArgumentTemplate } from './taskArguments'
import type { AgentToolDefinition } from './types'

export interface AgentTaskStepDraft {
  title: string
  action: AgentTaskAction
  failurePolicy?: AgentTaskFailurePolicy
  destination?: string
  text?: string
  durationMs?: number
  source?: string
  fps?: number
  toolName?: string
  arguments?: Record<string, unknown>
  condition?: AgentTaskCondition
  deliveryKind?: 'todo' | 'device'
}

export interface AgentTaskDraft {
  title: string
  goal: string
  schedule?: unknown
  steps: AgentTaskStepDraft[]
}

const actions = new Set<AgentTaskAction>(['source.sync', 'browser.query', 'result.deliver', 'app.open', 'speech.say', 'wait', 'wait_until', 'screen.record_start', 'screen.record_stop', 'tool.call'])
const failurePolicies = new Set<AgentTaskFailurePolicy>(['retry', 'replan', 'ask', 'stop'])

function requiredText(value: unknown, label: string, maximum: number) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}不能为空`)
  const clean = value.trim()
  if (clean.length > maximum) throw new Error(`${label}不能超过 ${maximum} 个字符`)
  return clean
}

export function createAgentTaskFromDraft(input: AgentTaskDraft, now = new Date(), availableTools: Set<string> | AgentToolDefinition[] = new Set<string>()): AgentTask {
  const title = requiredText(input.title, '任务标题', 80)
  const goal = requiredText(input.goal, '任务目标', 500)
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > 32) throw new Error('任务计划需要 1–32 个步骤')
  const definitions = availableTools instanceof Set ? undefined : new Map(availableTools.map(tool => [tool.name, tool]))
  const names = availableTools instanceof Set ? availableTools : new Set(definitions!.keys())
  let recording = false
  const steps = input.steps.map((draft, index) => {
    if (!actions.has(draft.action)) throw new Error(`第 ${index + 1} 步使用了不支持的动作`)
    const step: AgentTaskStep = {
      id: `task-step-${crypto.randomUUID()}`,
      title: requiredText(draft.title, `第 ${index + 1} 步标题`, 100),
      action: draft.action,
      status: 'pending' as const,
      failurePolicy: failurePolicies.has(draft.failurePolicy ?? 'stop') ? draft.failurePolicy ?? 'stop' : 'stop',
      destination: draft.destination?.trim() || undefined,
      text: draft.text?.trim() || undefined,
      durationMs: draft.durationMs,
      source: draft.source?.trim() || undefined,
      fps: draft.fps,
      toolName: draft.toolName?.trim() || undefined,
      arguments: draft.arguments,
    }
    if (step.action === 'source.sync') {
      const source = taskSource(step)
      if (!source || input.steps.length !== 1 || step.arguments || step.text || step.toolName || draft.condition || draft.deliveryKind) {
        throw new Error('同步需要一个独立步骤，请选择已支持的数据来源和目标。')
      }
      step.title = source.label
      step.sync = { version: source.version }
      step.failurePolicy = 'ask'
    }
    if (step.action === 'browser.query') {
      step.text = requiredText(step.text, '网页查询目标', 300)
      if (recording || /\{\{|https?:\/\/[^\s]*[?#@]|密码|验证码|令牌/iu.test(step.text)) throw new Error('网页查询请使用不含凭据和动态引用的普通目标，并在录屏之外执行。')
      step.failurePolicy = 'ask'
    }
    if (step.action === 'result.deliver') {
      if (recording || input.schedule !== undefined || !draft.deliveryKind || !['todo', 'device'].includes(draft.deliveryKind)) {
        throw new Error('结果交接需要选择待办或配对设备，并在非录制、非定时任务中执行。')
      }
      const source = browserResultIndex(step.source)
      if (source === undefined || source >= index || input.steps[source].action !== 'browser.query') {
        throw new Error('只可交接本任务已有网页查询的结果引用。')
      }
      if ((step.destination?.length ?? 0) > 80 || /\{\{|https?:|[\r\n]/u.test(step.destination ?? '')) throw new Error('交接目标应为普通名称。')
      step.deliveryKind = draft.deliveryKind
      step.failurePolicy = 'ask'
    }
    if (step.action === 'app.open' && (!step.destination || !agentDestinations.includes(step.destination))) throw new Error(`第 ${index + 1} 步缺少受支持的页面目标`)
    if (step.action === 'speech.say' && !step.text) throw new Error(`第 ${index + 1} 步缺少旁白文字`)
    if (step.text && step.text.length > 1200) throw new Error(`第 ${index + 1} 步旁白不能超过 1200 个字符`)
    if (step.action === 'wait') step.durationMs = Math.max(250, Math.min(60_000, Math.round(step.durationMs ?? 1000)))
    if (step.action === 'wait_until') {
      if (recording) throw new Error('条件等待不能穿插在录制过程中。')
      const condition = normalizeTaskCondition(draft.condition)
      const tool = definitions?.get(condition.toolName)
      if (!tool || !taskReadCanPlan(tool) || !validateTaskArgumentTemplate(tool, condition.arguments)) throw new Error('条件等待需要可用且参数有效的本机只读工具。')
      step.condition = condition
      step.failurePolicy = draft.failurePolicy === 'replan' ? 'replan' : 'stop'
    }
    if (step.action === 'tool.call') {
      if (!step.toolName || !names.has(step.toolName)) throw new Error(`第 ${index + 1} 步使用了不可加入任务的 Tool`)
      if (!step.arguments || typeof step.arguments !== 'object' || Array.isArray(step.arguments)) throw new Error(`第 ${index + 1} 步缺少 Tool 参数对象`)
      if (JSON.stringify(step.arguments).length > 20_000) throw new Error(`第 ${index + 1} 步 Tool 参数过大`)
      const tool = definitions?.get(step.toolName)
      if (tool && !validateTaskArgumentTemplate(tool, step.arguments)) throw new Error(`第 ${index + 1} 步 Tool 参数不符合要求`)
    }
    if (step.action === 'screen.record_start') {
      if (recording) throw new Error('同一任务不能重复开始录屏')
      recording = true
      step.source = step.source || 'desktop'
      step.fps = Math.max(5, Math.min(60, Math.round(step.fps ?? 30)))
    }
    if (step.action === 'screen.record_stop') {
      if (!recording) throw new Error('停止录屏之前必须先开始录屏')
      recording = false
    }
    return step
  })
  steps.forEach((step, index) => {
    if (step.action === 'tool.call' || step.action === 'wait_until') assertPriorTaskReferences(step.condition?.arguments ?? step.arguments, steps, index)
  })
  if (recording) throw new Error('录屏任务必须包含停止录屏步骤')
  const timestamp = now.toISOString()
  return {
    id: `agent-task-${crypto.randomUUID()}`,
    title,
    goal,
    status: 'queued',
    ...(input.schedule === undefined ? {} : { schedule: parseSchedule(input.schedule, steps, now, definitions ? new Set([...definitions.values()].filter(taskReadCanPlan).map(tool => tool.name)) : undefined) }),
    steps,
    currentStep: 0,
    artifacts: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  }
}
