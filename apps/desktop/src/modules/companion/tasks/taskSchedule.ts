import { useEffect, useState } from 'react'
import type { AgentTask } from '../../../domain/models'
import { dueTime } from '../../../domain/taskSchedule'
export { nextOccurrence } from '../../../domain/taskSchedule'

export function useScheduledTask(tasks: AgentTask[], completedRuns: number) {
  const [tick, setTick] = useState(0)
  const now = Date.now()
  const queue = tasks.filter(task => task.status === 'queued')
  const due = queue.find(task => dueTime(task) <= now)
  const next = queue.reduce((min, task) => Math.min(min, dueTime(task)), Infinity)
  useEffect(() => {
    if (due || !Number.isFinite(next)) return
    const wake = () => setTick(value => value + 1)
    const timer = window.setTimeout(wake, Math.min(60_000, Math.max(0, next - Date.now())))
    window.addEventListener('focus', wake)
    return () => { window.clearTimeout(timer); window.removeEventListener('focus', wake) }
  }, [tick, next, due, completedRuns])
  return due
}
