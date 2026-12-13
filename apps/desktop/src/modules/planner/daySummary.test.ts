import { expect, it } from 'vitest'
import type { Course, TodoItem } from '../../domain/models'
import { orderArrangements, summarizeDay } from './daySummary'

it('uses the local date, separates overdue and unscheduled items and applies recurrence rules', () => {
  const createdAt = '2026-11-20T12:00:00'
  const base: TodoItem = { id: 'todo', title: '', note: '', completed: false, priority: 'low', createdAt }
  const course: Course = { id: 'course', title: '', day: 1, period: 1, teacher: '', location: '', weeks: '双周', note: '' }
  const date = '2026-12-07'
  const data = {
    events: [], assignments: [], courses: [course], term: { startDate: '2026-11-30', totalWeeks: 16 },
    todos: [
      ...Array.from({ length: 4 }, (_, index) => ({ ...base, id: String(index), dueDate: date, completed: true })),
      { ...base, id: 'due', dueDate: date },
      { ...base, id: 'past', dueDate: '2026-12-06' },
      { ...base, id: 'daily', repeat: 'daily' as const },
      { ...base, id: 'quota', repeat: 'quota' as const, quotaPeriod: 'week' as const, quotaTarget: 1, quotaCompletions: [{ id: 'done', completedAt: date + 'T10:00:00' }] },
      { ...base, id: 'undated' },
    ],
  }
  const day = summarizeDay({ ...data, holidays: [date], now: new Date(date + 'T23:59:59') })
  expect(day.date).toBe(date)
  expect(day.courses.map(item => item.id)).toEqual(['course'])
  expect(day.pendingTodos.map(item => item.id)).toEqual(['due'])
  expect(day.completedTodoCount).toBe(4)
  expect(day.overdueTodos.map(item => item.id)).toEqual(['past'])
  expect(day.unscheduledTodos.map(item => item.id)).toEqual(['undated'])
  const tomorrow = summarizeDay({ ...data, now: new Date('2026-12-08T00:00:01') })
  expect(tomorrow.overdueTodos.map(item => item.id)).toEqual(['due', 'past'])
  expect(tomorrow.pendingTodos.map(item => item.id)).toEqual(['daily'])
  expect(tomorrow.completedTodoCount).toBe(1)
})

it('shows active lessons, upcoming events and all-day items before elapsed appointments', () => {
  const items = [{ time: '08:00' }, { time: '17:00' }, { time: '' }, { time: '9:50', end: '12:15' }, { time: '09:00' }]
  expect(orderArrangements(items, new Date(2026, 11, 7, 10)).map(item => item.time))
    .toEqual(['9:50', '17:00', '', '09:00', '08:00'])
})
