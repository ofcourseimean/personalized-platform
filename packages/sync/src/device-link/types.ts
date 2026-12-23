import type { SyncConfig, Transport } from '../types'
import type { LinkAction, LinkChunk, LinkEnvelope, LinkIdentity, LinkPayload, LinkPlatform, LinkRoute, TaskChoice, TaskPhase } from './protocol'

export type LinkCryptoProvider = {
  getPublicKey(): Promise<string> | string
  seal(peerId: string, peerPublicKey: string, aad: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<LinkChunk> | LinkChunk
  open(peerId: string, peerPublicKey: string, aad: Uint8Array<ArrayBuffer>, packet: LinkChunk, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> | Uint8Array<ArrayBuffer>
}

export type DeviceTaskOutcome = {
  phase: 'completed' | 'submitted' | 'failed' | 'waiting' | 'uncertain' | 'cancelled' | 'expired'
  answer: string
  attachment?: string
  choices?: TaskChoice[]
  localChoicePaths?: Readonly<Record<string, string>>
  /** A native executor already owns delivery of these receipts. */
  nativeReported?: boolean
}

export type AutoExecuteTask = (
  task: Extract<LinkPayload, { type: 'task' }>,
  from: string,
  taskId: string,
  signal: AbortSignal,
  reportProgress: (outcome: DeviceTaskOutcome) => Promise<void>,
  expires: number,
  selectedFilePath?: string,
) => Promise<DeviceTaskOutcome | undefined>

export type DeviceLinkReplyStatus = {
  ok: boolean
  note: string
  at: number
  pending?: boolean
}

export type DeviceLinkRowPayload = Extract<LinkPayload, { type: 'snippet' | 'notification' | 'task' | 'file' | 'message' }>

export type NativeFileReceipt = {
  route: LinkRoute
  payload: Extract<LinkPayload, { type: 'file' }>
  savedPath: string
  at: number
}

export type DeviceLinkRow = {
  route: LinkRoute
  payload: DeviceLinkRowPayload
  at: number
  phase: TaskPhase
  answer?: string
  attachment?: string
  choices?: TaskChoice[]
  localChoicePaths?: Readonly<Record<string, string>>
  continuedBy?: string
  read?: boolean
  replyTo?: string
  replyStatus?: DeviceLinkReplyStatus
  transfer?: 'offered' | 'uploading' | 'uploaded' | 'downloading' | 'paused' | 'verified' | 'cancelled' | 'rejected'
  fileNoticePending?: 'uploaded' | 'verified' | 'cancelled' | 'rejected'
  progress?: number
  savedPath?: string
  owner?: string
  autoDeferred?: boolean
  cancelRequested?: boolean
  cancelNoticePending?: boolean
  interruptionNoticePending?: boolean
  nativeTask?: boolean
}

export type DeviceLinkOptions = {
  config: SyncConfig
  transport: Transport
  platform: LinkPlatform
  actions: readonly LinkAction[]
  crypto?: LinkCryptoProvider
  autoReceiveFile?: (row: DeviceLinkRow) => boolean
  saveReceivedFile?: (name: string, blob: Blob, row: DeviceLinkRow) => Promise<string | undefined>
  /** A local native store owns landed files and sends their durable receipts. */
  readNativeFileReceipts?: () => readonly NativeFileReceipt[]
  retainNativeFileOffer?: (envelope: LinkEnvelope) => void
  cancelNativeFile?: (row: DeviceLinkRow) => void
  autoExecuteTask?: AutoExecuteTask
  cancelNativeTask?: (id: string, from: string) => void
  replyNotification?: (request: Extract<LinkPayload, { type: 'notify_reply' }>, from: string) => Promise<{ ok: boolean; note: string }>
  /** A receipt accompanies an outgoing file only when its recipient confirms verification. */
  onIncomingEvent?: (row: DeviceLinkRow, receipt?: { receivedBy: string }) => void
}

export type LinkOutbox = { packet: LinkEnvelope; fileSize?: number; taskAttempted?: boolean }
export type DeviceLinkPeer = { id: string; name: string; seen: number; identity?: LinkIdentity }
export type DeviceLinkView = {
  /** Last local measurement only. No notification content or device identifier. */
  notificationTiming?: { at: number; elapsedMs: number; processingMs: number; retried: boolean }
  peers: readonly DeviceLinkPeer[]
  rows: readonly DeviceLinkRow[]
  error: string
  ready: boolean
  online: boolean
  me: string
}
