// Offline Chromium smoke test. Use the production observation, action and
// local evidence code against a site with no adapter or network access.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { observe, release } from '../apps/desktop/browser-runtime/observe.mjs'
import { act } from '../apps/desktop/browser-runtime/actions.mjs'
import { fieldView, requestSpans, resolveField } from '../apps/desktop/src/modules/browser-connection/pageStructure.ts'
const { chromium } = createRequire(new URL('../apps/desktop/package.json',import.meta.url))('playwright-core')
const browser = await chromium.launch({executablePath:process.env.YIYU_UI_BROWSER_PATH})
try {
  const origin='https://greenhouse.example'
  const goal='查看温室北区的灌溉周期'
  const page=await browser.newPage()
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==origin)return route.abort()
    const body=url.pathname==='/'?'<a href="/storage">仓库</a><a href="/house">温室</a>':
      '<table><tr><th>位置</th><th>灌溉周期</th></tr><tr><th scope="row">北区</th><td>每四天</td></tr><tr><th scope="row">南区</th><td>每七天</td></tr></table>'
    return route.fulfill({contentType:'text/html; charset=utf-8',body})
  })
  await page.goto(origin)
  const initial=await observe(page,1,origin,true)
  const links=initial.value.controls.filter(c=>c.operation==='navigate' && requestSpans(c.name,goal).length)
  assert.equal(links.length,1)
  await act(page,initial,{observationId:initial.observationId,operation:'navigate',elementId:links[0].id})
  await release(initial)
  assert.equal(page.url(),origin+'/house')
  async function read(){
    const snapshot=await observe(page,1,origin,true)
    await release(snapshot)
    const view=fieldView(snapshot.value.text,goal)
    assert.equal(view.length,1)
    assert.doesNotMatch(JSON.stringify(view),/北区|南区|每四天|每七天/)
    return resolveField(snapshot.value.text,goal,view[0].fieldId,'灌溉周期')
  }
  const before=await read()
  assert.equal(before.display,'北区 · 灌溉周期：每四天')
  assert.deepEqual(await read(),before)
  await page.locator('td').first().evaluate(el=>{el.textContent='每五天'})
  assert.notDeepEqual(await read(),before)
  console.log('BROWSER_FIELD_FIXTURE_OK')
} finally {await browser.close()}
