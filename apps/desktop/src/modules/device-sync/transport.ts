import { invoke } from '@tauri-apps/api/core'
import { fetchTransport, type Transport } from '@yiyu/sync'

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
  })
  return JSON.parse(response) as unknown
}
