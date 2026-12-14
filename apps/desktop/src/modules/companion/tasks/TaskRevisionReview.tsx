import type { AgentTask } from '../../../domain/models'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { AgentPermissionEngine } from '../agent/permission'
import { resolveAuthorizedTaskArguments } from '../agent/taskActionRegistry'
import { approveTaskRevision, revisionWrite } from '../agent/taskRevisionConsent'
import { validateArguments } from '../agent/toolRegistry'
import { createCompanionToolRegistry } from '../agent/tools'
import { currentPermissionEnvironment } from './executeTask'

function preview(task: AgentTask) {
  const step = task.steps[task.currentStep]
  if (!step?.replanned || !step.toolName || !step.confirmationRequired || task.status !== 'paused') return
  const registry = createCompanionToolRegistry()
  const definition = registry.lookup(step.toolName)?.definition
  if (!definition || !revisionWrite(definition)) return
  const permissions = new AgentPermissionEngine(currentPermissionEnvironment)
  try {
    const args = resolveAuthorizedTaskArguments(step.arguments, task, task.currentStep,
      name => registry.lookup(name)?.definition, permissions)
    const decision = permissions.check(definition, args)
    if ((!decision.allowed && !decision.requiresConfirmation) || !validateArguments(definition, args)) return
    return { definition, args }
  } catch { return }
}

export function TaskRevisionReview({ task }: { task: AgentTask }) {
  useLibraryStore(state => state.data)
  useLibraryStore(state => state.temporaryCompanionWorkIds)
  const review = preview(task)
  if (!review) return <p role="alert">无法核实这一步的参数或授权。请先核对原任务和当前权限。</p>
  const allow = () => {
    const store = useLibraryStore.getState()
    const current = store.data.companion.tasks.find(item => item.id === task.id)
    if (current !== task || JSON.stringify(preview(current)?.args) !== JSON.stringify(review.args)) return
    if (approveTaskRevision(current, review.args)) store.confirmAgentTaskStep(task.id)
  }
  return <section aria-label="核对调整后的步骤">
    <h3>核对第 {task.currentStep + 1} 步</h3>
    <p>原目标为「{task.goal}」</p>
    <p>{review.definition.description}（{review.definition.name}）</p>
    <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(review.args, null, 2)}</pre>
    <button className="primary-button" onClick={allow}>仅允许此步并继续</button>
  </section>
}
