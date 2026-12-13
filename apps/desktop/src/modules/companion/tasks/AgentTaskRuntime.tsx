import { useEffect, useRef, useState } from 'react'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { TaskRun, taskAbortError } from './taskRun'
import { useScheduledTask } from './taskSchedule'
import { useRemoteTaskWait } from './useRemoteTaskWait'
import { AgentTaskWorkspace } from './AgentTaskWorkspace'
import { forgetTaskResults } from './taskResultMemory'

function taskById(id: string) {
  return useLibraryStore.getState().data.companion.tasks.find(task => task.id === id)
}

export function AgentTaskRuntime() {
  const tasks = useLibraryStore((state) => state.data.companion.tasks)
  const [completedRuns, setCompletedRuns] = useState(0)
  const active = useRef<{ run: TaskRun; controller: AbortController } | undefined>(undefined)
  const audio = useRef<HTMLAudioElement | undefined>(undefined)
  const queued = useScheduledTask(tasks, completedRuns)
  useRemoteTaskWait(tasks)
  useEffect(() => {
    for (const task of tasks) if (task.status === 'completed' || task.status === 'cancelled') forgetTaskResults(task.id)
  }, [tasks])

  useEffect(() => {
    const currentRun = active.current
    if (currentRun) {
      const running = tasks.find((task) => task.id === currentRun.run.taskId)
      if (!running || running.runId !== currentRun.run.runId) currentRun.controller.abort(taskAbortError())
      return
    }
    if (!queued) return
    const controller = new AbortController()
    const run = new TaskRun(queued.id, controller.signal, taskById, useLibraryStore.getState().updateAgentTask)
    active.current = { run, controller }
    void Promise.resolve().then(async () => {
      await run.claim()
      const { executeTask } = await import('./executeTask').catch(() => {
        throw new Error('暂时无法加载任务执行组件。请在任务工作区继续，必要时重启一隅。')
      })
      run.current()
      await executeTask(run, audio)
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') return
      const latest = taskById(queued.id)
      if (controller.signal.aborted || latest?.runId !== run.runId) return
      const message = error instanceof Error ? error.message : '任务准备失败'
      void useLibraryStore.getState().updateAgentTask(queued.id, { status: 'failed', error: message, runId: undefined }, run.runId)
    }).finally(() => {
      if (active.current?.run === run) active.current = undefined
      setCompletedRuns((value) => value + 1)
    })
  }, [completedRuns, queued, tasks])

  useEffect(() => () => {
    const running = active.current
    if (running) {
      running.controller.abort(taskAbortError())
      if (taskById(running.run.taskId)?.runId === running.run.runId) {
        useLibraryStore.getState().pauseAgentTask(running.run.taskId)
      }
    }
    audio.current?.pause()
  }, [])
  return <AgentTaskWorkspace />
}
