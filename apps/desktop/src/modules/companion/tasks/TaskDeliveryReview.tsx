import { useEffect, useRef, useState } from 'react'
import type { AgentTask } from '../../../domain/models'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { getActiveDeviceLink, useLinkView } from '../../device-link/runtime'
import { approveDelivery, refreshDeliveryResult } from './resultDelivery'
import { localTaskResult } from './taskResultMemory'

export function TaskDeliveryReview({ task }: { task: AgentTask }) {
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
