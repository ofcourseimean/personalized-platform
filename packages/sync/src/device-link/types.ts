import type { SyncConfig, Transport } from '../types'
import type { LinkAction, LinkEnvelope, LinkIdentity, LinkPayload, LinkPlatform, LinkRoute, TaskPhase } from './protocol'

export type DeviceLinkOptions = {
  config: SyncConfig
  transport: Transport
  platform: LinkPlatform
  actions: readonly LinkAction[]
}
export type DeviceLinkPeer = { id: string; name: string; seen: number; identity?: LinkIdentity }
export type DeviceLinkRow = {
  route: LinkRoute
  payload: Extract<LinkPayload, { type: 'message' | 'task' | 'file' }>
  at: number
  phase: TaskPhase
  answer?: string
  attachment?: string
  read?: boolean
  replyTo?: string
  transfer?: 'offered' | 'uploading' | 'uploaded' | 'downloading' | 'paused' | 'verified' | 'cancelled' | 'rejected'
  progress?: number
  owner?: string
}
export type LinkOutbox = { packet: LinkEnvelope; fileSize?: number }
export type DeviceLinkView = {
  peers: readonly DeviceLinkPeer[]
  rows: readonly DeviceLinkRow[]
  error: string
  ready: boolean
  me: string
}
export type DeviceTaskOutcome = { phase: 'completed' | 'submitted' | 'failed' | 'waiting' | 'uncertain'; answer: string }
