import { invoke } from '@tauri-apps/api/core'
import type { CompanionComputerSettings } from '../../domain/models'
import type { TakeoverAction, TakeoverObservation, TakeoverWindowScope } from './types'

export type NativeTakeoverRequest = { action: 'begin'; windowId: string; mode: 'read' | 'control'; additionalWindowIds?: string[]; foreground?: boolean }
  | { action: 'observe' | 'end' | 'suspend'; sessionId: string }
  | { action: 'visual'; sessionId: string; revision: number }
  | { action: 'switch'; sessionId: string; revision: number; windowIndex: number }
  | ({ action: 'act'; sessionId: string; revision: number } & TakeoverAction)
export async function takeoverNative<T>(request: NativeTakeoverRequest, policy: CompanionComputerSettings, confirmed = false): Promise<T> {
  if (!('__TAURI_INTERNALS__' in window)) throw new Error('电脑接管仅在 Windows 桌面版可用')
  return invoke<T>('computer_takeover', { request, policy, confirmed })
}
export interface TakeoverNative {
  begin(windowId: string, mode: 'read' | 'control', scope?: TakeoverWindowScope): Promise<string>
  observe(sessionId: string): Promise<TakeoverObservation>
  visual?(sessionId: string, revision: number): Promise<{ revision: number; image: string }>
  act(sessionId: string, revision: number, action: TakeoverAction, confirmed: boolean): Promise<{ verified: boolean }>
  switchWindow?(sessionId: string, revision: number, windowIndex: number): Promise<{ windowIndex: number; foreground: boolean }>
  suspend?(sessionId: string): Promise<void>
  end(sessionId: string): Promise<void>
}
