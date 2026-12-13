import type { Records } from '@yiyu/sync'
import { searchMatcher } from '../../desktop/src/modules/search/searchMatch'
import type { TodoItem } from '../../desktop/src/domain/models'
import {
  isTodoCompletedOn,
  quotaTodoProgress,
  recurringTodoOccursOn,
} from '../../desktop/src/modules/planner/plannerDates'
export { formatLocalDate as today } from '../../desktop/src/domain/localDate'
export const text = (value: unknown) => (typeof value === 'string' ? value : '')
export function rows<T>(records: Records, collection: string): T[] {
  return Object.entries(records)
    .filter(([key, item]) => key.startsWith(`${collection}/`) && !item.deletedAt)
    .map(([, item]) => item as T)
}
export function toggleTodo(todo: TodoItem, date: string, now = new Date()): TodoItem {
  if (todo.repeat === 'quota') {
    const progress = quotaTodoProgress(todo, date)
    return {
      ...todo,
      quotaCompletions: progress.reached
        ? (todo.quotaCompletions ?? []).filter(
            (item) => item.id !== progress.completions.at(-1)?.id,
          )
        : [
            ...(todo.quotaCompletions ?? []),
            { id: crypto.randomUUID(), completedAt: now.toISOString() },
          ],
    }
  }
  if (todo.repeat && todo.repeat !== 'none') {
    const done = isTodoCompletedOn(todo, date)
    return {
      ...todo,
      completedDates: done
        ? (todo.completedDates ?? []).filter((day) => day !== date)
        : [...new Set([...(todo.completedDates ?? []), date])],
    }
  }
  return { ...todo, completed: !todo.completed }
}
export function todoVisible(todo: TodoItem, date: string) {
  return !todo.repeat || todo.repeat === 'none' || recurringTodoOccursOn(todo, date)
}
const searchFields: Record<string, string[]> = {
  todos: ['dueDate', 'note'],
  assignments: ['subject', 'note'],
  courses: ['teacher', 'location', 'note'],
  calendar: ['date', 'time', 'note'],
  diary: ['date', 'content'],
  moods: ['date', 'note'],
  ideas: ['name', 'summary', 'draft', 'description', 'seed'],
}
const searchLimit = 80

export function searchMobileRecords(records: Records, query: string) {
  const match = searchMatcher(query)
  if (!match) return { matches: [], hasMore: false }
  const results = Object.entries(records).flatMap(([key, value]) => {
    const collection = key.split('/')[0]
    if (!Object.hasOwn(searchFields, collection) || value.deletedAt || value.locked) return []
    const title = text(value.title) || text(value.name) || text(value.date) || '心情记录'
    const fieldNames = searchFields[collection]
    const fields = fieldNames.filter(field => ['teacher', 'location', 'subject', 'date', 'time', 'dueDate'].includes(field)).map(field => text(value[field]))
    const body = fieldNames.map(field => text(value[field])).filter(Boolean).join(' · ')
    const result = match(title, fields, body)
    return result ? [{ key, title, ...result }] : []
  }).sort((a, b) => b.score - a.score)
  return { matches: results.slice(0, searchLimit), hasMore: results.length > searchLimit }
}

export function searchable(records: Records, query: string) {
  return searchMobileRecords(records, query).matches.map(({ key }) => [key, records[key]] as const)
}
