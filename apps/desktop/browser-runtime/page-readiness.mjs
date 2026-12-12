import { setTimeout as sleep } from 'node:timers/promises'

function readiness() {
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden' && !node.closest('[hidden],[inert],[aria-hidden="true"]')
  const body = document.body
  if (!body || document.readyState === 'loading' || !visible(body)) return null
  const main = body.querySelector('main,[role="main"]') ?? body
  const busy = Array.from(body.querySelectorAll('[aria-busy="true"]')).slice(0, 60).some(visible)
  if (busy) return null
  const marker = node => {
    const text = node.innerText?.trim() ?? ''
    return `${text.length}:${text.slice(0, 400)}:${text.slice(-400)}`.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, '')
  }
  const controls = Array.from(main.querySelectorAll('a[href],button,input,select,[role="button"],iframe,img')).slice(0, 40).filter(visible)
  const text = marker(main)
  if (text === '0::' && !controls.length) return null
  // Sample visible content and controls without reading input values.
  // Only a short signature crosses into the local browser process.
  const signature = `${location.href}\n${text}\n${controls.length}\n${controls.slice(0, 8).map(marker).join('\n')}`
  let hash = 0
  for (let index = 0; index < signature.length; index++) hash = (Math.imul(hash, 31) + signature.charCodeAt(index)) | 0
  return hash
}

export async function pageReadiness(page) {
  return page.evaluate(readiness).catch(() => null)
}

export async function settlePage(page, { before, grace = 0, minimum = 0, interrupted, timeout = 8000 } = {}) {
  const started = Date.now()
  let previous = null, stableSince = started
  while (!page.isClosed() && Date.now() - started < timeout) {
    if (interrupted?.()) return
    const current = await pageReadiness(page)
    const now = Date.now()
    if (current !== previous) stableSince = now
    if (current !== null && now - stableSince >= 250 && now - started >= minimum && (current !== before || now - started >= grace)) return
    previous = current
    await sleep(125)
  }
  throw new Error('BROWSER_PAGE_PENDING')
}

export async function settleAction(page, popups, onSite, protect, options) {
  const settle = async () => {
    if (!popups.size) await settlePage(page, { ...options, interrupted: () => popups.size > 0 })
    if (popups.size > 1) throw new Error('BROWSER_ACTION_UNKNOWN')
    const popup = popups.values().next().value
    if (popup) {
      if (!popup.isClosed() && popup.url() === 'about:blank') {
        await popup.waitForURL(url => url.href !== 'about:blank', { waitUntil: 'commit', timeout: 2500 })
      }
      if (!onSite(popup)) throw new Error('BROWSER_ACTION_UNKNOWN')
      await protect(popup)
      await settlePage(popup)
    }
    if (popups.size > 1 || !onSite(popup ?? page)) throw new Error('BROWSER_ACTION_UNKNOWN')
    return popup ?? page
  }
  try { return await settle() } catch { throw new Error('BROWSER_ACTION_UNKNOWN') }
}
