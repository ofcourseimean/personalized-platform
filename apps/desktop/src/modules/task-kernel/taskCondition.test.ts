import { expect, it } from 'vitest'
import { normalizeTaskCondition, taskConditionMet } from './taskCondition'

it('distinguishes a confirmed empty collection from an absent result and compares scalars by type', () => {
  const condition = normalizeTaskCondition({ toolName: 'todo.list', arguments: {}, path: 'items', operator: 'empty' })
  expect(taskConditionMet(condition, { items: [] })).toBe(true)
  expect(taskConditionMet(condition, {})).toBe(false)
  expect(taskConditionMet(condition, { items: '[truncated]' })).toBe(false)
  const equality = { ...condition, operator: 'equals' as const, equals: 'true' }
  expect(taskConditionMet(equality, { items: true })).toBe(true)
  expect(taskConditionMet(equality, { items: 'true' })).toBe(false)
})
