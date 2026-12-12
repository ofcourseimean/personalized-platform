import type { AgentJsonSchemaProperty, AgentToolDefinition } from './types'
import { validateArguments } from './toolRegistry'

const reference = /\{\{[^{}]+\}\}/u
const entireReference = /^\{\{[^{}]+\}\}$/u

function exampleValue(schema: AgentJsonSchemaProperty): unknown {
  if (schema.enum?.length) return schema.enum[0]
  switch (schema.type) {
    case 'string': return 'x'.repeat(Math.max(1, schema.minLength ?? 0))
    case 'number': return schema.minimum ?? Math.min(0, schema.maximum ?? 0)
    case 'boolean': return true
    case 'array': return []
    case 'object': return Object.fromEntries((schema.required ?? []).map(key => [key, exampleValue(schema.properties![key])]))
  }
}

function instantiateTemplate(value: unknown, schema: AgentJsonSchemaProperty): unknown {
  if (typeof value === 'string' && (entireReference.test(value.trim()) || schema.type === 'string' && reference.test(value))) return exampleValue(schema)
  if (Array.isArray(value) && schema.items) return value.map(item => instantiateTemplate(item, schema.items!))
  if (value && typeof value === 'object' && !Array.isArray(value) && schema.properties) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, schema.properties![key] ? instantiateTemplate(item, schema.properties![key]) : item]))
  }
  return value
}

/** Validate literal parts of a plan. Resolved values are validated again before dispatch. */
export function validateTaskArgumentTemplate(definition: AgentToolDefinition, value: unknown) {
  return Boolean(validateArguments(definition, instantiateTemplate(value, definition.inputSchema)))
}

function sortedArguments(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedArguments)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, sortedArguments(item)]))
}

// Persist only a compact equality key. Arguments and returned data stay in the task.
export function taskReadFingerprint(name: string, args: unknown) {
  const source = JSON.stringify([name, sortedArguments(args)])
  let hash = 0x811c9dc5
  for (let index = 0; index < source.length; index++) hash = Math.imul(hash ^ source.charCodeAt(index), 0x01000193)
  return (hash >>> 0).toString(16)
}
