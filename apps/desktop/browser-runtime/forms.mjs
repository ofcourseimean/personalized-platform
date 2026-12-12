import { randomUUID } from 'node:crypto'
import { inspectForm, submitForm } from './form-dom.mjs'
import { hasControlCharacters, maxDocumentBase64, prepareDocument } from './form-document.mjs'
import { pageUrl } from './policy.mjs'
import { observeManagedRedirects } from './login-redirects.mjs'

export const maxFormCommand = maxDocumentBase64 + 128 * 1024
const previewTTL = 90000
const mark = 'x-yiyu-form-confirmation'
const navigationMethods = ['GET', 'HEAD', 'OPTIONS']
const inspectSource = inspectForm.toString()
const submitSource = `function (payload) { return (${submitForm.toString()}).call(this, (${inspectSource}), payload) }`
const reference = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i
const sharedKeys = ['kind', 'origin', 'tabId']
const denied = () => new Error('BROWSER_FORM_UNAVAILABLE')
const stale = () => new Error('BROWSER_STALE')

export function validateFormRequest(request) {
  const keys = request?.kind === 'preview' ? [...sharedKeys, 'observationId'] : [...sharedKeys, 'previewId', 'confirmed', 'values', 'file']
  if (!request || !['preview', 'commit'].includes(request.kind) || Object.keys(request).some(key => !keys.includes(key))
    || !Number.isSafeInteger(request.tabId) || request.tabId < 1) throw new Error('BROWSER_ARGUMENT')
  if (request.kind === 'preview') {
    if (!reference.test(request.observationId)) throw new Error('BROWSER_ARGUMENT')
    return
  }
  if (!reference.test(request.previewId) || request.confirmed !== true || !request.values || typeof request.values !== 'object' || Array.isArray(request.values)) throw new Error('BROWSER_ARGUMENT')
  const values = Object.entries(request.values)
  if (values.length > 12 || values.some(([key, value]) => !/^field-(?:[1-9]|1[0-2])$/.test(key)
    || typeof value !== 'string' || [...value].length > 2000 || hasControlCharacters(value))
    || values.reduce((bytes, [, value]) => bytes + Buffer.byteLength(value), 0) > 16384) throw new Error('BROWSER_ARGUMENT')
  if (request.file !== undefined && (!request.file || typeof request.file !== 'object'
    || Object.keys(request.file).some(key => !['fieldId', 'name', 'base64'].includes(key))
    || !/^field-(?:[1-9]|1[0-2])$/.test(request.file.fieldId))) throw new Error('BROWSER_ARGUMENT')
}

function reviewedValues(request, fields) {
  const ids = new Set(fields.filter(field => field.kind !== 'file').map(field => field.id))
  if (Object.keys(request.values).some(id => !ids.has(id))) throw new Error('BROWSER_ARGUMENT')
  const fileField = fields.find(field => field.kind === 'file')
  if ((request.file && request.file.fieldId !== fileField?.id) || (fileField?.required && !request.file)) throw new Error('BROWSER_ARGUMENT')
  for (const field of fields) {
    if (field.kind === 'file') continue
    const value = request.values[field.id]
    if ((field.required && !value?.trim()) || [...(value ?? '')].length > (field.kind === 'textarea' ? 2000 : 500)
      || (field.options && value && !field.options.includes(value))) throw new Error('BROWSER_ARGUMENT')
  }
  return request.file ? prepareDocument(request.file) : undefined
}

async function run(session, functionDeclaration, target, args = [], returnByValue = true) {
  const { result, exceptionDetails } = await session.send('Runtime.callFunctionOn', {
    functionDeclaration, ...target, arguments: args.map(value => ({ value })), returnByValue, awaitPromise: true,
  })
  if (exceptionDetails) throw denied()
  return returnByValue ? result.value : result.objectId
}

export class BrowserForms {
  #preview
  #permit

  async clear() {
    const previous = this.#preview
    this.#preview = undefined
    clearTimeout(previous?.timer)
    await previous?.session.detach().catch(() => {})
  }

