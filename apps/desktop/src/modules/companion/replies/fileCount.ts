import type { AgentToolResult } from '../agent/types'
import { object, safeError } from './safety'

export function fileCountAnswer(result: AgentToolResult) {
  if (!result.success) return `没能统计文件数量。${safeError(result.error?.message)}`
  const { count, complete } = object(result.data)
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || typeof complete !== 'boolean') return '暂时无法核实文件数量。'
  if (complete) return count ? `按文件名统计，共 ${count} 份。` : '没有找到符合条件的文件。'
  return count ? `目前至少找到 ${count} 份，目录还没有查完。` : '目录还没有查完，暂时无法确认文件数量。'
}
