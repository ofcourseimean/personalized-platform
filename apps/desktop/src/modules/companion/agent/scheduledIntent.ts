import { taskReadCanPlan } from './taskActionRegistry'
import { AgentToolRegistry } from './toolRegistry'

/** Defer an explicit future action, without turning questions about recurring events into jobs. */
export function isScheduledRequest(text: string) {
  if (/不用|不要|取消|停止|如何|为什么|怎么设置|是否支持/.test(text)) return false
  const timing = /定时|每天|每日|每周[一二三四五六日天]?|每晚|每早|每个星期[一二三四五六日天]?|(?:今天|明天|后天)(?:下午|上午|早上|晚上)?\s*\d{1,2}(?:点|[:：]\d{2})/u
  const request = /(?:帮我|给我|替我|请你|自动|记得)?(?:提醒我|提醒一下|检查|查看|查询|查一下|看看|查查|汇报|播报|读一下)/u
  const match = timing.exec(text)
  return Boolean(match && request.test(text.slice(match.index + match[0].length)))
}

export function scheduledRegistry(source: AgentToolRegistry) {
  const create = source.lookup('task.create')
  if (!create) throw new Error('当前无法安排定时任务。')
  const schema = create.definition.inputSchema
  const reads = source.definitions().filter(taskReadCanPlan).map(tool => tool.name)
  return new AgentToolRegistry().register({
    ...create,
    definition: { ...create.definition,
      description: create.definition.description + '。定时 tool.call 仅可选本机只读工具 ' + reads.join('、'),
      inputSchema: { ...schema, required: [...(schema.required ?? []), 'schedule'] } },
  })
}
