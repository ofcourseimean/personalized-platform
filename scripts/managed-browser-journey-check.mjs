// Synthetic HTTPS documents in an ephemeral browser context. No user profile or live site.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { BrowserEngine } from '../apps/desktop/browser-runtime/engine.mjs'
const { chromium } = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('playwright-core')
const origin = 'https://course.example.com'
const browser = await chromium.launch({ headless: true, chromiumSandbox: true,
  ...(process.env.YIYU_FIXTURE_CHROMIUM ? { executablePath:process.env.YIYU_FIXTURE_CHROMIUM }
    : process.platform === 'win32' ? { channel: 'msedge' } : {}) })
const engine = new BrowserEngine('unused', async () => {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 900, height: 600 } })
  // No network fallback. These tests exercise BrowserEngine, not DNS or host permissions.
  const route = context.route.bind(context)
  context.route = pattern => route(pattern, async item => {
    const url = new URL(item.request().url())
    if (url.origin !== origin || item.request().method() !== 'GET') return item.abort()
    const body = url.pathname === '/' ? '<form action="/items" method="get"><input type="search" name="q" placeholder="搜索"></form>'
      : url.pathname === '/items' ? `<main aria-busy="true">查询中</main>
        <script>setTimeout(() => {
          const main = document.querySelector('main')
          main.innerHTML = '<a href="/detail" target="_blank">矩阵作业</a><a href="/more">其他课程</a>'
          main.removeAttribute('aria-busy')
        }, 250)</script>`
      : '<main>截止 12月1日 15:00</main><button>删除</button><a href="https://other.example.com/">跨站</a>'
    return item.fulfill({ contentType: 'text/html; charset=utf-8', body })
  })
  return context
})
try {
  await engine.configure({ sites: [origin], interactions: [origin] })
  const [first] = await engine.request({ kind: 'ensure', origin })
  const observe = tabId => engine.request({ kind: 'observe', tabId, origin })
  let current = await observe(first.tabId)
  const step = async (name, query) => {
    const control = current.controls.find(c => c.name === name)
    assert.ok(control, 'Missing ' + name)
    const request = { kind: 'act', tabId: current.tabId, origin,
      interaction: { observationId: current.observationId, elementId: control.id, operation: control.operation, query } }
    const receipt = await engine.request(request)
    const closedPopup = name === "返回上一页" && current.tabId !== first.tabId
    await assert.rejects(engine.request(request), closedPopup ? /BROWSER_TAB_CHANGED/ : /BROWSER_STALE/)
    current = await observe(receipt.nextTabId ?? current.tabId)
    assert.equal(current.loading, false)
  }
  await step('搜索', '矩阵')
  assert.equal(current.url, origin + '/items')
  await step('矩阵作业')
  assert.notEqual(current.tabId, first.tabId)
  assert.match(current.text, /截止/)
  assert.ok(!current.controls.some(c => /删除|跨站/.test(c.name)))
  await step('返回上一页')
  assert.equal(current.tabId, first.tabId)
  await step('其他课程')
  await step('返回上一页')
  assert.equal(current.url, origin + '/items')
  assert.match(current.text, /矩阵作业/)
  console.log('JOURNEY_OK: search, async list, popup, return, detail, return, stale refs')
} finally {
  await engine.close()
  await browser.close()
}
