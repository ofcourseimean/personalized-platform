// Exercises the production Chat and VoiceCoordinator with a fictional Android bridge.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
const { chromium } = createRequire(new URL('../../desktop/package.json', import.meta.url))('playwright-core')
const root = fileURLToPath(new URL('../dist/', import.meta.url)).replace(/[/\\]$/, '')
const executablePath = process.env.YIYU_UI_BROWSER_PATH
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'msedge', chromiumSandbox: true }) })
const origin = 'https://mobile-fixture.example'
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()), path = resolve(root, '.' + url.pathname)
    if (url.origin !== origin || !path.startsWith(root + sep)) return route.abort()
    const contentType = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' }[extname(path)]
    try { return await route.fulfill({ contentType, body: await readFile(path) }) } catch { return route.abort() }
  })
  await page.addInitScript(() => {
    const fixture = window.fixture = { calls: [], plans: [], history: [], personal: true, receipt: '' }
    const voice = (phase, transcript) => dispatchEvent(new CustomEvent('yiyu-voice', { detail: { phase, session: 'fixture', note: '', transcript } }))
    window.YiyuMobile = {
      linkCapabilities: () => fixture.personal ? 'assist' : '',
      linkPlan(id, raw) {
        const request = JSON.parse(raw)
        fixture.plans.push(request)
        const mode = request.prompt === '结果呢' ? 'status' : /PDF|课表/.test(request.prompt) ? 'phone_task' : 'none'
        queueMicrotask(() => dispatchEvent(new CustomEvent('yiyu-link-plan-result', { detail: { id, success: true, content: JSON.stringify({ mode }) } })))
      },
      openPhoneTaskForTurn(id, goal) { fixture.calls.push(['phone', id, goal]); fixture.receipt = id; return true },
      phoneTaskReceipt(id) { return JSON.stringify(id === fixture.receipt ? { phase: 'completed', text: '合成应用显示 3 个结果。' } : {}) },
      openPhoneTask() {}, voiceReady() {},
      startVoice() { voice('listening'); setTimeout(() => voice('thinking', '本机课表这一页让我瞧瞧'), 0) },
      stopVoice() { fixture.calls.push(['stop']); voice('idle') },
      chatWithContext(id, raw) {
        fixture.history.push(JSON.parse(raw))
        queueMicrotask(() => dispatchEvent(new CustomEvent('yiyu-chat-result', { detail: { id, success: true, content: '普通会话测试回复。' } })))
      },
    }
  })
  await page.goto(origin + '/index.html')
  await page.getByRole('button', { name: '展开功能索引' }).click()
  await page.getByRole('dialog', { name: '功能索引' }).getByRole('button', { name: /和小鱼说话/ }).click()
  await page.getByRole('button', { name: '也可以写下来' }).click()
  const say = async text => {
    await page.getByLabel('给小鱼的话').fill(text)
    await page.getByRole('button', { name: '发送给小鱼', exact: true }).click()
  }
  await say('本机 PDF 目录能帮我瞧瞧')
  await page.getByText('请在手机代办页或系统提醒中选定应用并确认。', { exact: true }).waitFor()
  await say('结果呢')
  await page.getByText('合成应用显示 3 个结果。', { exact: true }).waitFor()
  await say('聊聊今天的天气')
  await page.getByText('普通会话测试回复。', { exact: true }).waitFor()
  const contents = await page.evaluate(() => JSON.stringify(window.fixture.history))
  assert.doesNotMatch(contents, /本机 PDF|合成应用显示/)
  await page.getByRole('button', { name: '普通会话', exact: true }).click()
  await say('结果呢')
  await page.getByText(/这段会话暂无可关联的任务回执/).waitFor()
  await page.getByRole('button', { name: '和小鱼说话', exact: true }).click()
  await page.waitForFunction(() => window.fixture.calls.filter(call => call[0] === 'phone').length === 2)
  const plans = await page.evaluate(() => window.fixture.plans)
  const status = plans.filter(plan => plan.prompt === '结果呢')
  assert.equal(status.length, 2)
  assert.equal(status[0].pending, 'phone')
  assert.equal(status[1].pending, undefined)
  assert.doesNotMatch(JSON.stringify(plans), /合成应用显示/)
  const calls = await page.evaluate(() => window.fixture.calls)
  assert.equal(calls[1][0], 'stop')
  assert.equal(calls[2][2], '本机课表这一页让我瞧瞧')
  assert.notEqual(calls[0][1], calls[2][1])
  console.log('Production phone chat: text, correlated receipt, isolated lanes, and voice handoff verified.')
} finally { await browser.close() }
