import { invoke } from '@tauri-apps/api/core'
import { fetchTransport, SyncNetworkError, syncHttpError, type Transport } from '@yiyu/sync'

// Signed configuration messages must retain their JSON field order across IPC.
// Rust validates the JSON, but transports the original text without reserializing it.
export const transport: Transport = async (url, path, token, body, options) => {
  if (!('__TAURI_INTERNALS__' in window)) return fetchTransport(url, path, token, body, options)
  const response = await invoke<string>('device_sync_request', {
    url,
    path,
    token,
    body: JSON.stringify(body),
    ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  }).catch((cause: unknown) => {
    const message = cause instanceof Error ? cause.message : cause
    const status = typeof message === 'string' ? /^SYNC_HTTP_(\d{3})$/.exec(message) : null
    if (status) throw syncHttpError(path, Number(status[1]))
    if (message === 'SYNC_NETWORK') throw new SyncNetworkError('无法连接中枢；请检查网络、地址和 HTTPS 证书。')
    throw new Error('无法完成中枢请求；请检查网络、地址和 HTTPS 证书。')
  })
  try { return JSON.parse(response) as unknown }
  catch { throw new Error('中枢返回格式无效。请核对中枢和反向代理设置。') }
}
