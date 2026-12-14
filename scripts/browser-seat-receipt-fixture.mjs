import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { matchesSelection } from '../apps/desktop/browser-runtime/seat-confirmation.mjs'
import { inspectReservations } from '../apps/desktop/browser-runtime/seat-receipt.mjs'
import { centerSample } from './seat-center-sample.mjs'
const {chromium}=createRequire(new URL('../apps/desktop/package.json',import.meta.url))('playwright-core')
const target={site:'https://seat.lib.tsinghua.edu.cn',venue:'文科图书馆',day:'2026-12-15',time:'08:00–22:00',code:'F1C012',floor:1,zone:'C'}
const popup='× 预约确认 预约座位：文科图书馆 - C区 - F1C012号座位 23 取消 确定'
assert(matchesSelection(popup,target))
for(const text of [popup.replace('F1','F2'),popup.replace('文科','法律'),popup.replace('C区','B区'),
  popup.replace('23','0'),popup+' 2026-12-14',popup+' 支付',popup+' F1C013',popup.replace('确认','取消')]){
  assert(!matchesSelection(text,target),text)
}
assert(matchesSelection('预约确认 2026-12-15 08:00 - 22:00 文科图书馆 - C区 - F1C012号座位 确定',target))
const browser=await chromium.launch({executablePath:process.env.YIYU_UI_BROWSER_PATH,channel:process.env.YIYU_UI_BROWSER_PATH?undefined:'msedge'})
try {
  const page=await browser.newPage({serviceWorkers:'block'})
  await page.route('**/*',r=>r.fulfill({body:'<body></body>',contentType:'text/html'}))
  await page.goto(target.site+'/user/index/index/from/index')
  const pick={...target,floor:2,code:'F2C076',time:'10:56–22:00'}
  for(const [mode,outcome] of Object.entries({success:'matched',wrong:'absent',otherDay:'absent',otherTime:'absent',
    otherVenue:'absent',cancelled:'absent',uncertain:'status',duplicate:'ambiguous',hidden:'absent'})){
    await page.setContent(centerSample(target.day,mode))
    assert.equal(await page.evaluate(inspectReservations,pick),outcome,mode)
  }
  await page.setContent(centerSample(target.day).replaceAll('二层','一层').replaceAll('F2C076','F1C012').replaceAll('10:56:08','08:00:00'))
  assert.equal(await page.evaluate(inspectReservations,target),'matched')
  await page.setContent('<p>预约成功 文科图书馆-一层-C区:F1C012 已预约</p>')
  assert.equal(await page.evaluate(inspectReservations,target),'missing')
  console.log('SEAT_CENTER_OK')
}finally{await browser.close()}
