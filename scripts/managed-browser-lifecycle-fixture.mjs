// Isolated Chromium exercise with fictional responses and no external requests.
import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { chromium } = require('playwright-core')
const { BrowserEngine } = await import('../apps/desktop/browser-runtime/engine.mjs')
const site = 'https://example.com', other = 'https://example.net'
mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8' }])
syncBuiltinESMExports()
const root = await mkdtemp(join(tmpdir(), 'yiyu-managed-lifecycle-'))
const hits = []
const pages = {
  '/': `<main><h1>虚构列表</h1><img src="/slow.svg" width="10" height="10" alt="">
    <input type="search" aria-label="搜索课程" onkeydown="if(event.key==='Enter') setTimeout(() => document.querySelector('h1').textContent='课程检索证据',650)">
    <a href="/detail">查看详情</a><button onclick="setTimeout(() => window.open('/popup'),500)">查看弹窗</button>
    <button onclick="window.open('${other}/outside')">查看跨站弹窗</button></main>`,
  '/detail': '<main><h1>详情证据</h1></main>',
  '/popup': '<main><h1>同站新窗口证据</h1></main>',
  '/login': '<main><h1>需要登录</h1><input type="password"><a href="/detail">查看详情</a></main>',
  '/post-form': '<main><h1>虚构表单</h1><form method="post" action="/posted"><button>提交</button></form></main>',
  '/posted': '<main><h1>虚构 POST 回执</h1><a href="/detail">查看详情</a></main>',
}
let releaseImage
const heldImage = new Promise(resolve => { releaseImage = resolve })
let imagePending = false
const executablePath = process.env.YIYU_FIXTURE_CHROMIUM
const engine = new BrowserEngine(root, async options => {
  const context = await chromium.launchPersistentContext(root, {
    ...options,
    ...(executablePath ? { channel: undefined, executablePath } : {}),
  })
  const original = context.route.bind(context)
  context.route = (pattern, handler) => original(pattern, route => handler({
    request: () => route.request(), abort: reason => route.abort(reason),
    continue: async () => {
      const request = route.request(), url = new URL(request.url())
      hits.push(`${request.method()} ${url.origin}${url.pathname}`)
      assert.equal(url.origin, site)
      if (url.pathname === '/slow.svg') {
        imagePending = true
        await heldImage
        return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }).catch(() => {})
      }
      return route.fulfill({ status: pages[url.pathname] ? 200 : 404, contentType: 'text/html; charset=utf-8', body: pages[url.pathname] ?? '<p>missing</p>' })
    },
  }))
  return context
})
const run = request => engine.request({ origin: site, ...request })
const read = tabId => run({ kind: 'observe', tabId })
const control = (snapshot, name) => {
  const target = snapshot.controls.find(candidate => candidate.name === name)
  assert.ok(target, name)
  return { observationId: snapshot.observationId, elementId: target.id, operation: target.operation }
}
const click = (snapshot, name, extra) => run({ kind: 'act', tabId: snapshot.tabId, interaction: { ...control(snapshot, name), ...extra } })

try {
  await engine.configure({ sites: [site], interactions: [site] })
  const [{ tabId }] = await run({ kind: 'ensure' })
  let snapshot = await read(tabId)
  const page = engine.pages.get(tabId)
  assert.equal(imagePending, true)
  assert.equal(await page.evaluate(() => document.readyState), 'interactive')
  assert.equal(snapshot.loading, false)
  await click(snapshot, '搜索课程', { query: '虚构' })
  snapshot = await read(tabId)
  assert.match(snapshot.text, /课程检索证据/)
  await click(snapshot, '查看详情')
  const detail = await read(tabId)
  assert.match(detail.text, /详情证据/)
  const back = control(detail, '返回上一页')
  await run({ kind: 'act', tabId, interaction: back })
  await assert.rejects(run({ kind: 'act', tabId, interaction: back }), /BROWSER_STALE/)
  snapshot = await read(tabId)
  assert.match(snapshot.text, /虚构列表/)
  assert.ok(!snapshot.controls.some(candidate => candidate.name === '返回上一页'))
  const popup = await click(snapshot, '查看弹窗')
  assert.notEqual(popup.nextTabId, undefined)
  const popupSnapshot = await read(popup.nextTabId)
  assert.match(popupSnapshot.text, /同站新窗口证据/)
  assert.equal((await click(popupSnapshot, '返回上一页')).nextTabId, tabId)
  assert.deepEqual((await run({ kind: 'tabs' })).map(tab => tab.tabId), [tabId])
  snapshot = await read(tabId)
  await assert.rejects(click(snapshot, '查看跨站弹窗'), /BROWSER_ACTION_UNKNOWN/)
  assert.ok(!hits.some(hit => hit.includes(other)))
  const [loginTab] = await run({ kind: 'ensure', targetUrl: `${site}/login` })
  const login = await read(loginTab.tabId)
  assert.equal(login.loginState, 'managed_login')
  assert.equal(login.controls.length, 0)
  const [postTab] = await run({ kind: 'ensure', targetUrl: `${site}/post-form` })
  const postPage = engine.pages.get(postTab.tabId)
  await postPage.locator('button').click()
  await postPage.waitForURL(`${site}/posted`)
  const posted = await read(postTab.tabId)
  await click(posted, '查看详情')
  assert.ok(!(await read(postTab.tabId)).controls.some(candidate => candidate.name === '返回上一页'))
  assert.deepEqual(hits.filter(hit => hit.startsWith('POST')), [`POST ${site}/posted`])
  console.log('Managed browser lifecycle passed: slow subresource, delayed SPA content and popup, one-time GET return, unsafe source and cross-site popup.')
} finally {
  releaseImage()
  await sleep(50)
  await engine.close()
  await rm(root, { recursive: true, force: true })
  mock.restoreAll()
  syncBuiltinESMExports()
}
