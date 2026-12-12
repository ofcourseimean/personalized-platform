import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useEffect, useRef, useState } from 'react'
import type { AgentTask } from '../../../domain/models'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { getActiveDeviceLink, openDeviceLinkDesk, useLinkView } from '../../device-link/runtime'
import { AgentTaskCard } from './AgentTaskCard'
import { approveDelivery, refreshDeliveryResult } from './resultDelivery'
import { localTaskResult } from './taskResultMemory'
import { taskWorkspaceEvent } from './taskWorkspaceEvent'

function TaskDeliveryReview({ task }: { task: AgentTask }) {
  const step = task.steps[task.currentStep]
  const [title, setTitle] = useState(step.destination || '网页核验结果')
  const [peer, setPeer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [, refresh] = useState(0)
  const controller = useRef<AbortController | undefined>(undefined)
  // The result guard also depends on settings outside the task slice.
  useLibraryStore(state => state.data)
  useEffect(() => () => controller.current?.abort(), [])
  const result = localTaskResult(task)
  const expires = result?.expires
  useEffect(() => {
    if (!expires) return
    const timer = setTimeout(() => refresh(value => value + 1), Math.max(0, expires - Date.now()))
    return () => clearTimeout(timer)
  }, [expires])
  const view = useLinkView(getActiveDeviceLink())
  const peers = view.peers.filter(item => item.id !== view.me && item.identity)
  const target = peers.find(item => item.id === peer)
  const todo = step.deliveryKind === 'todo'
  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    if (controller.current) return
    const request = new AbortController()
    controller.current = request
    setBusy(true)
    setError('')
    try { await operation(request.signal) }
    catch (reason) { if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : '未能处理交接。') }
    finally {
      if (!request.signal.aborted) setBusy(false)
      controller.current = undefined
    }
  }
  if (!result) return <section aria-label="交接准备">
    <p>本机可核验的结果已过期或授权已变更。可以重新查询原网页。</p>
    {error && <p role="alert">{error}</p>}
    <button disabled={busy} onClick={() => void run(signal => refreshDeliveryResult(task.id, signal))}>重新查询</button>
  </section>
  return <section aria-label="核对网页结果和交接目标">
    <h3>核对网页结果</h3>
    <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '12rem', overflowY: 'auto' }}>{result.text}</pre>
    {todo ? <label>本机待办标题<input maxLength={100} value={title} onChange={event => setTitle(event.target.value)} /></label>
      : <label>接收设备<select value={peer} onChange={event => setPeer(event.target.value)}>
        <option value="">选择已配对设备</option>
        {peers.map(item => <option value={item.id} key={item.id}>{item.name} · {item.id.slice(-6)}</option>)}
      </select></label>}
    {!todo && step.destination && <p>任务指定设备名称 {step.destination}</p>}
    {!todo && !peers.length && <p>请先在设备联动中连接已配对的接收设备。</p>}
    {error && <p role="alert">{error}</p>}
    <button className="primary-button" disabled={busy || (todo ? !title.trim() : !target?.identity)} onClick={() => void run(async () => {
      if (todo) await approveDelivery(task.id, result.id, { kind: 'todo', title })
      else if (target?.identity) await approveDelivery(task.id, result.id, { kind: 'device', recipient: target.id, publicKey: target.identity.publicKey, name: target.name })
    })}>{todo ? '保存到本机待办' : '加密发送给此设备'}</button>
  </section>
}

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
        {review && <TaskDeliveryReview key={step.id} task={task!} />}
        {transferring && <button onClick={() => { setSelected(undefined); openDeviceLinkDesk() }}>在设备联动查看传输</button>}
      </div>
      <footer><button ref={close} onClick={() => setSelected(undefined)}>关闭</button></footer>
    </section>
  </div>
}
