import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { put, validateRecords, type Records } from '@yiyu/sync'
import { assignmentOccurrences } from '../domain/assignments/dates'
import { normalizeAssignments } from '../domain/assignments/normalization'
import type { AssignmentObservation } from '../domain/assignments/reconcile'
import { createSeedLibrary, normalizeLibrary } from '../domain/seed'
import { libraryRepository } from '../infrastructure/libraryRepository'
import { assignmentOverview } from '../modules/planner/assignments/assignmentPresentation'
import { useLibraryStore } from './useLibraryStore'

vi.mock('../infrastructure/libraryRepository', () => ({
  libraryRepository: { save: vi.fn().mockResolvedValue(undefined) },
}))
const pending: AssignmentObservation = {
  termId: 'fall-2026', courseId: 'physics-3', assignmentId: 'lab-7', subject: '物理',
  title: '实验报告', date: '2026-12-16', time: '12:00', status: 'pending',
}
const submitted: AssignmentObservation = { ...pending, status: 'submitted', date: '' }
const scope = 'example.edu/account-1'
const store = useLibraryStore.getState
const read = () => store().data.planner.assignments!
const sync = (...rows: AssignmentObservation[]) => store().reconcileAssignments(scope, rows, () => {})

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.clearAllMocks()
  useLibraryStore.setState({ data: createSeedLibrary() })
})
afterEach(() => { vi.unstubAllGlobals() })

it('persists one assignment per site account, term, course and assignment id, even with identical titles', async () => {
  expect(await sync(pending, pending, { ...pending, courseId: 'other' }, { ...pending, termId: 'spring-2027' },
    { ...pending, assignmentId: 'lab-8' })).toMatchObject({ created: 4 })
  expect(libraryRepository.save).toHaveBeenCalledOnce()
  expect(JSON.stringify(read())).not.toMatch(/example.edu|account-1|lab-7|physics-3|fall-2026/)
  useLibraryStore.setState({ data: normalizeLibrary(JSON.parse(JSON.stringify(store().data))) })
  const previous = read()
  expect(await sync(pending)).toMatchObject({ unchanged: 1 })
  expect(read()).toBe(previous)
  expect(libraryRepository.save).toHaveBeenCalledOnce()
  await store().reconcileAssignments('example.edu/account-2', [pending], () => {})
  expect(read()).toHaveLength(5)
  await sync(submitted)
  expect(assignmentOverview(read()).once).toHaveLength(4)
  expect(assignmentOverview(read()).history).toHaveLength(1)
})

it('rejects partial identifiers, invalid dates, ambiguous evidence and makeup work', async () => {
  const variants: Partial<AssignmentObservation>[] = [
    { status: 'ignored' }, { status: 'unknown' }, { title: '实验报告（补交）' }, { title: '补做练习' },
    { title: '补提交' }, { title: 'Late submission' }, { date: '2026-02-29' }, { time: '25:00' },
    { courseId: '' }, { termId: ' ' }, { status: 'submitted' },
  ]
  const result = await sync(...variants.map((change, i) => ({ ...pending, assignmentId: String(i), ...change })),
    pending, submitted)
  expect(result).toMatchObject({ created: 0, ignored: variants.length + 1 })
  expect(libraryRepository.save).not.toHaveBeenCalled()
})

it('updates a due date under the original key and closes only explicitly submitted imported records', async () => {
  const localId = store().saveAssignment({ title: pending.title, subject: pending.subject, note: '',
    rule: { repeat: 'once', weekdays: [], startDate: pending.date } })
  await sync(pending)
  const imported = read()[0]
  const first = assignmentOccurrences([imported])[0]
  store().saveAssignment({ title: '自定名称', subject: '物理', note: '带草稿', rule: imported.rules[0] }, imported.id)
  expect(await sync({ ...pending, date: '2026-12-20', time: undefined })).toMatchObject({ updated: 1 })
  expect(assignmentOccurrences([read()[0]])[0]).toMatchObject({
    key: first.key, date: '2026-12-20', time: undefined, assignment: { title: '自定名称', note: '带草稿' },
  })
  await sync()
  await sync({ ...pending, status: 'unknown' })
  await sync(submitted, pending)
  expect(assignmentOverview(read()).once).toHaveLength(2)
  expect(await sync(submitted)).toMatchObject({ submitted: 1 })
  expect(await sync(pending)).toMatchObject({ unchanged: 1 })
  expect(assignmentOverview(read()).once.map(item => item.assignment.id)).toEqual([localId])
  expect(assignmentOverview(read()).history[0].key).toBe(first.key)
})

it('preserves mobile submissions through sync, undo, and archived assignments', async () => {
  await sync(pending)
  const item = read()[0]
  const { key } = assignmentOccurrences([item])[0]
  const records: Records = {}
  put(records, 'assignments', { ...item })
  const received = records['assignments/' + item.id]
  const stamp = '2026-12-15T11:00:00Z'
  received.periods = { [key]: { submittedAt: stamp } }
  validateRecords(records)
  const data = store().data
  useLibraryStore.setState({ data: { ...data, planner: { ...data.planner, assignments: normalizeAssignments([received]) } } })
  await sync({ ...pending, date: '2026-12-22' })
  await sync(submitted)
  expect(assignmentOverview(read()).once).toHaveLength(0)
  expect(read()[0].periods[key].submittedAt).toBe(stamp)
  store().setAssignmentPeriod(item.id, key, { submittedAt: undefined })
  await sync(pending)
  expect(assignmentOverview(read()).once).toHaveLength(1)
  store().trashAssignment(item.id, true)
  await sync(pending)
  expect(assignmentOverview(read()).once).toHaveLength(0)
  expect(read()).toHaveLength(1)
})

it('reads current status after async key generation and stops if permission changed', async () => {
  await sync(pending)
  const item = read()[0]
  const { key } = assignmentOccurrences([item])[0]
  const inFlight = sync({ ...pending, date: '2026-12-22' })
  store().setAssignmentPeriod(item.id, key, { submittedAt: '2026-12-15T11:00:00Z' })
  expect(await inFlight).toMatchObject({ unchanged: 1 })
  const allowed = vi.fn().mockImplementationOnce(() => {}).mockImplementation(() => { throw new Error('已撤权') })
  await expect(store().reconcileAssignments(scope, [{ ...pending, assignmentId: 'new' }], allowed)).rejects.toThrow('已撤权')
  expect(read()).toHaveLength(1)
})

it('never acknowledges an unconfirmed save', async () => {
  vi.mocked(libraryRepository.save).mockRejectedValueOnce(new Error('disk full'))
  await expect(sync(pending)).rejects.toThrow('未确认保存')
  expect(await sync(pending)).toMatchObject({ unchanged: 1, created: 0 })
  expect(libraryRepository.save).toHaveBeenCalledTimes(2)
  expect(read()).toHaveLength(1)
})
