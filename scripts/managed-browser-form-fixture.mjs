// Synthetic HTTPS responses in an isolated Edge profile. No live sites or user data.
import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock } from 'node:test'
import { BrowserEngine } from '../apps/desktop/browser-runtime/engine.mjs'

const { chromium } = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('playwright-core')
const site = 'https://example.com', other = 'https://example.net'
mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8' }])
syncBuiltinESMExports()
const profile = await mkdtemp(join(tmpdir(), 'yiyu-form-fixture-'))
const form = (action = '/receipt', extra = '', attributes = '') => `<form action="${action}" method="post" ${attributes}>
  <label>项目名称<input required name="project" value="UNREVIEWED-PRESET"></label>
  <label>用途<select name="purpose"><option value="data">资料</option><option value="note">留言</option></select></label>
  <input type="hidden" name="csrf_token" value="PRIVATE-FICTIONAL-CSRF">${extra}<button>提交</button></form>`
const pages = {
  '/': `<main><h1>提交虚构资料</h1>${form()}</main><script>window.fetch=()=>{throw Error('web page script must not supply transport')}</script>`,
  '/upload': `<main><h1>提交虚构文件</h1>${form('/received-file', '<label>资料附件<input type="file" name="document" accept=".txt" required></label>', 'enctype="multipart/form-data"')}</main>`,
  '/cross-form': `<main>${form(`${other}/submit`)}</main>`,
  '/cross-redirect': `<main>${form('/redirect-cross')}</main>`,
  '/same-redirect': `<main>${form('/redirect-same')}</main>`,
  '/replay-redirect': `<main>${form('/redirect-replay')}</main>`,
  '/failure': `<main>${form('/receipt-failure')}</main>`,
  '/mixed': `<main>${form('/receipt')}${form('/receipt')}</main>`,
  '/hidden-action': `<main>${form('/receipt', '<input type="hidden" name="_method" value="DELETE">')}</main>`,
  '/credentials': `<main>${form('/receipt', '<label>密码<input type="password" name="password"></label>')}</main>`,
  '/charge': `<main><h1>支付账单</h1>${form('/receipt')}</main>`,
  '/checksum': '<main><h1>已收到资料</h1></main>',
}
const dispatched = [], outside = [], repeated = []
const executablePath = process.env.YIYU_FIXTURE_CHROMIUM
const engine = new BrowserEngine(profile, async options => {
  const context = await chromium.launchPersistentContext(profile, { ...options, ...(executablePath ? { channel: undefined, executablePath } : {}) })
  context.on('request', request => {
    const url = new URL(request.url())
    if (url.origin === other) outside.push(url.origin)
    if (url.pathname === '/receipt-repeat') repeated.push(url.pathname)
  })
  const register = context.route.bind(context)
  context.route = (pattern, handler) => register(pattern, route => handler({
    request: () => route.request(), abort: reason => route.abort(reason),
    continue: async options => {
      const request = route.request(), url = new URL(request.url())
      if (url.origin !== site) return route.abort()
      if (request.method() === 'POST') {
        assert.ok(request.headers()['x-yiyu-form-confirmation'])
        assert.ok(!options.headers['x-yiyu-form-confirmation'])
        dispatched.push({ path: url.pathname, body: request.postData(), headers: options.headers })
        if (url.pathname === '/redirect-cross') return route.fulfill({ status: 307, headers: { location: `${other}/submit` } })
        if (url.pathname === '/redirect-replay') return route.fulfill({ status: 307, headers: { location: `${site}/receipt-repeat` } })
        if (url.pathname === '/redirect-same') return route.fulfill({ status: 303, headers: { location: `${site}/checksum` } })
        if (url.pathname === '/receipt-failure') return route.fulfill({ status: 500, body: 'PRIVATE-REJECTION' })
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ success: true, receiptId: 'FIXTURE-0001', content: 'PRIVATE-RESPONSE' }) })
      }
      return route.fulfill({ status: pages[url.pathname] ? 200 : 404, contentType: 'text/html; charset=utf-8', body: pages[url.pathname] ?? '<p>missing</p>' })
    },
  }))
  return context
})

