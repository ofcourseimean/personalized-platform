import type { DeviceLinkClient, DeviceLinkPeer } from '@yiyu/sync'

// The hub accepts encrypted file offers even when the recipient is not polling.
// Missing heartbeats are not proof that the peer disconnected.
export function recentlyActive(peer: Pick<DeviceLinkPeer, 'seen'>, now = Date.now()) {
  return peer.seen > 0 && Math.abs(now - peer.seen) < 45_000
}

export async function refreshedPeers(client: DeviceLinkClient) {
  await client.tick()
  return client.getSnapshot()
}

export function matchDevice<T extends Pick<DeviceLinkPeer, 'name' | 'identity' | 'id'>>(peers: T[], target: string) {
  const needle = target.trim().toLowerCase()
  const exact = peers.filter(peer => peer.name.toLowerCase() === needle || peer.id.toLowerCase() === needle)
  if (exact.length) return exact
  if (/^(手机|平板|安卓|android)$/.test(needle)) {
    const android = peers.filter(peer => peer.identity?.platform === 'android')
    const tablet = /平板|pad|tablet/i
    if (needle === '手机') return android.filter(peer => !tablet.test(peer.name))
    if (needle === '平板') return android.filter(peer => tablet.test(peer.name))
    return android
  }
  if (/^(电脑|PC|windows)$/i.test(needle)) return peers.filter(peer => peer.identity?.platform === 'windows')
  return peers.filter(peer => peer.name.toLowerCase().includes(needle) || peer.identity?.platform === needle)
}