  async preview(page, request, stillCurrent) {
    await this.clear()
    if (!stillCurrent()) throw stale()
    const session = await page.context().newCDPSession(page).catch(() => { throw denied() })
    try {
      const { frameTree } = await session.send('Page.getFrameTree')
      const { executionContextId } = await session.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'yiyu-reviewed-form' })
      const objectId = await run(session, inspectSource, { executionContextId }, [], false)
      if (!objectId) throw denied()
      const view = await run(session, 'function () { return this.view }', { objectId })
      if (!view || !stillCurrent()) throw stale()
      if (pageUrl(view.destination, request.origin) !== view.destination) throw denied()
      const previewId = randomUUID(), expires = Date.now() + previewTTL
      const timer = setTimeout(() => void this.clear(), previewTTL)
      timer.unref()
      this.#preview = { page, request, expires, previewId, session, objectId, view, timer, stillCurrent }
      return { previewId, origin: request.origin, ...view }
    } catch (error) {
      await session.detach().catch(() => {})
      throw error.message === 'BROWSER_STALE' ? error : denied()
    }
  }

  route(route, network) {
    const active = this.#permit
    if (!active) return
    const request = route.request()
    if (new URL(request.url()).origin !== active.origin) return route.abort('blockedbyclient')
    if (navigationMethods.includes(request.method())) return
    const headers = request.headers()
    try {
      if (active.request || request.method() !== 'POST' || request.resourceType() !== 'fetch' || request.url() !== active.destination
        || request.frame() !== active.page.mainFrame() || headers[mark] !== active.marker || !active.stillCurrent()) return route.abort('blockedbyclient')
    } catch { return route.abort('blockedbyclient') }
    active.request = request
    return network({
      request: () => request,
      abort: reason => route.abort(reason),
      continue: () => {
        if (!active.stillCurrent()) return route.abort('blockedbyclient')
        delete headers[mark]
        active.dispatched = true
        return route.continue({ headers })
      },
    })
  }

  async commit(page, request) {
    const preview = this.#preview
    if (!preview || preview.previewId !== request.previewId) throw stale()
    // Consume before any asynchronous work, including validation failure.
    this.#preview = undefined
    clearTimeout(preview.timer)
    try {
      if (preview.page !== page || preview.request.tabId !== request.tabId || preview.request.origin !== request.origin
        || Date.now() >= preview.expires || !preview.stillCurrent()) throw stale()
      const file = reviewedValues(request, preview.view.fields)
      const marker = randomUUID()
      const active = { page, marker, origin: request.origin, destination: preview.view.destination, stillCurrent: preview.stillCurrent }
      const listen = response => {
        if (!active.response?.location && response.request() === active.request) active.response = { status: response.status(), location: response.headers().location }
      }
      const unwatch = observeManagedRedirects(page, response => {
        if (active.dispatched && response.method === 'POST' && response.url === active.destination) active.response = response
      })
      page.on('response', listen)
      this.#permit = active
      try {
        const output = await run(preview.session, submitSource, { objectId: preview.objectId }, [{ values: request.values, file, marker, header: mark }]).catch(() => undefined)
        if (output?.error && !active.dispatched) throw new Error(output.error)
        if (!active.dispatched) throw (output ? new Error('BROWSER_ACTION_BLOCKED') : stale())
        if (output?.acknowledgement && output.status >= 200 && output.status < 300) return { status: 'verified', evidence: '站点返回了成功标记和业务回执编号。' }
        const status = active.response?.status ?? output?.status
        let redirect = false
        if ([302, 303].includes(status) && active.response?.location) {
          try { redirect = new URL(active.response.location, active.destination).origin === active.origin } catch { /* Invalid location. */ }
        }
        if (status >= 200 && status < 300 || redirect) return { status: 'submitted', evidence: '已收到站点对本次提交的响应，业务结果待核对。' }
        return { status: 'uncertain', evidence: '请求可能已送达，站点结果待核对。' }
      } finally {
        page.off('response', listen)
        unwatch()
        this.#permit = undefined
      }
    } finally { await preview.session.detach().catch(() => {}) }
  }
}
