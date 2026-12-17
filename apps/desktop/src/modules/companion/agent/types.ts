import type { ComputerCapability } from '../../../domain/models'

export type AgentCapability = 'read' | 'presentation' | 'create' | 'modify' | 'delete' | 'external' | 'system'
export type AgentRiskLevel = 'read_only' | 'low' | 'medium' | 'high' | 'critical'
export type AgentToolScope = 'none' | 'active_work' | 'chapters' | 'records' | 'todos' | 'calendar' | 'courses' | 'daily_question' | 'diary' | 'mood' | 'memory' | 'answer_book' | 'fortune' | 'truth' | 'experiences' | 'assets' | 'music' | 'web'

export interface AgentContextSnapshot {
  page: string
  companion: { name: string }
  localTime: {
    timeZone: 'Asia/Shanghai'
    date: string
    time: string
    weekday: string
    period: string
  }
  activeWork?: { id: string; title: string }
  runtimeCapabilities?: { ttsConfigured: boolean }
  activeChapter?: { id: string; title: string }
  selection?: string
  availableFeatures?: string[]
  navigation?: { destination: string; date?: string; range?: string; targetId?: string }
}

export interface AgentJsonSchemaProperty {
  type: 'string' | 'number' | 'boolean' | 'array' | 'object'
  description?: string
  minLength?: number
  minimum?: number
  maximum?: number
  enum?: Array<string | number | boolean>
  items?: AgentJsonSchemaProperty
  properties?: Record<string, AgentJsonSchemaProperty>
  required?: string[]
  additionalProperties?: boolean
}

export interface AgentJsonSchema {
  type: 'object'
  properties: Record<string, AgentJsonSchemaProperty>
  required?: string[]
  additionalProperties?: boolean
}

export interface AgentComputerRequirement {
  capability: ComputerCapability
  targetArgument?: string
  destructive?: boolean
  visibleIndicator?: boolean
}

export interface AgentToolDefinition {
  name: string
  description: string
  inputSchema: AgentJsonSchema
  capability: AgentCapability
  risk: AgentRiskLevel
  scope: AgentToolScope
  computer?: AgentComputerRequirement
}

export interface AgentToolExecutionContext {
  confirmed: boolean
  signal?: AbortSignal
  /** One-turn local check, never supplied by the model or serialized. */
  matchesApprovedPeer?: (id:string, publicKey:string, goal:string)=>boolean
  /** Current permission-engine grant, not a fabricated user confirmation. */
  automaticPermission?: boolean
}

export interface AgentToolCall {
  id: string
  name: string
  arguments: unknown
}

export interface AgentPermissionRequest {
  visualPreview?: import('../../browser-connection/vision/types').Preview
  call: AgentToolCall
  tool: AgentToolDefinition
}

export interface AgentMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCallId?: string
  toolName?: string
  toolCall?: AgentToolCall
}

export interface AgentModelRequest {
  messages: AgentMessage[]
  context: AgentContextSnapshot
  tools: AgentToolDefinition[]
}

export type AgentModelResponse =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; call: AgentToolCall }

export interface AgentModelProvider {
  readonly id: string
  generate(request: AgentModelRequest, options?: { onTextDelta?: (delta: string) => void; signal?: AbortSignal }): Promise<AgentModelResponse>
  testConnection(): Promise<string>
}

export type AgentErrorCode =
  | 'ToolNotFound'
  | 'InvalidArguments'
  | 'PermissionDenied'
  | 'ExecutionFailed'
  | 'Timeout'
  | 'AgentStepLimit'
  | 'AgentCancelled'
  | 'ModelError'

export interface AgentToolResult {
  success: boolean
  data?: unknown
  error?: { code: AgentErrorCode; message: string; browserCode?:string }
}

export type AgentSessionEvent =
  | { type: 'context'; context: AgentContextSnapshot; timestamp: string }
  | { type: 'user'; content: string; timestamp: string }
  | { type: 'assistant'; content: string; timestamp: string }
  | { type: 'tool_call'; call: AgentToolCall; timestamp: string }
  | { type: 'tool_result'; callId: string; name: string; result: AgentToolResult; timestamp: string }

export interface AgentSession {
  id: string
  createdAt: string
  events: AgentSessionEvent[]
}

export type AgentAuditRecord = CompanionAgentAuditEntry

export type AgentRuntimeStatus =
  | { phase: 'thinking' }
  | { phase: 'using_tool'; toolName: string }
  | { phase: 'waiting_permission'; toolName: string }
  | { phase: 'responding' }
  | { phase: 'error'; message: string }
import type { CompanionAgentAuditEntry } from '../../../domain/models'
