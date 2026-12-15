import { assignmentOccurrence, validAssignmentDate, validAssignmentTime } from './dates'
import type { Assignment } from './types'

export interface AssignmentObservation {
  termId: string
  courseId: string
  assignmentId: string
  subject: string
  title: string
  date: string
  time?: string
  status: 'pending' | 'submitted' | 'ignored' | 'unknown'
}

export interface AssignmentChanges {
  created: number
  updated: number
  submitted: number
  unchanged: number
  ignored: number
}

type Observation = Pick<AssignmentObservation, 'title' | 'subject' | 'date' | 'time' | 'status'>
function text(value: unknown, limit: number) {
  return typeof value === 'string' && value.length <= limit && !/\p{Cc}/u.test(value) ? value.trim() : ''
}

// Only the caller supplies the bound source. A page cannot choose a local id.
// The digest survives sync and backups without carrying website identifiers.
async function identity(key: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return 'assignment-import-' + Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

function observation(row: AssignmentObservation): Observation | undefined {
  const subject = text(row.subject, 100)
  const title = text(row.title, 200)
  if (!title || !subject) return
  if (/补(?:交|提交|做|缴)|迟交|逾期提交|make[ -]?up\b|late submission/i.test(title.normalize('NFKC'))) return
  if (row.status === 'submitted') return { subject, title, status: row.status, date: '' }
  if (row.status !== 'pending' || !validAssignmentDate(row.date)) return
  if (row.time !== undefined && row.time !== '' && !validAssignmentTime(row.time)) return
  return { subject, title, status: row.status, date: row.date, time: row.time || undefined }
}

// Duplicate pages can overlap. Conflicting evidence for one key never wins
// by page order, and a missing item is never interpreted as a submission.
export async function prepareAssignmentObservations(source: string, rows: readonly AssignmentObservation[]) {
  const scope = text(source, 512)
  if (!scope || !Array.isArray(rows)) throw new Error('缺少有效的作业同步来源或检查结果。')
  const unique = new Map<string, Observation | undefined>()
  let ignored = 0
  for (const row of rows) {
    const keys = [row?.termId, row?.courseId, row?.assignmentId].map(id => text(id, 256))
    if (keys.some(key => !key)) { ignored++; continue }
    const key = JSON.stringify([scope, ...keys])
    const next = observation(row)
    if (unique.has(key)) {
      if (JSON.stringify(next) !== JSON.stringify(unique.get(key))) unique.set(key, undefined)
    } else unique.set(key, next)
  }
  const accepted: Array<[string, Observation]> = []
  for (const [key, row] of unique) {
    if (row) accepted.push([key, row])
    else ignored++
  }
  const entries = await Promise.all(accepted.map(async ([key, row]) => [await identity(key), row] as const))
  return { entries, ignored }
}

export function reconcileAssignments(
  assignments: Assignment[],
  batch: Awaited<ReturnType<typeof prepareAssignmentObservations>>,
  now = new Date().toISOString(),
) {
  const changes: AssignmentChanges = { created: 0, updated: 0, submitted: 0, unchanged: 0, ignored: batch.ignored }
  const existing = new Map(assignments.map(item => [item.id, item]))
  const created: Assignment[] = []
  for (const [id, row] of batch.entries) {
    const item = existing.get(id)
    if (!item) {
      if (row.status !== 'pending') { changes.ignored++; continue }
      created.push({
        id, subject: row.subject, title: row.title, note: '', createdAt: now, periods: {},
        rules: [{ id, repeat: 'once', weekdays: [], startDate: row.date, time: row.time }],
      })
      changes.created++
      continue
    }
    const [rule] = item.rules
    if (item.deletedAt || item.rules.length !== 1 || rule.id !== id || rule.repeat !== 'once') {
      changes.ignored++
      continue
    }
    const key = rule.id + '@' + rule.startDate
    const period = assignmentOccurrence(item, key)
    if (!period || period.skipped || period.submittedAt ||
        row.status === 'pending' && row.date === period.date && row.time === period.time) {
      changes.unchanged++
      continue
    }
    // Keep the original period key and user-edited metadata across due date changes.
    const edit = row.status === 'submitted' ? { submittedAt: now } : { date: row.date, time: row.time ?? null }
    existing.set(id, { ...item, periods: { ...item.periods, [key]: { ...item.periods[key], ...edit } } })
    if (row.status === 'submitted') changes.submitted++
    else changes.updated++
  }
  const changed = changes.created + changes.updated + changes.submitted > 0
  return { changes, assignments: changed ? [...created, ...existing.values()] : assignments }
}
