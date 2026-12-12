import type { AgentTask, AgentTaskStep } from '../../../domain/models'

type ReadTask = (id: string) => AgentTask | undefined
type UpdateTask = (id: string, changes: Partial<AgentTask>, expectedRunId: string | null) => Promise<boolean>

export function taskAbortError() {
  return new DOMException('任务已暂停或停止', 'AbortError')
}

/** Stop waiting on reads whose native provider cannot abort the request itself. */
export function waitForTaskRead<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? taskAbortError())
    signal.addEventListener('abort', abort, { once: true })
    void Promise.resolve().then(() => {
      signal.throwIfAborted()
      return read()
    }).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

export class TaskRun {
  readonly runId = crypto.randomUUID()
  readonly taskId: string
  readonly signal: AbortSignal
  private readonly read: ReadTask
  private readonly update: UpdateTask

  constructor(
    taskId: string,
    signal: AbortSignal,
    read: ReadTask,
    update: UpdateTask,
  ) {
    this.taskId = taskId
    this.signal = signal
    this.read = read
    this.update = update
  }

  async claim() {
    this.signal.throwIfAborted()
    const saved = await this.update(this.taskId, { status: 'preparing', runId: this.runId, error: undefined }, null)
    this.current()
    if (!saved) throw new Error('任务检查点保存失败，未开始执行。')
  }

  current() {
    this.signal.throwIfAborted()
    const task = this.read(this.taskId)
    if (!task || task.runId !== this.runId || !['running', 'preparing'].includes(task.status)) throw taskAbortError()
    return task
  }

  async commit(changes: Partial<AgentTask>) {
    this.current()
    if (!await this.update(this.taskId, changes, this.runId)) {
      throw new Error('任务检查点保存失败，停止执行后续步骤。')
    }
  }

  async step(index: number, changes: Partial<AgentTaskStep>, taskChanges: Partial<AgentTask> = {}) {
    const task = this.current()
    const steps = task.steps.map((step, stepIndex) => stepIndex === index ? { ...step, ...changes } : step)
    await this.commit({ ...taskChanges, steps, currentStep: index })
  }
}