const observe = async path => {
  const [{ tabId }] = await engine.request({ kind: 'ensure', origin: site, targetUrl: `${site}${path}` })
  return engine.request({ kind: 'observe', origin: site, tabId })
}
const preview = ({ tabId, observationId }) => engine.form({ kind: 'preview', origin: site, tabId, observationId })
const commit = (tabId, previewId, extra) => engine.form({
  kind: 'commit', origin: site, tabId, previewId, confirmed: true, values: { 'field-1': '用户已核对', 'field-2': '资料' }, ...extra,
})

try {
  await engine.configure({ sites: [site], interactions: [site] })
  let seen = await observe('/')
  let shown = await preview(seen)
  assert.equal(shown.destination, `${site}/receipt`)
  assert.deepEqual(shown.fields.map(field => field.label), ['项目名称', '用途'])
  assert.doesNotMatch(JSON.stringify(shown), /PRIVATE|UNREVIEWED/)
  assert.equal(await engine.pages.get(seen.tabId).locator('input[name=project]').inputValue(), 'UNREVIEWED-PRESET')
  await assert.rejects(commit(seen.tabId, shown.previewId, { confirmed: false }), /BROWSER_ARGUMENT/)
  assert.equal(dispatched.length, 0)
  const receipt = await commit(seen.tabId, shown.previewId)
  assert.equal(receipt.status, 'verified')
  assert.doesNotMatch(JSON.stringify(receipt), /PRIVATE|FIXTURE-0001/)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(dispatched[0].body)), {
    project: '用户已核对', purpose: 'data', csrf_token: 'PRIVATE-FICTIONAL-CSRF',
  })
  await assert.rejects(commit(seen.tabId, shown.previewId), /BROWSER_STALE/)
  for (const path of ['/cross-form', '/mixed', '/hidden-action', '/credentials', '/charge']) {
    await assert.rejects(preview(await observe(path)), /BROWSER_FORM_UNAVAILABLE|BROWSER_STALE/)
  }
  seen = await observe('/')
  shown = await preview(seen)
  await engine.pages.get(seen.tabId).locator('form').evaluate(node => node.action = '/changed')
  await assert.rejects(commit(seen.tabId, shown.previewId), /BROWSER_STALE/)
  assert.equal(dispatched.length, 1)
  seen = await observe('/upload')
  shown = await preview(seen)
  const file = { fieldId: 'field-3', name: '资料.txt', base64: Buffer.from('fictional-file').toString('base64') }
  await assert.rejects(commit(seen.tabId, shown.previewId, { file: { ...file, name: '../secret.txt' } }), /BROWSER_ARGUMENT/)
  shown = await preview(seen)
  assert.equal((await commit(seen.tabId, shown.previewId, { file })).status, 'verified')
  const uploaded = dispatched.find(item => item.path === '/received-file')
  assert.match(uploaded.headers['content-type'], /^multipart\/form-data; boundary=/)
  assert.match(uploaded.body, /filename="资料.txt"/)
  assert.match(uploaded.body, /fictional-file/)
  for (const [path, status] of [['/failure', 'uncertain'], ['/cross-redirect', 'uncertain'], ['/same-redirect', 'submitted'], ['/replay-redirect', 'uncertain']]) {
    seen = await observe(path)
    shown = await preview(seen)
    assert.equal((await commit(seen.tabId, shown.previewId)).status, status)
    await assert.rejects(commit(seen.tabId, shown.previewId), /BROWSER_STALE/)
  }
  assert.deepEqual(outside, [])
  assert.deepEqual(repeated, [])
  assert.equal(dispatched.length, 6)
  console.log('FORM_OK: reviewed values and document, response evidence, changed form, sensitive form, one-shot failure and redirects')
} finally {
  await engine.close()
  await rm(profile, { recursive: true, force: true })
  mock.restoreAll()
  syncBuiltinESMExports()
}
