import { useLibraryStore } from '../../../state/useLibraryStore'
import type { WorkflowIntent } from './workflowIntent'

// The transient conversation branch displays results locally, with no follow-up model call.
export async function lookupLocalFile(plan: Extract<WorkflowIntent, {mode:'file_lookup'}>, signal?: AbortSignal) {
  const current = () => useLibraryStore.getState().data.companion.computer
  const signature = JSON.stringify(current())
  const guard = () => {
    signal?.throwIfAborted()
    if (!current().enabled || JSON.stringify(current()) !== signature) throw Error('权限已变化')
  }
  if (!current().enabled) return '请先开启小鱼的电脑能力。'
  try {
    const { findAuthorizedFiles } = await import('../../device-link/authorizedFiles')
    const { hits, complete } = await findAuthorizedFiles(plan.query, guard, plan.folder)
    guard()
    if (!hits.length) return complete ? '没找到「'+plan.query+'」。' : '搜索尚未完成，已查范围内没找到匹配文件。'
    return [complete ? '找到以下文件。' : '只查完了部分目录，已找到以下文件。',
      ...hits.slice(0, 8).map(file => file.path), ...(hits.length > 8 ? ['仅显示前八份，可补充目录或完整文件名。'] : [])].join('\n')
  } catch {
    signal?.throwIfAborted()
    return '未能完成本机查找，请检查电脑能力与目录权限。'
  }
}
