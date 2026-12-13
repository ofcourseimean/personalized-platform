// Run after pnpm mobile:build.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
const { chromium } = createRequire(new URL('../../desktop/package.json', import.meta.url))('playwright-core')
const root = fileURLToPath(new URL('../dist/', import.meta.url))
const origin = 'https://pet-fixture.example'
const browser = await chromium.launch({ executablePath: process.env.YIYU_UI_BROWSER_PATH, chromiumSandbox: true })
try {
  const page = await browser.newPage({ viewport: { width: 180, height: 360 }, deviceScaleFactor: 2 })
  page.setDefaultTimeout(5000)
  const errors = []
  let blockArt = false
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()), file = resolve(root, '.' + url.pathname)
    if (url.origin !== origin || !file.startsWith(resolve(root) + sep)) return route.abort()
    const contentType = {
      '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
      '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.avif': 'image/avif',
    }[extname(file)]
    if (blockArt && contentType?.startsWith('image/')) return route.abort()
    try { return await route.fulfill({ contentType, body: await readFile(file) }) } catch { return route.abort() }
  })
  await page.goto(origin + '/pet.html')
  const canvas = page.locator('canvas')
  const state = { style: 'figurine', motion: false, resting: false, visible: true, phase: 'idle', pose: 'float' }
  const publish = async changes => {
    Object.assign(state, changes)
    await page.evaluate(value => window.yiyuPetState(value), state)
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  }
  const waitFor = label => page.locator('canvas[data-frame="' + label + '"]').waitFor()
  await page.waitForFunction(() => typeof window.yiyuPetState === 'function')
  await publish({})
  await waitFor(0)
  const standing = await canvas.evaluate(element => element.toDataURL())
  await publish({ pose: 'perch' })
  await waitFor(5)
  assert.notEqual(await canvas.evaluate(element => element.toDataURL()), standing)
  await publish({ resting: true })
  await waitFor(6)
  await publish({ resting: false, motion: true, phase: 'speaking' })
  await waitFor(7)
  await publish({ pose: 'float', phase: 'idle' })
  await page.evaluate(() => window.yiyuPetGreeting())
  await waitFor(4)
  await page.evaluate(() => { window.yiyuPetAction('lift'); window.yiyuPetContact(true) })
  const hint = await page.getByLabel('松手坐下').boundingBox()
  assert.ok(Math.abs(hint.y - 360 * 165 / 256) < 1)
  await page.evaluate(() => { window.yiyuPetAction('sit'); window.yiyuPetContact(false) })
  await publish({ motion: false, phase: 'listening', status: '正在听' })
  await waitFor(2)
  for (const [width, height] of [[44, 77], [72, 126], [128, 224], [152, 266]]) {
    await page.setViewportSize({ width, height })
    const bounds = await canvas.boundingBox()
    assert.ok(bounds.width > 0 && bounds.height > 0 && bounds.width <= width && bounds.height <= height, JSON.stringify({bounds, width, height}))
    const label = await page.getByRole('status').boundingBox()
    assert.ok(label.x >= 0 && label.x + label.width <= width && label.y + label.height <= height)
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await publish({ pose: 'bottom-edge', motion: true, phase: 'speaking' })
  await waitFor(5)
  const png = await canvas.evaluate(element => element.toDataURL())
  await page.waitForTimeout(250)
  assert.equal(await canvas.evaluate(element => element.toDataURL()), png)
  await publish({ visible: false })
  assert.equal(await canvas.count(), 0)
  blockArt = true
  await page.reload()
  await page.getByRole('img', { name: /已切换到轻墨/ }).waitFor()
  await publish({ phase: 'listening', status: '正在听', visible: true })
  assert.equal(await page.getByRole('status').textContent(), '正在听')
  assert.equal(await canvas.count(), 0)
  assert.deepEqual(errors, [])
  console.log('Mobile companion passed atlas, seat, gesture, voice, sizing, reduced motion and missing-art fallback checks.')
} finally { await browser.close() }
