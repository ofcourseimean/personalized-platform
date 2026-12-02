export const LINK_PATH = '/v1/link'
export const FILE_CHUNK = 256 * 1024
export const FILE_LIMIT = 64 * 1024 * 1024
export const TASK_TTL = 86_400_000
export const FILE_TTL = 3 * TASK_TTL
export const MESSAGE_TTL = 7 * TASK_TTL
export const deviceId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value)
export const linkActions = ['open_app', 'open_url', 'assist', 'request_file', 'open_file'] as const
export type LinkAction = (typeof linkActions)[number]
export const taskPhases = ['queued', 'received', 'waiting', 'running', 'submitted', 'completed', 'failed', 'cancelled', 'uncertain', 'expired'] as const
export type TaskPhase = (typeof taskPhases)[number]
export const finalTaskPhase = (phase: TaskPhase) => ['submitted', 'completed', 'failed', 'cancelled', 'uncertain', 'expired'].includes(phase)
export type LinkPlatform = 'windows' | 'android' | 'preview'
export type LinkIdentity = { v: 1; space: string; device: string; publicKey: string; name: string; platform: LinkPlatform; actions: LinkAction[] }
export type LinkPeer = { id: string; name: string; signed: { value: LinkIdentity; mac: string } | null; seen: number }
export type LinkRoute = { v: 1; id: string; from: string; to: string; expires: number }
export type LinkEnvelope = LinkRoute & { iv: string; body: string }
export type LinkChunk = { iv: string; body: string }
export type LinkPayload =
  | { type: 'message'; text: string; replyTo?: string }
  | { type: 'read'; text: ''; replyTo: string }
  | { type: 'task'; action: LinkAction; goal: string }
  | { type: 'cancel'; task: string }
  | { type: 'result'; task: string; phase: TaskPhase; answer: string; attachment?: string }
  | { type: 'file'; name: string; mime: string; size: number; digest: string; task?: string }
  | { type: 'file_status'; file: string; state: 'verified' | 'cancelled' | 'rejected'; text: string }

export const chunkCount = (size: number) => Math.ceil(size / FILE_CHUNK)
export function validFileName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 160 && value === value.trim()
    && !/[\\/:*?"<>|\x00-\x1f]/.test(value) && !/^(?:\.|\.\.|(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$))/i.test(value) && !value.endsWith('.')
}
export function linkText(value: unknown, max: number, empty = false): value is string {
  return typeof value === 'string' && value.length <= max && (empty || !!value.trim()) && !/\x00/.test(value)
}
export function linkUrl(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !value.includes('\\') && value.length <= 1600 ? url.href : undefined
  } catch { return undefined }
}
export function validRoute(value: LinkRoute) {
  return value?.v === 1 && deviceId(value.id) && deviceId(value.from) && deviceId(value.to) && value.from !== value.to && Number.isSafeInteger(value.expires)
}
export function validIdentity(value: LinkIdentity) {
  return value?.v === 1 && deviceId(value.space) && deviceId(value.device) && /^[A-Za-z0-9+/]{87}=$/.test(value.publicKey)
    && linkText(value.name, 60) && ['windows', 'android', 'preview'].includes(value.platform) && Array.isArray(value.actions) && value.actions.length <= linkActions.length
    && new Set(value.actions).size === value.actions.length && value.actions.every(item => linkActions.includes(item))
}
export function validPayload(p: LinkPayload) {
  if (!p || typeof p !== 'object') return false
  switch (p.type) {
    case 'message': return linkText(p.text, 4000) && (p.replyTo === undefined || deviceId(p.replyTo))
    case 'read': return p.text === '' && deviceId(p.replyTo)
    case 'task': return linkActions.includes(p.action) && linkText(p.goal, 2000) && (p.action !== 'open_url' || !!linkUrl(p.goal)) && (p.action !== 'open_file' || deviceId(p.goal))
    case 'cancel': return deviceId(p.task)
    case 'result': return deviceId(p.task) && taskPhases.includes(p.phase) && p.phase !== 'queued' && linkText(p.answer, 4000, true) && (p.attachment === undefined || deviceId(p.attachment))
    case 'file': return validFileName(p.name) && linkText(p.mime, 120, true) && Number.isSafeInteger(p.size) && p.size >= 0 && p.size <= FILE_LIMIT && /^[a-f0-9]{64}$/.test(p.digest) && (p.task === undefined || deviceId(p.task))
    case 'file_status': return deviceId(p.file) && ['verified', 'cancelled', 'rejected'].includes(p.state) && linkText(p.text, 300, true)
    default: return false
  }
}
