import { setTimeout as sleep } from 'node:timers/promises'

import { peripheralProgress } from './dom.mjs'

function readiness(peripheral) {
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden' && !node.closest('[hidden],[inert],[aria-hidden="true"]')
  const body = document.body
  if (!body || document.readyState === 'loading' || !visible(body)) return null
  const main = body.querySelector('main,[role="main"]') ?? body
  const busy = Array.from(document.querySelectorAll('[aria-busy="true"]')).some(node=>visible(node) &&
    (main===body || !visible(main) || !node.matches(peripheral)))
  if (busy) return null
  const marker = node => {
    const text = node.innerText?.trim() ?? ''
    return `${text.length}:${text.slice(0, 400)}:${text.slice(-400)}`.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, '')
  }
  const controls = Array.from(main.querySelectorAll('a[href],button,input,select,[role="button"],iframe,img')).slice(0, 40).filter(visible)
  const overlays = Array.from(body.querySelectorAll('dialog[open],[role="dialog"],[role="menu"],[role="listbox"],[role="grid"],[role="status"],[aria-expanded="true"]')).slice(0, 30).filter(visible)
  const text = marker(main)
  if (text === '0::' && !controls.length) return null
  // Sample visible content and controls without reading input values.
  // Only a short signature crosses into the local browser process.
  const signature = `${location.href}\n${text}\n${controls.length}\n${controls.slice(0, 8).map(marker).join('\n')}\n${overlays.slice(0, 6).map(marker).join('\n')}`
  let hash = 0
  for (let index = 0; index < signature.length; index++) hash = (Math.imul(hash, 31) + signature.charCodeAt(index)) | 0
  return hash
}

export async function pageReadiness(page) {
  return page.evaluate(readiness,peripheralProgress).catch(() => null)
}

export async function settlePage(page, { before, grace = 0, minimum = 0, interrupted, quiet, timeout = 8000 } = {}) {
  const started = Date.now()
  let previous = null, stableSince = started
  while (!page.isClosed() && Date.now() - started < timeout) {
    if (interrupted?.()) return
    const current = !quiet || quiet() ? await pageReadiness(page) : null
    const now = Date.now()
    if (current !== previous) stableSince = now
    if (current !== null && now - stableSince >= 250 && now - started >= minimum && (current !== before || now - started >= grace)) return
    previous = current
    await sleep(125)
  }
  throw new Error('BROWSER_PAGE_PENDING')
}

// Observe only short-lived, same-site data requests that started during the
// dispatch. Cross-site assets, persistent polling and later requests need no wait.
export function trackPageReads(page, site) {
  const pending = new Set()
  const start = Date.now()
  const request = item => {
    if (Date.now() - start > 800 || pending.size >= 10 || !['fetch','xhr'].includes(item.resourceType()) || item.method() !== 'GET') return
    try { if (new URL(item.url()).origin === site) pending.add(item) } catch { /* Ignore invalid URLs. */ }
  }
  const done = item => pending.delete(item)
  page.on('request', request)
  page.on('requestfinished', done)
  page.on('requestfailed', done)
  return {
    quiet: () => pending.size === 0 || Date.now() - start >= 3300,
    stop: () => {
      page.off('request', request)
      page.off('requestfinished', done)
      page.off('requestfailed', done)
    },
  }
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
