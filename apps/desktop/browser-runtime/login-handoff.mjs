import { setTimeout as sleep } from 'node:timers/promises'
import { onSite } from './return-navigation.mjs'

// Headless cannot change on a live Edge process. Keep only a minimized blank
// window and explicitly created background targets. Never read session data.
export async function parkLogin(context, site) {
  const previous = context.pages()
  if (!previous.some(page => onSite(page, site))) return
  const anchor = await context.newPage()
  await Promise.all(previous.map(page => page.close()))
  if (context.pages().length !== 1 || anchor.url() !== 'about:blank') return
  const cdp = await context.newCDPSession(anchor)
  const { windowId } = await cdp.send('Browser.getWindowForTarget')
  const minimized = async () => {
    const { bounds } = await cdp.send('Browser.getWindowBounds', { windowId })
    return bounds.windowState === 'minimized'
  }
  if (!await minimized()) {
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } })
    for (let i = 0; i < 8 && !await minimized(); i++) await sleep(65)
  }
  const owned = new WeakSet()
  let creating = false, stopped = false, checking = false
  const safe = async () => !stopped && !anchor.isClosed() && anchor.url() === 'about:blank'
    && await minimized() && context.pages().every(page => page === anchor || owned.has(page))
  if (!await safe()) return
  // Keep user-created tabs and popups out of the observable page registry.
  const shutdown = () => {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    void context.close().catch(() => {})
  }
  const timer = setInterval(async () => {
    if (creating || checking) return
    checking = true
    try { if (!await safe() && !creating) shutdown() }
    catch { shutdown() }
    finally { checking = false }
  }, 300)
  timer.unref()
  context.once('close', () => { stopped = true; clearInterval(timer) })
  return {
    site, safe,
    owns: page => !stopped && owned.has(page),
    async newPage() {
      creating = true
      try {
        if (!await safe()) throw Error()
        const event = context.waitForEvent('page', { timeout: 3000 }).catch(() => null)
        const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', background: true })
        const page = await event
        if (!page || page.url() !== 'about:blank') throw Error()
        const inspector = await context.newCDPSession(page)
        try {
          const { targetInfo } = await inspector.send('Target.getTargetInfo')
          const owner = await inspector.send('Browser.getWindowForTarget')
          if (targetInfo.targetId !== targetId || owner.windowId !== windowId) throw Error()
        } finally { await inspector.detach() }
        owned.add(page)
        if (!await safe()) throw Error()
        return page
      } catch {
        shutdown()
        throw Error('BROWSER_TAB_CHANGED')
      } finally { creating = false }
    },
  }
}
