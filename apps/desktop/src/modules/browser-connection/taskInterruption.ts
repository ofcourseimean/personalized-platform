import type { AgentToolResult } from '../companion/agent/types'

export const browserInterruptionMessages = {
  target: '还缺少要查询的网站、页面或对象。请在小鱼聊天中补充目标。',
  permission: '本次浏览授权未通过，没有继续遍历其他网站。请核对本机的站点与联网权限，或在小鱼聊天中处理操作确认。',
  privacy_review: '本次查询需要在本机确认发送内容。请在小鱼聊天中处理隐私审查。',
  login: '目标页面需要手动登录。请在对应的浏览器连接中完成登录后再查询。',
  connection: '浏览器连接暂不可用。请在浏览器连接设置核对当前使用的浏览器与连接状态。',
  page_changed: '网页或控件已变化，当前引用无法使用。请核对目标页面后重新查询。',
  page_pending: '目标页面尚未加载完成。请等待页面就绪后再查询。',
  partial: '本次只取得部分可核验结果，仍无法确认完整结论。',
  unknown_action: '网页操作可能已经发出，结果尚未核对。请先检查现场。',
  unverified: '没有取得能核验本次目标的网页结果。请查看目标页面后再决定是否重新查询。',
} as const

export type BrowserInterruption = keyof typeof browserInterruptionMessages

const loginCodes = new Set(['BROWSER_LOGIN', 'BROWSER_LOGIN_ACTIVE', 'BROWSER_MANAGED_LOGIN'])
const connectionCodes = new Set(['BROWSER_AUTH', 'BROWSER_BUSY', 'BROWSER_MANAGED_INSTALL', 'BROWSER_NOT_CONNECTED', 'BROWSER_OFFLINE', 'BROWSER_RUNTIME_INTEGRITY', 'BROWSER_TIMEOUT', 'BROWSER_UPDATE_REQUIRED'])
const changedCodes = new Set(['BROWSER_ACTION_BLOCKED', 'BROWSER_STALE', 'BROWSER_TAB_CHANGED'])
const loginStates = new Set(['not_allowed', 'unfilled', 'needs_user', 'pending', 'submit_rejected', 'managed_login', 'managed_unfilled', 'managed_needs_user', 'managed_pending'])

export function browserToolInterruption(result?: AgentToolResult): BrowserInterruption | undefined {
  if (!result) return
  const code = result.error?.browserCode ?? ''
  if (!result.success) {
    if (code === 'BROWSER_ACTION_UNKNOWN') return 'unknown_action'
    if (code === 'BROWSER_DISABLED' || code === 'BROWSER_SITE_PERMISSION' || result.error?.code === 'PermissionDenied') return 'permission'
    if (loginCodes.has(code)) return 'login'
    if (connectionCodes.has(code)) return 'connection'
    if (changedCodes.has(code)) return 'page_changed'
    if (code === 'BROWSER_PAGE_PENDING') return 'page_pending'
    return
  }
  const envelope = result.data as { verified?: boolean; data?: { loginState?: string; loading?: boolean; loggedIn?: boolean } } | undefined
  if (envelope?.verified !== true) return
  if (loginStates.has(envelope.data?.loginState ?? '') || envelope.data?.loggedIn === false) return 'login'
  if (envelope.data?.loading === true) return 'page_pending'
}
