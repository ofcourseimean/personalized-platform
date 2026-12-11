import type { SyncConfig, Transport } from '../types'
import type { LinkAction, LinkChunk, LinkEnvelope, LinkIdentity, LinkPayload, LinkPlatform, LinkRoute, TaskChoice, TaskPhase } from './protocol'

export type LinkCryptoProvider = {
  getPublicKey(): Promise<string> | string
  seal(peerId: string, peerPublicKey: string, aad: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<LinkChunk> | LinkChunk
  open(peerId: string, peerPublicKey: string, aad: Uint8Array<ArrayBuffer>, packet: LinkChunk, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> | Uint8Array<ArrayBuffer>
}

export type DeviceTaskOutcome = {
  phase: 'completed' | 'submitted' | 'failed' | 'waiting' | 'uncertain'
  answer: string
  attachment?: string
  choices?: TaskChoice[]
}

export type DeviceLinkReplyStatus = {
  ok: boolean
  note: string
  at: number
  pending?: boolean
}

export type DeviceLinkRowPayload = Extract<LinkPayload, { type: 'snippet' | 'notification' | 'task' | 'file' | 'message' }>

export type DeviceLinkRow = {
  route: LinkRoute
  payload: DeviceLinkRowPayload
  at: number
  phase: TaskPhase
  answer?: string
  attachment?: string
  choices?: TaskChoice[]
  read?: boolean
  replyTo?: string
  replyStatus?: DeviceLinkReplyStatus
  transfer?: 'offered' | 'uploading' | 'uploaded' | 'downloading' | 'paused' | 'verified' | 'cancelled' | 'rejected'
  progress?: number
  savedPath?: string
  owner?: string
}

export type DeviceLinkOptions = {
  config: SyncConfig
  transport: Transport
  platform: LinkPlatform
  actions: readonly LinkAction[]
  crypto?: LinkCryptoProvider
  autoReceiveFile?: (row: DeviceLinkRow) => boolean
  saveReceivedFile?: (name: string, blob: Blob, row: DeviceLinkRow) => Promise<string | undefined>
  autoExecuteTask?: (task: Extract<LinkPayload, { type: 'task' }>, from: string, taskId: string) => Promise<DeviceTaskOutcome | undefined>
  replyNotification?: (request: Extract<LinkPayload, { type: 'notify_reply' }>, from: string) => Promise<{ ok: boolean; note: string }>
  onIncomingEvent?: (row: DeviceLinkRow) => void
}

export type LinkOutbox = { packet: LinkEnvelope; fileSize?: number }
export type DeviceLinkPeer = { id: string; name: string; seen: number; identity?: LinkIdentity }
export type DeviceLinkView = {
  peers: readonly DeviceLinkPeer[]
  rows: readonly DeviceLinkRow[]
  error: string
  ready: boolean
  online: boolean
  me: string
}
