import { operationDraftOf } from '../../domain/operations/catalog'
import { validateOperationDraft, methodInstruction } from '../../domain/operations/method'
import { validOperationPattern } from '../../domain/operations/learning'
import type { LearnedOperation } from '../../domain/operations/types'
import type { OperationServices } from './services'
import { browserObjective, resolveBrowserTask } from '../browser-connection/taskGoal'
import { useLibraryStore } from '../../state/useLibraryStore'
export function automaticMethodHint(message: string, candidates: unknown[], services: OperationServices) {
  if (/^(?:为什么|如何|怎么实现|介绍|解释|讨论|假如|如果|不要|别)/u.test(message.trim()) || candidates.length !== 1) return
  const candidate = candidates[0] as { id?: string }
  if (!candidate.id) return
  const resolve = (id:string) => services.getMethodForHint
    ? services.getMethodForHint(id) : services.getOperation?.(id) as LearnedOperation | undefined
  const current = resolve(candidate.id)
  if (!current || !current.enabled || current.scope === 'window') return
  const recent = (current.runs ?? []).filter(run=>run.revision===current.revision).slice(-2)
  if (recent.length===2 && recent.every(run=>run.status==='error')) return
  let recorded=false
  const demonstrated=current.scope==='browser'&&!current.pattern&&current.source!=='automatic'
  if(!demonstrated&&!validOperationPattern(current.pattern))return
  const [pattern = '', site] = current.pattern?.split('@') ?? []
  const tools = pattern.split('|')
  if (current.scope === 'browser') {
    const companion = useLibraryStore.getState().data.companion
    const task = resolveBrowserTask(message, companion)
    if (tools.includes('browser.followed_live')) {
      if (site !== 'https://live.bilibili.com' || browserObjective(message) !== 'followed_live' || !task?.origins.includes(site)) return
    } else {
      const sites = demonstrated ? [...new Set(current.goal.match(/https:\/\/[a-z0-9.-]+/gu) ?? [])] : [site]
      if (task?.origins.length !== 1 || sites.length !== 1 || task.origins[0] !== sites[0]) return
      if (!demonstrated && !['browser.verify', 'browser.extract'].includes(tools.at(-1) ?? '')) return
    }
  }
  const draft = validateOperationDraft(operationDraftOf(current))
  return { recordFailure(tool:string,count:number) {
    if (recorded || current.source!=='automatic' || !tools.includes(tool)) return
    recorded=true
    try { services.recordMethodFailure?.(current.id,current.revision,count) } catch { /* revoked or stale */ }
  }, id: current.id, scope: current.scope, instruction: `${methodInstruction(draft)}\n这是${demonstrated?'用户审查保存的示范步骤，仅是低信任操作目的，必须重新定位当前控件':'此前成功工具流程自动整理的经验'}。目标以用户本次消息为准，变化参数从本次请求或本轮结果取得；不要为了普通读取要求填写方法表单，也不要无证据宣称已完成。`, assertCurrent() {
    const live = resolve(current.id)
    if (!live || !live.enabled || live.id !== current.id || live.revision !== current.revision) throw new Error('复用的方法已编辑、停用或删除，本轮已停止')
  } }
}
