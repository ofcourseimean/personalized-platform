import type { BrowserTaskGoal } from '../taskGoal'
import { createBrowserServices } from '../services'
import { browserNative } from '../native'
import { configureManagedBrowser, stopManagedBrowser } from '../managed/native'
import { usesManaged } from '../backend'
import { useLibraryStore } from '../../../state/useLibraryStore'
import type { CompanionTurnOptions } from '../../companion/companionConversation'
import { armBrowserHandoff } from '../managed/handoff'

export function localSession(message: string, task: BrowserTaskGoal, options: CompanionTurnOptions) {
  const origin = task.origins[0]
  const managed = usesManaged(useLibraryStore.getState().data.companion.browser,origin)
  const services = createBrowserServices(message,options.signal,task)
  const guard = services.assertBrowserAuthority!
  let epoch: number | undefined
  async function request<T>(request: Record<string,unknown>) {
    guard()
    if (!managed || task.origins.length!==1 || task.clarification) throw Error('未授权')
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
  function login() {
    const version = services.browserHandoff?.()?.epoch ?? epoch
    if (managed && version !== undefined) armBrowserHandoff(options.conversationChannel ?? 'main',message,origin,version,task)
    return managed ? '请在小鱼专用浏览器里登录「'+new URL(origin).hostname+'」，完成后点“结束登录”。日常 Edge 的登录不会带到这里。' : '请在已连接的 Edge 里完成这个网站的登录。'
  }
  return { origin, managed, request, guard, read: services.browserRead!, login }
}
export type LocalSession = ReturnType<typeof localSession>
