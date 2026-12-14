import { randomUUID } from 'node:crypto'
import { inspectLogin } from './login-dom.mjs'
import { interaction, origin } from './policy.mjs'

const loginOrWrite = /(?:^|[/_.-])(?:auth|oauth2?|saml|cas|sso|log[-_]?in|sign[-_]?in|log[-_]?out|sign[-_]?out|signin|login|logon|session|password|reset[-_]?(?:password|account)|verify|captcha|delete|remove|purchase|payment|transfer|unsubscribe|impersonate)(?:$|[/_.?-])/i
const secretParameter = /token|password|passwd|session|secret|credential|saml|ticket|(?:^|[_-])(?:code|otp|auth|key)(?:$|[_-])/i
const documentUrl = raw => { const url = new URL(raw); url.hash = ''; return url.href }
const revisionMatches = (page, state, snapshot) => !page.isClosed() && state.revision === snapshot.revision && page.url() === snapshot.url

export function safeAddress(raw, site) {
  try {
    const url = new URL(raw)
    const fragment = decodeURIComponent(url.hash.slice(1)).replace(/^!/, '')
    const [fragmentPath, fragmentSearch] = fragment.split('?', 2)
    return raw.length <= 2048 && origin(raw) === site && !loginOrWrite.test(decodeURIComponent(url.pathname))
      && !loginOrWrite.test(fragmentPath) && ![...url.searchParams.keys(), ...new URLSearchParams(fragmentSearch ?? '').keys()].some(key => secretParameter.test(key))
      && !secretParameter.test(fragmentPath.split('=')[0])
  } catch { return false }
}

function mainRequest(page, request) {
  try { return request.isNavigationRequest() && request.frame() === page.mainFrame() } catch { return false }
}

function cleanGet(request) {
  return request.method() === 'GET' && safeAddress(request.url(), new URL(request.url()).origin)
}

export function onSite(page, site) {
  try { return !page.isClosed() && origin(page.url()) === site } catch { return false }
}

export async function ordinaryPage(page, site, expectedUrl) {
  if (!onSite(page, site) || page.url() !== expectedUrl) return false
  const frames = page.frames().filter(frame => frame.url() && new URL(frame.url()).origin === site).slice(0, 8)
  for (const frame of frames) {
    const status = await frame.evaluate(inspectLogin).then(result => result.status).catch(() => null)
    if (status !== 'none') return false
  }
  return page.url() === expectedUrl
}

export class ReturnNavigation {
  #pages = new WeakMap()

  track(page) {
    const state = { revision: 0, response: null, document: null, entry: null }
    this.#pages.set(page, state)
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) state.revision++ })
    page.on('request', request => { if (mainRequest(page, request)) state.response = null })
    page.on('response', response => {
      const request = response.request()
      if (mainRequest(page, request) && response.status() >= 200 && response.status() < 300 && cleanGet(request)) state.response = documentUrl(response.url())
    })
    page.on('close', () => { void state.document?.dispose().catch(() => {}); this.#pages.delete(page) })
  }

  revision(page) { return this.#pages.get(page)?.revision }

  async observe(page, observation, site, allowed, revision) {
    const state = this.#pages.get(page)
    const snapshot = { revision, url: observation.url, safe: false }
    const assertCurrent = () => { if (!state || !revisionMatches(page, state, snapshot)) throw new Error('BROWSER_TAB_CHANGED') }
    assertCurrent()
    const entry = state.entry
    if (entry && !revisionMatches(page, state, entry.arrival)) state.entry = null
    const login = observation.value.loginState
    if (login && login !== 'continued') state.entry = null
    if (allowed && !observation.value.loading && (!login || login === 'continued') && safeAddress(snapshot.url, site)) {
      const currentDocument = await state.document?.evaluate(node => node === document.documentElement).catch(() => false)
      if (!currentDocument && state.response === documentUrl(snapshot.url)) {
        await state.document?.dispose().catch(() => {})
        state.document = await page.evaluateHandle(() => document.documentElement).catch(() => null)
      }
      assertCurrent()
      snapshot.safe = Boolean(currentDocument || (state.document && state.response === documentUrl(snapshot.url)))
      if (state.entry && this.#validDestination(state.entry, page, site)) {
        const id = randomUUID()
        observation.returnControl = { id, entry: state.entry }
        observation.value.controls.push({ id, name: '返回上一页', operation: 'navigate' })
      }
    }
    observation.navigation = snapshot
  }

  record(page, observation, destination, site, tabId) {
    const snapshot = observation?.navigation
    if (!snapshot?.safe || !onSite(destination, site)) return
    const state = this.#pages.get(page), next = this.#pages.get(destination)
    if (!state || !next || !safeAddress(destination.url(), site)) return
    if (destination === page && revisionMatches(page, state, snapshot)) return
    if (destination !== page && !revisionMatches(page, state, snapshot)) return
    const previous = state.entry?.arrival.revision === snapshot.revision && state.entry.depth < 8 ? state.entry : null
    next.entry = { source: { page, tabId, ...snapshot }, arrival: { url: destination.url(), revision: next.revision }, previous, depth: (previous?.depth ?? 0) + 1 }
  }

  #validDestination(entry, page, site) {
    if (!safeAddress(entry.source.url, site)) return false
    if (entry.source.page === page) return true
    const state = this.#pages.get(entry.source.page)
    return Boolean(state && revisionMatches(entry.source.page, state, entry.source))
  }

  async back(page, observation, raw, site) {
    const action = interaction(raw)
    const { entry } = observation.returnControl
    const state = this.#pages.get(page)
    if (action.operation !== 'navigate') throw new Error('BROWSER_ARGUMENT')
    const valid = () => state?.entry === entry && revisionMatches(page, state, entry.arrival) && this.#validDestination(entry, page, site)
    if (observation.observationId !== action.observationId || Date.now() - observation.created > 60000 || !valid()) throw new Error('BROWSER_STALE')
    const source = entry.source.page
    if (!await ordinaryPage(page, site, entry.arrival.url)) throw new Error('BROWSER_STALE')
    if (source !== page && !await ordinaryPage(source, site, entry.source.url)) throw new Error('BROWSER_STALE')
    if (!valid()) throw new Error('BROWSER_STALE')
    // Single consumption precedes dispatch. A direct GET of the observed URL
    // cannot replay a Chromium history entry or its form submission.
    state.entry = null
    if (source !== page) return { page: source, tabId: entry.source.tabId, url: entry.source.url }
    try {
      await page.goto(entry.source.url, { waitUntil: 'domcontentloaded', timeout: 10000 })
      if (page.url() !== entry.source.url) throw new Error('BROWSER_ACTION_UNKNOWN')
    } catch { throw new Error('BROWSER_ACTION_UNKNOWN') }
    if (entry.previous) state.entry = { ...entry.previous, arrival: { url: page.url(), revision: state.revision } }
    return { page, url: entry.source.url }
  }
}
