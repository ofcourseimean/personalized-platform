import { useEffect, useRef } from 'react'
import type { AgentTask } from '../../../domain/models'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { getActiveDeviceLink } from '../../device-link/runtime'
import { projectVerifiedDeviceReceipt, TaskStepBlocked, verifyTaskToolOutcome } from '../../task-kernel/taskOutcome'

export function useRemoteTaskWait(tasks: AgentTask[]) {
  const cancelled = useRef(new Set<string>())

  useEffect(() => {
    const remoteTasks = tasks.flatMap(task => {
      const step = task.steps[task.currentStep]
      if ((task.status === 'paused' || task.status === 'cancelled') && step?.remoteTaskId && step.blocked === 'waiting') {
        if (task.status === 'cancelled' && cancelled.current.has(step.remoteTaskId)) return []
        return [{ id: task.id, remoteTaskId: step.remoteTaskId, cancelled: task.status === 'cancelled' }]
      }
      return []
    })
    if (!remoteTasks.length) return

    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const observe = async () => {
      const client = getActiveDeviceLink()
      if (client?.getSnapshot().ready) {
        for (const request of remoteTasks) {
          if (disposed) return
          const { id, remoteTaskId } = request
          if (request.cancelled) {
            if (cancelled.current.has(remoteTaskId)) continue
            try {
              await client.cancel(remoteTaskId)
              cancelled.current.add(remoteTaskId)
            } catch { /* The next connected pass can send the cancellation. */ }
            continue
          }
          const progress = await client.taskProgress(remoteTaskId).catch(() => undefined)
          if (disposed || !progress) continue
          const { task, file } = progress
          if (task.payload.type !== 'task') continue
          const transferFailed = file?.transfer === 'cancelled' || file?.transfer === 'rejected'
          const receipt = {
            taskId: remoteTaskId,
            action: task.payload.action,
            deliveryDeadline: file?.route.expires ?? task.route.expires,
            phase: transferFailed ? 'failed' : task.route.expires <= Date.now() && !['completed', 'submitted'].includes(task.phase) ? 'expired' : task.phase,
            answer: task.answer,
            file: file?.payload.type === 'file' ? { name: file.payload.name, transfer: file.transfer, savedPath: file.savedPath } : undefined,
          }
          const { settleAgentTaskWait } = useLibraryStore.getState()
          try {
            verifyTaskToolOutcome('device.run', receipt)
          } catch (error) {
            if (error instanceof TaskStepBlocked && error.phase === 'waiting') continue
            const message = error instanceof Error ? error.message : '无法核对目标设备回执。'
            void settleAgentTaskWait(id, remoteTaskId, { error: message, uncertain: error instanceof TaskStepBlocked })
            continue
          }
          void settleAgentTaskWait(id, remoteTaskId, {
            result: projectVerifiedDeviceReceipt(receipt),
          })
        }
      }
      if (!disposed) timer = setTimeout(() => { void observe() }, 3000)
    }
    void observe()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [tasks])
}
