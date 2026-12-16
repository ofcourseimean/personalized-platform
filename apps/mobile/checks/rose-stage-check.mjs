// Exercises the production Chat and VoiceCoordinator with a fictional Android bridge.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
const { chromium } = createRequire(new URL('../../desktop/package.json', import.meta.url))(
  'playwright-core',
)
const root = fileURLToPath(new URL('../dist/', import.meta.url)).replace(/[/\\]$/, '')
const executablePath = process.env.YIYU_UI_BROWSER_PATH
const browser = await chromium.launch({
  headless: true,
  args: ['--enable-unsafe-swiftshader'],
  ...(executablePath ? { executablePath } : { channel: 'msedge', chromiumSandbox: true }),
})
const origin = 'https://mobile-fixture.example'
try {
  const p = await browser.newPage({ viewport: { width: 400, height: 869 }, hasTouch: true })
  await p.route('**/*', async (route) => {
    const url = new URL(route.request().url()),
      path = resolve(root, '.' + url.pathname)
    if (url.origin !== origin || !path.startsWith(root + sep)) return route.abort()
    const contentType = {
      '.html': 'text/html',
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.png': 'image/png',
      '.wasm': 'application/wasm',
      '.p2lrt': 'application/octet-stream',
    }[extname(path)]
    try {
      return await route.fulfill({ contentType, body: await readFile(path) })
    } catch {
      return route.abort()
    }
  })
  await p.addInitScript(() => {
    localStorage.setItem('yiyu.mobile.appearance', 'rose')
    window.voice = (phase, transcript) =>
      window.dispatchEvent(
        new CustomEvent('yiyu-voice', { detail: { phase, transcript, session: 'sim' } }),
      )
  })
  p.setDefaultTimeout(5000)
  await p.goto(origin + '/index.html')
  await p.waitForSelector('.mobile-app')

  await p.evaluate(() => {
    window.sent = []
    const reply = (event, id, content) =>
      window.dispatchEvent(new CustomEvent(event, { detail: { success: true, id, content } }))
    window.YiyuMobile = {
      chat() {},
      chatConfigured: () => true,
      startVoice() {},
      voiceReply(id, text) {
        window.sent.push(text)
        window.voice('speaking')
      },
      stopVoice() {
        window.voice('idle')
      },
      chatWithContext(id, json) {
        reply('yiyu-chat-result', id, '你好呀')
      },
      linkPlan(id, json) {
        reply(
          'yiyu-link-plan-result',
          id,
          JSON.stringify(
            JSON.parse(json).prompt.includes('聊') ? { mode: 'social', mood: 'joy' } : { mode: 'none' },
          ),
        )
      },
    }
  })
  const say = async (text, n) => {
    await p.evaluate((x) => window.voice('thinking', x), text)
    await p.waitForFunction((count) => window.sent.length === count, n)
  }
  const shown = () => p.locator('dialog.rose[open]').count()
  const back = () => p.evaluate(() => window.dispatchEvent(new Event('yiyu-back', { cancelable: true })))
  await say('小鱼，早上好，帮我查一下天气', 1)
  assert.equal(await shown(), 0)
  await say('小鱼早上好', 2)
  const el = p.locator('canvas[data-pose]')
  await el.waitFor()
  await p.waitForTimeout(700)
  await p.touchscreen.tap(23, 699)
  await p.locator('.rose-sub').waitFor()
  await p.touchscreen.tap(200, 180)
  await p.click('button[aria-label="外观与互动"]')
  await p.getByText('近景', { exact: true }).click()
  await p.waitForTimeout(900)
  assert.ok((await el.getAttribute('data-pose')).split(',')[2] > 1500)
  await p.click('button[aria-label="对话记录与文字"]')
  await p.locator('.rose-sheet .chat-thread').waitFor()
  await back()
  await p.waitForTimeout(160)
  assert.equal(await shown(), 1)
  await say('请帮我算一下二加二', 3)
  await p.locator('dialog.rose').waitFor({ state: 'detached' })
  await say('我有点无聊，想找你聊聊天', 4)
  await el.waitFor()
  const cdp = await p.context().newCDPSession(p)
  const touch = (type, ...touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  await touch('touchStart', { x: 152, y: 330, id: 1 }, { x: 249, y: 330, id: 2 })
  await touch('touchMove', { x: 60, y: 330, id: 1 }, { x: 355, y: 330, id: 2 })
  await touch('touchEnd')
  await p.waitForTimeout(660)
  assert.ok((await el.getAttribute('data-pose')).split(',')[2] > 1570)
  await p.mouse.move(188, 565)
  await p.mouse.down()
  await p.mouse.move(185, 320, { steps: 12 })
  await p.mouse.up()
  await p.locator('.rose-sheet .chat-thread').waitFor()
  await back()
  await p.setViewportSize({ width: 1080, height: 680 })
  await say('小鱼再见', 5)
  await p.waitForTimeout(1050)
  assert.equal(await shown(), 1)
  await p.evaluate(() => window.voice('listening'))
  await p.locator('dialog.rose').waitFor({ state: 'detached' })
  assert.equal(await shown(), 0)
  await p.evaluate(() => window.dispatchEvent(new Event('yiyu-visit')))
  await el.waitFor()
  await p.evaluate(() => window.dispatchEvent(new Event('yiyu-stage-lock')))
  await p.waitForTimeout(200)
  assert.equal(await shown(), 0)
  await p.goto(origin + '/chat.html')
  await p.locator('.phone-chat').waitFor()
  assert.equal(await p.getByText('见见小鱼').count(), 0)
  await p.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null
  })
  await p.goto(origin + '/index.html')
  await p.waitForSelector('.mobile-app')
  await p.evaluate(() => window.dispatchEvent(new Event('yiyu-visit')))
  await p.getByText('动画未能加载，已显示原画。').waitFor()
  assert.ok(await p.locator('.rose-fallback').evaluate((e) => e.complete && e.naturalWidth > 0))
  await back()
  console.log('STAGE_SMOKE_OK gesture/chat/fallback')
} finally {
  await browser.close()
}
