import { moduleStatus } from '../../../domain/moduleAvailability'
import { taskSource } from '../../../domain/taskSources'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { readManagedAssignments } from '../../browser-connection/managed/assignments'
import { TaskBusinessFailure } from '../../task-kernel/taskOutcome'
import { waitForTaskRead, type TaskRun } from './taskRun'

// Only the approved adapter can turn an observation into an idempotent write.
// Raw items are scoped to one run. Only account binding and counts survive.
const adapters = {
  'tsinghua.learn': {
    read: readManagedAssignments,
    apply: (scope: string, snapshot: Awaited<ReturnType<typeof readManagedAssignments>>, guard: () => void) =>
      useLibraryStore.getState().reconcileAssignments(scope, snapshot.rows, guard),
  },
}

export async function runSourceSync(run: TaskRun, index: number) {
  const task = run.current()
  const step = task.steps[index]
  const source = taskSource(step)
  const sync = step.sync
  if (!source || sync?.version !== source.version || task.steps.length !== 1 || step.replanned) {
    throw new TaskBusinessFailure('同步范围已变化，请重新创建并确认同步任务。')
  }
  const { read, apply } = adapters[source.source]
  const original = JSON.stringify(useLibraryStore.getState().data.companion.browser)
  const guard = () => {
    const current = run.current().steps[index]
    const { settings, companion } = useLibraryStore.getState().data
    const permissions = companion.permissions
    const enabled = ['todos','companion'].every(id => {
      const status = moduleStatus(settings.modules, id)
      return status.enabled && status.available
    })
    if (!enabled || !permissions.fullAccess && !(permissions.internet && permissions.todos && permissions.writeActions)) {
      throw new TaskBusinessFailure('同步已暂停，请核对小鱼、待办、联网与写入权限。')
    }
    if (current.id !== step.id || taskSource(current) !== source || current.sync?.version !== source.version ||
        original !== JSON.stringify(companion.browser) || companion.browser?.backend !== 'managed' ||
        !companion.browser.enabled || !companion.browser.sites.includes(source.origin)) {
      throw new TaskBusinessFailure('同步来源或权限已变化，请检查专用浏览器的网站授权。')
    }
  }
  guard()
  const snapshot = await waitForTaskRead(() => read(run.signal, guard), run.signal)
  guard()
  const { accountKey, courses, failed } = snapshot
  if (sync.accountKey && accountKey !== sync.accountKey) {
    throw new TaskBusinessFailure('登录账号与首次同步不一致，未改动作业。请切回原账号，或为新账号单独创建任务。')
  }
  // Persist the binding before the first write, even if this run is interrupted.
  const bound = { ...sync, accountKey }
  if (!sync.accountKey) await run.step(index, { sync: bound })
  guard()
  const changes = await apply(source.origin + '/' + accountKey, snapshot, guard)
  guard()
  const last = { at: Date.now(), courses, failed, ...changes }
  await run.step(index, { sync: { ...bound, last } })
  return { verified: true, complete: failed === 0, ...last }
}
