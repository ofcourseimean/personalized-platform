import { useEffect, useState } from 'react'
import { Smartphone } from 'lucide-react'

type PhoneTaskStatus = { phase: 'working' | 'waiting' | 'ended'; text: string }

function status(value: unknown): PhoneTaskStatus | undefined {
  if (!value || typeof value !== 'object') return
  const status = value as Record<string, unknown>
  if (typeof status.text === 'string' && status.text.length <= 420 && (status.phase === 'working' || status.phase === 'waiting' || status.phase === 'ended')) {
    return { phase: status.phase, text: status.text }
  }
}

export function PhoneTaskControl({ draft = '' }: { draft?: string }) {
  const native = window.YiyuMobile
  const [current, setCurrent] = useState<PhoneTaskStatus>()
  useEffect(() => {
    const receive = (event: Event) => setCurrent(status((event as CustomEvent<unknown>).detail))
    window.addEventListener('yiyu-phone-task', receive)
    try { setCurrent(status(JSON.parse(native?.phoneTaskStatus?.() ?? 'null'))) } catch { /* Ignore unavailable local state. */ }
    return () => window.removeEventListener('yiyu-phone-task', receive)
  }, [native])
  if (!native?.openPhoneTask) return null
  const active = current?.phase === 'working' || current?.phase === 'waiting'
  return <div className="phone-task-control">
    <button type="button" className="text-button" onClick={() => native.openPhoneTask?.(draft.trim())}><Smartphone size={15} aria-hidden="true" />手机代办</button>
    {current && <p className="footnote" role="status">{current.text}</p>}
    {active && <button type="button" className="text-button" onClick={() => native.stopPhoneTask?.()}>停止代办</button>}
  </div>
}
