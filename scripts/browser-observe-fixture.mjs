// Browser layout regression for production observation/action code on fictional HTTPS pages.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { act } from '../apps/desktop/browser-runtime/actions.mjs'
import { observe, release } from '../apps/desktop/browser-runtime/observe.mjs'

const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url))
const { chromium } = require('playwright-core')
const executablePath = process.env.YIYU_FIXTURE_CHROMIUM
const browser = await chromium.launch({ ...(executablePath ? { executablePath } : { channel: 'msedge', chromiumSandbox: true }), headless: true })
const site = 'https://www.example.com'
const para = '顶部的虚构长页正文，用于检验首屏截断不会占掉控件和当前视口文字。'.repeat(500)
const links = Array.from({ length: 330 }, (_, index) => `<a href="/row-${index}">普通项目 ${index}</a>`).join('')
const html = `<!doctype html><meta charset="utf-8"><style>
  html { scroll-behavior: smooth } body { margin: 0 } a { display: inline-block }
  #above { height: 480px; overflow: hidden } #rows { height: 480px; overflow: hidden }
  #clipped { height: 0; overflow: hidden }
  iframe { width: 180px; height: 60px; border: none } #surface { height: 140px; overflow: auto }
  #inside-spacer { height: 280px } #foot { height: 500px }
</style>
<header id="above"><p>${para}</p></header>
<section id="rows">${links}</section>
<main>
  <p>页面下方的核对结果 538</p><button onclick="this.textContent='核对已刷新'">查看课程核对</button>
  <button hidden>查看隐藏内容</button><div style="opacity: 0"><a href="/hidden">查看透明内容</a></div>
  <div id="clipped"><a href="/hidden">查看裁剪内容</a></div>
  <input type="search" autocomplete="username" aria-label="搜索账号" value="FICTIONAL-ACCOUNT">
  <iframe src="/frame"></iframe><iframe hidden src="/hidden"></iframe>
  <iframe src="https://other.example.com/frame"></iframe><iframe sandbox src="/opaque"></iframe>
  <section id="surface"><p>容器顶部</p><div id="inside-spacer"></div><p>容器下方目标 739</p><button>查看区域内容</button></section>
</main><div id="foot"></div>`
const other = '<button>查看禁止观察内容</button><p>FICTIONAL-FOREIGN</p>'
const page = await browser.newPage({ viewport: { height: 460, width: 780 } })
let snapshot
try {
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    const body = url.origin === site && url.pathname === '/long' ? html : url.origin === site && url.pathname === '/frame' ? '<button>查看同源框架</button><p>同源框架正文 343</p>' : other
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body })
  })
  await page.goto(site + '/long', { waitUntil: 'load' })
  const capture = async () => {
    await release(snapshot)
    snapshot = await observe(page, 1, site, true)
    return snapshot.value
  }
  const control = name => {
    const target = snapshot.value.controls.find(item => item.name === name)
    assert.ok(target, `missing ${name}`)
    return { observationId: snapshot.observationId, elementId: target.id, operation: target.operation }
  }
  let value = await capture()
  assert.equal(value.truncated, true)
  assert.ok(value.controls.length <= 59)
  assert.ok(value.controls.some(item => item.name === '查看课程核对'), 'semantic control after 330 links')
  assert.doesNotMatch(value.text, /页面下方的核对结果 538/)
  assert.equal(value.controls.some(item => item.name === '向上滚动一屏'), false)
  await assert.rejects(act(page, snapshot, { ...control('向下滚动一屏'), query: 'arbitrary' }), /BROWSER_ARGUMENT/)
  for (let step = 0; step < 3 && !value.text.startsWith('页面下方的核对结果 538'); step++) {
    await act(page, snapshot, control('向下滚动一屏'))
    const staleReference = control('向下滚动一屏')
    value = await capture()
    await assert.rejects(act(page, snapshot, staleReference), /BROWSER_STALE/)
    if (value.text.indexOf('页面下方的核对结果 538') >= 0 && value.text.indexOf('页面下方的核对结果 538') < 6000) break
  }
  assert.match(value.text, /页面下方的核对结果 538/)
  assert.match(value.text, /同源框架正文 343/)
  assert.doesNotMatch(value.text, /FICTIONAL-ACCOUNT|FICTIONAL-FOREIGN|查看裁剪内容/)
  assert.ok(value.controls.some(item => item.name === '查看同源框架'))
  assert.equal(value.controls.some(item => /隐藏内容|透明内容|裁剪内容|禁止观察内容|搜索账号/.test(item.name)), false)
  await act(page, snapshot, control('查看课程核对'))
  assert.equal(await page.locator('main button').first().textContent(), '核对已刷新')
  await capture()
  const outer = await page.evaluate(() => scrollY)
  const inner = () => page.locator('#surface').evaluate(node => node.scrollTop)
  assert.doesNotMatch(snapshot.value.text, /容器下方目标 739/)
  const scrollRegion = control('向下滚动一屏（区域 1）')
  for (let step = 0; step < 4 && snapshot.value.controls.some(item => item.name === '向下滚动一屏（区域 1）'); step++) {
    await act(page, snapshot, control('向下滚动一屏（区域 1）'))
    await capture()
  }
  assert.equal(await page.evaluate(() => scrollY), outer)
  assert.ok(await inner() > 220)
  assert.match(snapshot.value.text, /容器下方目标 739/)
  assert.equal(snapshot.value.controls.some(item => item.name === '向下滚动一屏（区域 1）'), false)
  await assert.rejects(act(page, snapshot, scrollRegion), /BROWSER_STALE/)
  const beforeUp = await inner()
  await act(page, snapshot, control('向上滚动一屏（区域 1）'))
  assert.ok(await inner() < beforeUp)
  await capture()
  const staleFrame = control('查看同源框架')
  await page.locator('iframe').first().evaluate(node => { node.hidden = true })
  await assert.rejects(act(page, snapshot, staleFrame), /BROWSER_STALE/)
  const staleRegion = control('向下滚动一屏（区域 1）')
  await page.locator('#surface').evaluate(node => node.replaceWith(node.cloneNode(true)))
  await assert.rejects(act(page, snapshot, staleRegion), /BROWSER_STALE/)
  await capture()
  await act(page, snapshot, control('向上滚动一屏'))
  assert.ok(await page.evaluate(() => scrollY) < outer)
  await page.setContent('<aside><button>查看列表</button><li tabindex="0">59 收件箱</li></aside><main><canvas></canvas><canvas hidden></canvas><table><tr><td>测试</td></tr></table></main>')
  await capture()
  assert.equal(snapshot.value.controls.find(c=>c.name==='查看列表')?.region, 'sidebar')
  assert.equal(snapshot.value.controls.find(c=>c.name==='59 收件箱')?.operation, 'invoke')
  assert.equal(snapshot.value.controls.find(c=>c.name==='查看列表')?.cell, 1)
  assert.deepEqual(snapshot.value.visual, {canvases:1, dialogs:0, tables:1, lists:0})
  console.log('Observation and scroll fixture passed on isolated Chromium.')
} finally {
  await release(snapshot)
  await browser.close()
}
