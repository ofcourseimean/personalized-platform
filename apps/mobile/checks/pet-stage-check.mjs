// Run after pnpm mobile:build. --widgets refreshes the launcher's two static drawables.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
const { chromium } = createRequire(new URL('../../desktop/package.json', import.meta.url))('playwright-core')
const root = fileURLToPath(new URL('../dist/', import.meta.url))
const resources = new URL('../android/app/src/main/res/drawable-nodpi/', import.meta.url)
const origin = 'https://pet-fixture.example'
const browser = await chromium.launch({ executablePath: process.env.YIYU_UI_BROWSER_PATH, chromiumSandbox: true })
try {
  const page = await browser.newPage({ viewport: { width: 180, height: 360 }, deviceScaleFactor: 2 })
  page.setDefaultTimeout(5000)
  const errors = []
  const widgets = new Map()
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
  await waitFor('standing-idle')
  for (const [pose, name] of [['float', 'standing'], ['perch', 'seated']]) {
    await publish({ pose })
    await waitFor(name + '-idle')
    const png = await canvas.evaluate(element => {
      const { width, height } = element
      const pixels = element.getContext('2d').getImageData(0, 0, width, height).data
      let filled = 0
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] <= 160) continue
        const pixel = (i - 3) / 4
        if (pixel % width === 0 || pixel % width === width - 1 || pixel < width || pixel >= width * (height - 1))
          throw Error('Full-body rendering touches the frame')
        filled++
      }
      if (filled < width * height * .05 || filled > width * height * .8) throw Error('Expected transparent full-body rendering')
      return element.toDataURL()
    })
    widgets.set(name, Buffer.from(png.split(',')[1], 'base64'))
  }
  await publish({ resting: true })
  await waitFor('seated-sleep')
  await publish({ resting: false, motion: true })
  await page.evaluate(() => window.yiyuPetGreeting())
  await waitFor('seated-wave')
  for (const action of ['pet', 'stretch']) {
    await page.evaluate(value => window.yiyuPetAction(value), action)
    await waitFor('seated-' + action)
  }
  await page.evaluate(() => window.yiyuPetAction('lift'))
  await waitFor('standing-stretch')
  await page.evaluate(() => window.yiyuPetContact(true))
  await waitFor('moving-stretch')
  const hint = await page.getByLabel('松手坐下').boundingBox()
  assert.ok(Math.abs(hint.y - 360 * 165 / 256) < 1)
  await page.evaluate(() => { window.yiyuPetAction('sit'); window.yiyuPetContact(false) })
  await waitFor('seated-idle')
  await publish({ pose: 'left-edge' })
  await page.evaluate(() => window.yiyuPetAction('walk'))
  await waitFor('standing-walk')
  await publish({ phase: 'speaking', status: '正在回复' })
  await waitFor('standing-talk')
  for (const [width, height] of [[44, 77], [72, 126], [128, 224], [152, 266]]) {
    await page.setViewportSize({ width, height })
    await page.waitForFunction(h => document.querySelector('canvas').height === h * 2, height)
    const label = await page.getByRole('status').boundingBox()
    assert.ok(label.x >= 0 && label.x + label.width <= width && label.y + label.height < height / 4)
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await publish({ pose: 'bottom-edge' })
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
  if (process.argv.includes('--widgets')) {
    await mkdir(resources, { recursive: true })
    for (const [name, png] of widgets)
      await writeFile(new URL('xiaoyu_' + name + '.png', resources), png)
  }
  console.log('Mobile companion passed widget, seat, gesture, voice, sizing, reduced motion and missing-art fallback checks.')
} finally { await browser.close() }
