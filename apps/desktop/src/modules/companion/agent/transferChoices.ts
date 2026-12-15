import type { DeviceLinkClient, DeviceLinkPeer } from '@yiyu/sync'
import type { NativeFileEntry } from '../../device-link/authorizedFiles'

export type Target = { query: string; folder?: string; device: string }
export type Pending = {
  client: DeviceLinkClient; expires: number; policy: string; target: Target
  devices: DeviceLinkPeer[]; files?: NativeFileEntry[]; directory?:string
}
export const pending = new Map<string, Pending>()
export const timers = new Map<string, ReturnType<typeof setTimeout>>()

export function clearTransferTurn(channel?: string) {
  if (!channel) { for (const key of pending.keys()) clearTransferTurn(key); return }
  clearTimeout(timers.get(channel))
  timers.delete(channel)
  pending.delete(channel)
}
