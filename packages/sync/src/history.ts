import type { Operation, SyncState } from './types'

interface History {
  operations: Operation[]
  byId: Map<string, Operation>
  headsByKey: Map<string, Map<string, Operation>>
}

const cache = new WeakMap<SyncState, History>()

function addHead(history: History, operation: Operation) {
  let heads = history.headsByKey.get(operation.key)
  if (!heads) { heads = new Map(); history.headsByKey.set(operation.key, heads) }
  heads.set(operation.id, operation)
  return heads
}

export function historyOf(state: SyncState): History {
  const existing = cache.get(state)
  if (existing?.operations === state.operations && existing.byId.size === state.operations.length) return existing
  const history: History = { operations: state.operations, byId: new Map(), headsByKey: new Map() }
  for (const operation of state.operations) {
    history.byId.set(operation.id, operation)
    addHead(history, operation)
  }
  for (const operation of state.operations) {
    const heads = history.headsByKey.get(operation.key)!
    for (const parent of operation.parents) heads.delete(parent)
  }
  cache.set(state, history)
  return history
}

export function addToHistory(history: History, operation: Operation) {
  history.operations.push(operation)
  history.byId.set(operation.id, operation)
  const heads = addHead(history, operation)
  for (const parent of operation.parents) heads.delete(parent)
}

export function sortedHeads(heads: Map<string, Operation> | undefined) {
  return [...(heads?.values() ?? [])].sort((left, right) => left.id.localeCompare(right.id))
}
