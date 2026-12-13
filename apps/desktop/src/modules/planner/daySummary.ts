import type { Assignment } from '../../domain/assignments/types'
import type { CalendarEvent, Course, PlannerData, TodoItem } from '../../domain/models'
import { formatLocalDate } from '../../domain/localDate'
import { assignmentOverview, assignmentPending } from './assignments/assignmentPresentation'
import { courseOccursOn, dayNumber, isTodoCompletedOn, recurringTodoOccursOn } from './plannerDates'

export function groupByDate<T extends { date: string }>(items: readonly T[]) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const group = groups.get(item.date)
    if (group) group.push(item)
    else groups.set(item.date, [item])
  }
  return groups
}

// Both screens truncate this list. Do not let earlier events hide an ongoing class.
export function orderArrangements<T extends { time: string; end?: string }>(items: T[], now: Date) {
  const clock = now.toTimeString().slice(0, 5)
  const time = (value: string) => value ? value.padStart(5, '0') : ''
  function rank(item: T) {
    if (!item.time) return 2
    if (time(item.time) >= clock) return 1
    return item.end && time(item.end) > clock ? 0 : 3
  }
  return [...items].sort((a, b) => rank(a) - rank(b) ||
    (rank(a) === 3 ? -1 : 1) * time(a.time).localeCompare(time(b.time)))
}

export function summarizeDay({ events, courses, todos, assignments, term, holidays, now }: {
  events: CalendarEvent[]; courses: Course[]; todos: TodoItem[]; assignments: Assignment[]
  term?: PlannerData['term']; holidays?: string[]; now: Date
}) {
  const date = formatLocalDate(now)
  const dueTodos = todos.filter(todo => recurringTodoOccursOn(todo, date, holidays))
  const pendingTodos = dueTodos.filter(todo => !isTodoCompletedOn(todo, date))
  const otherTodos = todos.filter(todo => (!todo.repeat || todo.repeat === 'none') && !todo.completed)
  const pendingAssignments = assignmentOverview(assignments, now).occurrences.filter(assignmentPending)
  return {
    date,
    events: events.filter(item => item.date === date).sort((a, b) => (a.time || '99').localeCompare(b.time || '99')),
    courses: courses.filter(course => term ? courseOccursOn(course, date, term) : course.day === dayNumber(date)).sort((a, b) => a.period - b.period),
    pendingTodos,
    completedTodoCount: dueTodos.length - pendingTodos.length,
    overdueTodos: otherTodos.filter(todo => todo.dueDate && todo.dueDate < date),
    unscheduledTodos: otherTodos.filter(todo => !todo.dueDate),
    assignments: pendingAssignments.filter(item => item.date === date),
    overdueAssignments: pendingAssignments.filter(item => item.date < date || (item.date === date && item.status === 'overdue')),
  }
}
