import type { AgentTask, TodoItem } from '../domain/models'
import { interruptTaskStep, retainAgentTasks, uncertainTaskStep } from '../domain/agentTaskState'
import type { LibraryStore } from './libraryStoreTypes'
import { taskArtifactFromResult } from '../modules/task-kernel/taskArtifacts'
import { commitLibraryData, type LibraryStoreSetter } from './persistence'

type TaskActions = Pick<LibraryStore, 'addAgentTask' | 'updateAgentTask' | 'pauseAgentTask' | 'resumeAgentTask' | 'confirmAgentTaskStep' | 'cancelAgentTask' | 'clearFinishedAgentTasks' | 'settleAgentTaskWait' | 'queueAgentTaskDelivery' | 'finishAgentTaskTodo'>

function activeRecordingStart(task: AgentTask) {
  let start = -1
  task.steps.forEach((step, index) => {
    if (step.status !== 'completed') return
    if (step.action === 'screen.record_start') start = index
    if (step.action === 'screen.record_stop') start = -1
  })
  return start
}

export function createAgentTaskSlice(get: () => LibraryStore, set: LibraryStoreSetter): TaskActions {
  const saveTasks = (tasks: AgentTask[]) => {
    const current = get().data
    return commitLibraryData({ ...current, companion: { ...current.companion, tasks: retainAgentTasks(tasks) } }, set)
  }
  const change = (id: string, update: (task: AgentTask) => AgentTask) => {
    const tasks = get().data.companion.tasks
    const updated = tasks.map((task) => task.id === id ? update(task) : task)
    return updated.some((task, index) => task !== tasks[index]) ? saveTasks(updated) : Promise.resolve(false)
  }
  return {
    addAgentTask: (task) => saveTasks([...get().data.companion.tasks, task]),
    updateAgentTask: (id, changes, expectedRunId) => change(id, task => {
      const matches = expectedRunId === null
        ? task.status === 'queued' && !task.runId
        : task.runId === expectedRunId && ['preparing', 'running'].includes(task.status)
      return matches ? { ...task, ...changes, updatedAt: new Date().toISOString() } : task
    }),
    queueAgentTaskDelivery: (id, stepId) => change(id, task => {
      const step = task.steps[task.currentStep]
      if (task.status !== 'paused' || step?.id !== stepId || step.action !== 'result.deliver' || !step.confirmationRequired || step.blocked || step.delivery) return task
      return { ...task, status: 'queued', error: undefined, updatedAt: new Date().toISOString() }
    }),
    finishAgentTaskTodo: (id, runId, stepId, title, note) => {
      const current = get().data
      const task = current.companion.tasks.find(item => item.id === id)
      const step = task?.steps[task.currentStep]
      if (task?.runId !== runId || task.status !== 'running' || step?.id !== stepId || step.action !== 'result.deliver'
        || step.deliveryKind !== 'todo' || step.status !== 'running' || !step.confirmationRequired) return Promise.resolve(false)
      const at = new Date().toISOString()
      const todoId = `todo-agent-${stepId}`
      if (current.planner.todos.some(todo => todo.id === todoId)) return Promise.resolve(false)
      const steps = task.steps.map(item => item === step ? {
        ...item, status: 'completed' as const, confirmationRequired: undefined, completedAt: at, error: undefined,
        result: { verified: true, kind: 'todo', id: todoId },
      } : item)
      const todo: TodoItem = {
        id: todoId, title, note, taskPrivateNote: true, priority: 'medium', repeat: 'none',
        completed: false, completedDates: [], quotaCompletions: [], createdAt: at,
      }
      return commitLibraryData({
        ...current,
        planner: { ...current.planner, todos: [todo, ...current.planner.todos] },
        companion: { ...current.companion, tasks: current.companion.tasks.map(item => item === task ? { ...item, steps, error: undefined, updatedAt: at } : item) },
      }, set)
    },
    settleAgentTaskWait: (id, remoteTaskId, receipt) => change(id, task => {
      const current = task.steps[task.currentStep]
      if (task.status !== 'paused' || current?.blocked !== 'waiting' || current.remoteTaskId !== remoteTaskId) return task
      const now = new Date().toISOString()
      const failure = 'error' in receipt
      const uncertain = failure && receipt.uncertain
      const restartRecording = !failure && activeRecordingStart(task) >= 0
      const artifact = failure ? undefined : taskArtifactFromResult(current, receipt.result)
      const steps = task.steps.map(step => step === current ? {
        ...step, status: uncertain ? 'pending' as const : failure ? 'failed' as const : 'completed' as const,
        blocked: uncertain ? 'uncertain' as const : undefined, remoteTaskId: undefined,
        completedAt: uncertain ? undefined : now,
        error: failure ? receipt.error : undefined, result: failure ? undefined : receipt.result,
        ...(failure && !uncertain ? { delivery: undefined } : {}),
      } : step)
      return {
        ...task, steps, updatedAt: now, ...(artifact ? { artifacts: [...task.artifacts, artifact] } : {}),
        status: uncertain || restartRecording ? 'paused' : failure ? 'failed' : 'queued',
        error: failure ? receipt.error : restartRecording ? '远端已完成。继续时会重新开始录制。' : undefined,
      }
    }),
    pauseAgentTask: (id) => change(id, (task) => {
      if (!['queued', 'preparing', 'running'].includes(task.status)) return task
      const steps = task.steps.map(step => ({ ...interruptTaskStep(step), confirmed: undefined }))
      return {
        ...task,
        status: 'paused',
        runId: undefined,
        error: steps[task.currentStep]?.blocked ? uncertainTaskStep : undefined,
        updatedAt: new Date().toISOString(),
        steps,
      }
    }),
    resumeAgentTask: (id) => change(id, (task) => {
      if (!['paused', 'failed'].includes(task.status) || task.steps.some(step => step.blocked || step.dispatchPending)) return task
      const restartAt = activeRecordingStart(task)
      const steps = task.steps.map((step, index) => {
        const replayMedia = restartAt >= 0 && index >= restartAt && ['screen.record_start', 'screen.record_stop', 'speech.say', 'wait', 'app.open'].includes(step.action)
        if (step.status === 'failed' || step.status === 'running' || replayMedia) {
          return {
            ...step, status: 'pending' as const, startedAt: undefined, completedAt: undefined, error: undefined,
            confirmed: undefined, waitUntil: replayMedia ? undefined : step.waitUntil,
          }
        }
        return { ...step, confirmed: undefined }
      })
      const currentStep = steps.findIndex((step) => step.status !== 'completed' && step.status !== 'skipped')
      return { ...task, status: 'queued', steps, currentStep: currentStep < 0 ? 0 : currentStep, error: undefined, completedAt: undefined, updatedAt: new Date().toISOString() }
    }),
    confirmAgentTaskStep: (id) => change(id, (task) => {
      if (task.status !== 'paused') return task
      const step = task.steps[task.currentStep]
      if (!step?.confirmationRequired || step.action === 'result.deliver' || task.steps.some(item => item.blocked || item.dispatchPending)) return task
      const restartAt = activeRecordingStart(task)
      return {
        ...task,
        status: 'queued',
        currentStep: restartAt >= 0 ? restartAt : task.currentStep,
        error: undefined,
        updatedAt: new Date().toISOString(),
        steps: task.steps.map((item, index) => {
          if (index === task.currentStep) {
            return { ...item, status: 'pending' as const, confirmed: true, confirmationRequired: false, startedAt: undefined, completedAt: undefined, error: undefined }
          }
          if (restartAt >= 0 && index >= restartAt && ['screen.record_start', 'screen.record_stop', 'speech.say', 'wait', 'app.open'].includes(item.action)) {
            return {
              ...item, status: 'pending' as const, result: undefined, confirmed: undefined,
              confirmationRequired: undefined, startedAt: undefined, completedAt: undefined, error: undefined, waitUntil: undefined,
            }
          }
          return item
        }),
      }
    }),
    cancelAgentTask: (id) => change(id, (task) => {
      if (['completed', 'cancelled'].includes(task.status)) return task
      const steps = task.steps.map(step => ({ ...interruptTaskStep(step), confirmed: undefined, confirmationRequired: undefined }))
      return {
        ...task,
        status: 'cancelled',
        runId: undefined,
        error: steps[task.currentStep]?.blocked === 'uncertain' ? uncertainTaskStep : undefined,
        updatedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        steps,
      }
    }),
    clearFinishedAgentTasks: () => saveTasks(get().data.companion.tasks.filter((task) => !['completed', 'cancelled'].includes(task.status))),
  }
}
