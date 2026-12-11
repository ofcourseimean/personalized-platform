import { decode, encode } from '../crypto'
import type { SyncConfig } from '../types'
import { signConfig, verifyConfig } from '../config-handoff/protocol'
import { type LinkChunk, type LinkEnvelope, type LinkIdentity, type LinkPayload, type LinkPeer, type LinkRoute, validIdentity, validPayload, validRoute } from './protocol'

export type DeviceLinkKey = { privateKey: CryptoKey; publicKey: string }
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
const text = new TextDecoder('utf-8', { fatal: true })
export async function createLinkKey(): Promise<DeviceLinkKey> {
  const key = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
  return { privateKey: key.privateKey, publicKey: encode(new Uint8Array(await crypto.subtle.exportKey('raw', key.publicKey))) }
}
export const signLinkIdentity = (value: LinkIdentity, config: SyncConfig) => signConfig('device-link-identity', value, config.key)
export async function verifyLinkPeer(peer: LinkPeer, config: SyncConfig) {
  if (!peer.signed) throw Error('对方设备还未登记联动身份。')
  const identity = await verifyConfig('device-link-identity', peer.signed, config.key)
  if (!validIdentity(identity) || identity.device !== peer.id || identity.space !== config.space) throw Error('联动设备身份未通过验证。')
  return identity
}
export async function linkKey(ours: DeviceLinkKey, peer: LinkIdentity, config: SyncConfig) {
  const publicKey = await crypto.subtle.importKey('raw', decode(peer.publicKey), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, ours.privateKey, 256)
  const material = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: decode(config.key), info: bytes(['yiyu-link-v1', config.space, [config.device, peer.device].sort()]) }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}
async function encrypt(data: Uint8Array<ArrayBuffer>, key: CryptoKey, aad: Uint8Array<ArrayBuffer>): Promise<LinkChunk> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  return { iv: encode(iv), body: encode(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, data))) }
}
async function decrypt(packet: LinkChunk, key: CryptoKey, aad: Uint8Array<ArrayBuffer>, max: number) {
  if (typeof packet?.iv !== 'string' || packet.iv.length !== 16 || typeof packet.body !== 'string' || packet.body.length > Math.ceil((max + 16) / 3) * 4) throw Error('联动密文格式无效。')
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(packet.iv), additionalData: aad }, key, decode(packet.body)))
}
const context = (route: LinkRoute, type: string, index?: number) => bytes(['yiyu-link-v1', type, route.id, route.from, route.to, route.expires, index ?? null])
export const linkEventContext = (route: LinkRoute) => context(route, 'event')
export const linkChunkContext = (route: LinkRoute, index: number) => context(route, 'part', index)
export const encodePayload = (payload: LinkPayload) => bytes(payload)
export function decodePayload(raw: Uint8Array): LinkPayload {
  const value = JSON.parse(text.decode(raw)) as LinkPayload
  if (!validPayload(value)) throw Error('联动内容校验失败。')
  return value
}
export async function sealLink(route: LinkRoute, payload: LinkPayload, key: CryptoKey): Promise<LinkEnvelope> {
  if (!validRoute(route) || !validPayload(payload)) throw Error('这条联动请求的内容不受支持。')
  return { ...route, ...await encrypt(bytes(payload), key, context(route, 'event')) }
}
export async function openLink(envelope: LinkEnvelope, key: CryptoKey) {
  if (!validRoute(envelope)) throw Error('联动路由无效。')
  return decodePayload(await decrypt(envelope, key, context(envelope, 'event'), 24_000))
}
export const sealLinkChunk = (route: LinkRoute, index: number, value: Uint8Array<ArrayBuffer>, key: CryptoKey) => encrypt(value, key, context(route, 'part', index))
export const openLinkChunk = (route: LinkRoute, index: number, size: number, value: LinkChunk, key: CryptoKey) => decrypt(value, key, context(route, 'part', index), size)
export async function fileDigest(blob: Blob) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())), byte => byte.toString(16).padStart(2, '0')).join('')
}
