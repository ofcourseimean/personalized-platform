import type { AssignmentObservation } from '../../../domain/assignments/reconcile'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { browserConnectionEnabled } from '../authority'
import { browserNative, type BrowserSnapshot } from '../native'
import { browserNativeError } from '../nativeError'
import { configureManagedBrowser } from './native'

interface AssignmentSnapshot {
  accountKey: string
  rows: AssignmentObservation[]
  courses: number
  failed: number
}

const origin = 'https://learn.tsinghua.edu.cn'

// The scheduled task owns the authorization to import. Browser access is
// independently revocable. No page or account data goes through a model.
export async function readManagedAssignments(signal: AbortSignal, assertAllowed: () => void): Promise<AssignmentSnapshot> {
  const original = JSON.stringify(useLibraryStore.getState().data.companion.browser)
  function guard() {
    signal.throwIfAborted()
    assertAllowed()
    const browser = useLibraryStore.getState().data.companion.browser
    if (!browserConnectionEnabled() || JSON.stringify(browser) !== original ||
      browser?.backend !== 'managed' || !browser.sites.includes(origin)) {
      throw new Error('请在专用浏览器中开启联网，并授权清华网络学堂。')
    }
  }
  guard()
  const status = await configureManagedBrowser()
  guard()
  if (!status.enabled || !status.sites.includes(origin)) throw browserNativeError('BROWSER_SITE_PERMISSION:')
  if (status.mode !== 'background') throw browserNativeError('BROWSER_LOGIN_ACTIVE:')
  const cancel = () => { void browserNative('managed_browser_cancel').catch(() => undefined) }
  signal.addEventListener('abort', cancel, { once: true })
  const unsubscribe = useLibraryStore.subscribe(() => {
    try { guard() } catch { cancel() }
  })
  let result: BrowserSnapshot
  try {
    result = await browserNative<BrowserSnapshot>('managed_browser_assignments', { expectedEpoch: status.epoch })
  } finally {
    signal.removeEventListener('abort', cancel)
    unsubscribe()
  }
  guard()
  const data = result.data as AssignmentSnapshot | undefined
  if (result.verified !== true || result.privateBrowser !== true || result.origin !== origin || !data ||
      !/^[0-9a-f]{64}$/.test(data.accountKey) || !Array.isArray(data.rows) || data.rows.length > 1500 ||
      !Number.isInteger(data.courses) || !Number.isInteger(data.failed) || data.failed < 0 || data.failed >= data.courses) {
    throw new Error('未能核对网络学堂的当前学期与作业列表，请检查登录和课程页面。')
  }
  return data
}
