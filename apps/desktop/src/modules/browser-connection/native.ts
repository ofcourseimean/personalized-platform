import { invoke } from '@tauri-apps/api/core'
import { browserNativeError } from './nativeError'
import type { BrowserParameterIntent } from './parameters'
export interface BrowserConnectionStatus { enabled: boolean; paired: boolean; online: boolean; sites: string[]; browserSites: string[]; epoch: number }
export interface BrowserInteraction { observationId:string; elementId:string; operation:'invoke'|'navigate'|'search'|'fill'|'select'|'scroll'|'download'; query?:string;intent?:BrowserParameterIntent }
export interface BrowserReadRequest { kind: 'tabs' | 'page' | 'followed_live' | 'ensure' | 'observe' | 'act'; origin: string; tabId?: number; cachedLogin?: boolean; targetUrl?:string; interaction?:BrowserInteraction; queryMode?:'background'|'foreground' }
export interface BrowserSnapshot { data: unknown; origin: string; fetchedAtEpochMs: number; untrusted: true; privateBrowser: true; verified: true }
export function browserNative<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!('__TAURI_INTERNALS__' in window)) return Promise.reject(new Error('浏览器连接仅在Windows桌面版可用'))
  return invoke<T>(command, args).catch((reason: unknown) => { throw browserNativeError(reason,command) })
}
