import type { AgentTaskStep } from './models'

// A source owns its extraction and reconciliation contract. Model drafts
// select a registered pair, never a request URL, page script or write payload.
export const taskSources = [{
  source: 'tsinghua.learn', destination: 'assignments', version: 1,
  origin: 'https://learn.tsinghua.edu.cn', label: '清华网络学堂 → 一隅作业',
  scope: '读取当前学期各门课，忽略补交等项目。仅新增、改期或标记本站导入的作业已交，保留手动已交记录，不向学校提交。',
}] as const

export function taskSource(step: Pick<AgentTaskStep,'action'|'source'|'destination'>) {
  if (step.action !== 'source.sync') return
  return taskSources.find(item => item.source === step.source && item.destination === step.destination)
}

export const sourceInstructions = taskSources.map(item =>
  item.label + ' 使用单步骤 ' + JSON.stringify({ action:'source.sync', title:item.label, source:item.source, destination:item.destination }) +
  '。' + item.scope).join('\n')

export function syncSummary(step: AgentTaskStep) {
  const receipt = step.sync?.last
  if (!receipt) return ''
  const { courses, failed, created, updated, submitted, ignored } = receipt
  return '已检查 ' + (courses-failed) + '/' + courses + ' 门课' + (failed ? '，另有 ' + failed + ' 门未核实，保留原记录' : '') +
    '，新增 ' + created + '，改期 ' + updated + '，已交 ' + submitted + '，跳过 ' + ignored
}
