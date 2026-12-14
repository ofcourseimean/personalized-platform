import { useEffect, useRef } from 'react'
import { FILE_TTL, TASK_TTL } from '@yiyu/sync'
import type { AgentTask } from '../../../domain/models'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { getActiveDeviceLink } from '../../device-link/runtime'
import { projectVerifiedDeviceReceipt, TaskStepBlocked, verifyTaskToolOutcome } from '../../task-kernel/taskOutcome'
import { deliveryReceipt } from './deliveryReceipt'

export function useRemoteTaskWait(tasks: AgentTask[]) {
  const cancelled = useRef(new Set<string>())

  useEffect(() => {
    const remoteTasks = tasks.flatMap(task => {
      const step = task.steps[task.currentStep]
      if ((task.status === 'paused' || task.status === 'cancelled') && step?.remoteTaskId && step.blocked === 'waiting') {
        if (task.status === 'cancelled' && cancelled.current.has(step.remoteTaskId)) return []
        const file = step.arguments?.action === 'find_file' || step.toolName === 'device.task_status'
        const deadline = step.delivery?.expires ?? Date.parse(task.updatedAt) + TASK_TTL + (file ? FILE_TTL : 0)
        return [{ task, remoteTaskId: step.remoteTaskId, cancelled: task.status === 'cancelled', delivery: step.delivery, deadline }]
      }
      return []
    })
    if (!remoteTasks.length) return

    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const observe = async () => {
      // A verified receipt can already be stored locally when the app restarts
      // after the deadline. Read it before expiring outstanding waits.
      const client = getActiveDeviceLink()
      if (client?.getSnapshot().ready) {
        for (const request of remoteTasks) {
          if (disposed) return
          const { task: pendingTask, remoteTaskId, delivery } = request
          const id = pendingTask.id
          if (delivery) {
            if (client.getSnapshot().me !== delivery.sender) continue
            const row = await client.row(remoteTaskId).catch(() => undefined)
            if (disposed) return
            const settle = useLibraryStore.getState().settleAgentTaskWait
            if (!row) {
              if (Date.now() > delivery.expires - FILE_TTL + 30_000) void settle(id, remoteTaskId, { error: '无法核对原文件传输记录。', uncertain: true })
              continue
            }
            const matched = row.payload.type === 'file' && row.route.id === delivery.transferId && row.route.from === delivery.sender && row.route.to === delivery.recipient
            if (!matched) {
              void settle(id, remoteTaskId, { error: '原文件传输身份无法核对。', uncertain: true })
              continue
            }
            if (request.cancelled) {
              if (row.transfer === 'verified' || cancelled.current.has(remoteTaskId)) continue
              try {
                await client.files.cancel(remoteTaskId)
                cancelled.current.add(remoteTaskId)
              } catch { /* The next connected pass can send the cancellation. */ }
              continue
            }
            const receipt = deliveryReceipt(pendingTask, { id: row.route.id, from: row.route.from, to: row.route.to, transfer: row.transfer, expires: row.route.expires, file: true })
            if (receipt) void settle(id, remoteTaskId, receipt)
            continue
          }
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
          if (task.payload.type !== 'task' || task.route.from !== client.getSnapshot().me ||
            task.route.id !== remoteTaskId && task.payload.continuation?.task !== remoteTaskId) {
            void useLibraryStore.getState().settleAgentTaskWait(id, remoteTaskId, { error: '原跨端任务与回执不一致。', uncertain: true })
            continue
          }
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
      if (disposed) return
      const active = remoteTasks.filter(request => {
        if (Number.isFinite(request.deadline) && request.deadline > Date.now()) return true
        if (!request.cancelled) void useLibraryStore.getState().settleAgentTaskWait(request.task.id, request.remoteTaskId, {
          error: '等待原设备回执已到期，执行结果尚未核实，请先查看设备联动。', uncertain: true,
        })
        return false
      })
      if (!active.length) return
      const recent = active.some(request => Date.now() - Date.parse(request.task.updatedAt) < 120_000)
      if (!disposed) timer = setTimeout(() => { void observe() }, recent ? 3000 : 30_000)
    }
    void observe()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [tasks])
}
