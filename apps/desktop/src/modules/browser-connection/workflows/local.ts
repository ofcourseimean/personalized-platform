import { bilibiliBrowserSites } from '../../../domain/browser'
import { libraryLoginReply } from './libraryLoginReply'
import { BrowserRecovery } from '../taskRecovery'
import { browserLoginReply } from '../loginReply'
import { librarySeatOrigin } from '../librarySeats'
import { useLibraryStore } from '../../../state/useLibraryStore'
import type { BrowserTaskGoal } from '../taskGoal'
import { createBrowserServices } from '../services'
import { browserNative } from '../native'
import { configureManagedBrowser, stopManagedBrowser } from '../managed/native'
import type { CompanionTurnOptions } from '../../companion/companionConversation'
import { armBrowserHandoff } from '../managed/handoff'

export function localSession(message: string, task: BrowserTaskGoal, options: CompanionTurnOptions, services=createBrowserServices(message,options.signal,task)) {
  const origin = task.origins[0]
  const guard = services.assertBrowserAuthority!
  let epoch: number | undefined
  async function request<T>(request: Record<string,unknown>) {
    guard()
    const scoped=request.kind==='namedLive'
      ? task.objective==='followed_live' && bilibiliBrowserSites.every(site=>task.origins.includes(site))
      : task.origins.length===1
    if (!scoped || task.clarification) throw Error('未授权')
    const status = await configureManagedBrowser()
    guard()
    if (!status.enabled || status.mode !== 'background' || epoch !== undefined && epoch !== status.epoch) throw Error('会话已变化')
    epoch = status.epoch
    const cancel = () => { void stopManagedBrowser().catch(()=>undefined) }
    options.signal?.addEventListener('abort',cancel,{once:true})
    try {
      const value = await browserNative<T>('managed_browser_workflow',{request,expectedEpoch:epoch})
      guard()
      return value
    } finally { options.signal?.removeEventListener('abort',cancel) }
  }
  const recovery=new BrowserRecovery()
  // Only these phases are repeatable. Each attempt must resolve a new
  // observation and re-check authority. Tickets never enter this loop.
  async function observe<T>(snapshot:()=>Promise<T>) {
    for (;;) {
      guard()
      options.signal?.throwIfAborted()
      try {
        const result=await snapshot()
        guard()
        return result
      } catch(error) {
        if (!await recovery.retryObservation((error as {browserCode?:string})?.browserCode)) throw error
      }
    }
  }
  function login(reason?:string) {
    const version = services.browserHandoff?.()?.epoch ?? epoch
    if (version !== undefined) armBrowserHandoff(options.conversationChannel ?? 'main',message,origin,version,task)
    const browser=useLibraryStore.getState().data.companion.browser
    if(origin===librarySeatOrigin && (!reason || reason==='managed_login') && !browser?.identitySites?.includes(origin))
      return '座位系统还未登录。要让小鱼使用已填好的清华账号，请在座位系统的网站选项里开启「允许用已填凭据登录」和「允许清华统一认证」。也可以手动登录后点「结束登录」继续。'
    const library=origin===librarySeatOrigin && libraryLoginReply(reason)
    if(library)return library
    return browserLoginReply(reason, browser?.cachedLoginSites?.includes(origin) === true) ?? '请在小鱼专用浏览器登录「'+new URL(origin).hostname+'」，完成后点「结束登录」继续。'
  }
  return { task, origin, request, guard, read: services.browserRead!, login, observe, recovery }
}
export type LocalSession = ReturnType<typeof localSession>
