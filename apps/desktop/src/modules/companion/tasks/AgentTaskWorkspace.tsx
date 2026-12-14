import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { openDeviceLinkDesk } from '../../device-link/runtime'
import { AgentTaskCard } from './AgentTaskCard'
import { taskWorkspaceEvent } from './taskWorkspaceEvent'

function DeliveryReviewUnavailable() {
  return <p role="alert">暂时无法打开交接详情。交接任务已保留。<button type="button" onClick={() => window.location.reload()}>重新载入一隅</button></p>
}

const TaskDeliveryReview = lazy(() => import('./TaskDeliveryReview')
  .then(module => ({ default: module.TaskDeliveryReview }))
  .catch(() => ({ default: DeliveryReviewUnavailable })))
const TaskRevisionReview = lazy(() => import('./TaskRevisionReview')
  .then(module => ({ default: module.TaskRevisionReview }))
  .catch(() => ({ default: () => <p role="alert">无法载入写入详情。任务已暂停，请重新打开一隅。</p> })))

export function AgentTaskWorkspace() {
  const [selected, setSelected] = useState<string>()
  const close = useRef<HTMLButtonElement>(null)
  const open = selected !== undefined
  const tasks = useLibraryStore(state => state.data.companion.tasks)
  useEffect(() => {
    const show = (event: Event) => setSelected((event as CustomEvent<string>).detail)
    window.addEventListener(taskWorkspaceEvent, show)
    let active = true
    let unlisten: (() => void) | undefined
    if ('__TAURI_INTERNALS__' in window) void listen<string>('companion:task-workspace', event => {
      if (!active) return
      setSelected(event.payload)
      const main = getCurrentWindow()
      void main.show().then(() => main.setFocus()).catch(() => undefined)
    }).then(cleanup => { if (active) unlisten = cleanup; else cleanup() }).catch(() => undefined)
    return () => { active = false; unlisten?.(); window.removeEventListener(taskWorkspaceEvent, show) }
  }, [])
  useEffect(() => { if (open) close.current?.focus() }, [open])
  if (!open) return null
  const task = tasks.find(item => item.id === selected) ?? tasks.findLast(item => !['completed', 'cancelled'].includes(item.status)) ?? tasks.at(-1)
  const store = useLibraryStore.getState()
  const step = task?.steps[task.currentStep]
  const review = task?.status === 'paused' && step?.action === 'result.deliver' && step.confirmationRequired && !step.blocked
  const transferring = task?.status === 'paused' && step?.action === 'result.deliver' && step.blocked === 'waiting'
  return <div className="confirm-dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setSelected(undefined) }}>
    <section className="confirm-dialog" style={{ maxHeight: '85vh', overflowY: 'auto' }} role="dialog" aria-modal="true" aria-labelledby="task-workspace-title" onKeyDown={event => { if (event.key === 'Escape') setSelected(undefined) }}>
      <div className="confirm-dialog-copy">
        <h2 id="task-workspace-title">任务工作区</h2>
        {tasks.length ? <label>查看任务<select value={task?.id ?? ''} onChange={event => setSelected(event.target.value)}>
          {[...tasks].reverse().map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select></label> : <p>暂无任务。</p>}
        {task && <AgentTaskCard task={task} expanded onPause={() => store.pauseAgentTask(task.id)} onResume={() => store.resumeAgentTask(task.id)}
          onConfirm={() => store.confirmAgentTaskStep(task.id)} onCancel={() => store.cancelAgentTask(task.id)} />}
        {review && <Suspense fallback={<p role="status">正在打开交接详情…</p>}><TaskDeliveryReview key={step.id} task={task!} /></Suspense>}
        {task?.status === 'paused' && step?.replanned && step.confirmationRequired && !step.blocked &&
          <Suspense fallback={<p role="status">正在核对写入参数…</p>}><TaskRevisionReview key={step.id} task={task} /></Suspense>}
        {transferring && <button onClick={() => { setSelected(undefined); openDeviceLinkDesk() }}>在设备联动查看传输</button>}
      </div>
      <footer><button ref={close} onClick={() => setSelected(undefined)}>关闭</button></footer>
    </section>
  </div>
}
