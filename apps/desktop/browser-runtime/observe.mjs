import { randomUUID } from 'node:crypto'
import { describeElement, pageText, peripheralProgress } from './dom.mjs'

const controlLimit = 59 // The engine can add one return control to the bridge's 60-control result.
const textLimit = 12000
const frameLimit = 8

export function safePageUrl(raw, site) {
  const url = new URL(raw)
  if (url.origin !== site || url.protocol !== 'https:') throw new Error('BROWSER_TAB_CHANGED')
  // Session/query/fragment identifiers never enter model results or history.
  return `${url.origin}${url.pathname}`.slice(0, 2048)
}

export async function visibleFrame(frame, site) {
  for (let current = frame; current.parentFrame?.(); current = current.parentFrame()) {
    if (new URL(current.parentFrame().url()).origin !== site) return false
    const owner = await current.frameElement().catch(() => null)
    if (!owner) return false
    try {
      if (!await owner.evaluate(describeElement, { mode: 'frame' }).catch(() => false)) return false
    } finally {
      await owner.dispose().catch(() => {})
    }
  }
  return true
}

export function currentDocument(document, site) {
  return document.evaluate((node, site) => node === window.document.documentElement && self.origin === site, site).catch(() => false)
}

export async function observe(page, tabId, site, allowActions) {
  const startedUrl = page.url()
  const url = safePageUrl(startedUrl, site)
  const observationId = randomUUID(), refs = new Map(), controls = [], links = []
  const texts = [], candidates = [], scrolls = [], owned = new Set()
  let truncated = false, login = false, loading = false, complete = false, mainDocument
  try {
    const title = (await page.title()).slice(0, 200)
    const frames = page.frames()
    for (const frame of frames.slice(0, frameLimit)) {
      const frameUrl = frame.url()
      if (new URL(frameUrl || 'about:blank').origin !== site || !await visibleFrame(frame, site)) continue
      const document = await frame.evaluateHandle(() => window.document.documentElement)
      owned.add(document)
      if (!await currentDocument(document, site)) continue
      if (frame === frames[0]) mainDocument = document
      const result = await document.evaluate(pageText,peripheralProgress)
      texts.push(result)
      login ||= result.login
      truncated ||= result.truncated
      loading ||= result.loading
      if (allowActions && !login) {
        const scan = await document.evaluateHandle(describeElement, { mode: 'scan', site, limit: controlLimit })
        owned.add(scan)
        const metadata = await scan.evaluate(value => value && ({ info: value.info, truncated: value.truncated }))
        if (!metadata) throw new Error('BROWSER_TAB_CHANGED')
        const nodes = await scan.getProperty('nodes')
        owned.add(nodes)
        const handles = await nodes.getProperties()
        for (const handle of handles.values()) owned.add(handle)
        for (const [index, data] of metadata.info.entries()) {
          const handle = handles.get(String(index))?.asElement()
          if (!handle) continue
          const ref = { handle, frame, document, url: frameUrl }
          if (data.directions) scrolls.push({ ...ref, ...data, main: frame === frames[0] })
          else candidates.push({ ...ref, ...data })
        }
        truncated ||= metadata.truncated
      }
      if (frame.url() !== frameUrl || !await currentDocument(document, site) || !await visibleFrame(frame, site)) throw new Error('BROWSER_TAB_CHANGED')
    }
    const content = [...texts.map(text => text.visibleText), ...texts.map(text => text.otherText)].filter(Boolean).join('\n')
    truncated ||= content.length > textLimit
    if (allowActions && !login) {
      const scrollControls = scrollRefs(scrolls)
      candidates.sort((a, b) => a.rank - b.rank)
      for (const ref of candidates.slice(0, controlLimit - scrollControls.length)) {
        const { info } = ref
        const suffix = info.options ? info.options.join('、') : info.format === 'date' ? 'YYYY-MM-DD' : info.format === 'month' ? 'YYYY-MM' : typeof info.checked === 'boolean' ? (info.checked ? '已选' : '未选') : ''
        add(ref, suffix ? `${info.name}（${suffix}）` : info.name, info.operation)
        if (info.href && links.length < 40) links.push({ text: info.name, url: safePageUrl(info.href, site) })
      }
      for (const { name, ref } of scrollControls) add(ref, name, 'scroll')
    }
    if (!mainDocument || !await currentDocument(mainDocument, site) || page.url() !== startedUrl) throw new Error('BROWSER_TAB_CHANGED')
    const visual = login ? undefined : Object.fromEntries(['canvases','dialogs','tables','lists'].map(key =>
      [key,Math.min(100,texts.reduce((n,t)=>n+(t.visual?.[key]??0),0))]))
    const value = { tabId, origin: site, visual, url, title, text: content.slice(0, textLimit), truncated, loading, observationId, controls, links, ...(login ? { loginState: 'managed_login' } : {}) }
    complete = true
    return { value, refs, observationId, url: startedUrl, created: Date.now() }
  } finally {
    const retained = complete ? new Set([...refs.values()].flatMap(ref => [ref.handle, ref.document])) : new Set()
    await Promise.all([...owned].filter(handle => !retained.has(handle)).map(handle => handle.dispose().catch(() => {})))
  }

  function add(ref, name, operation) {
    const id = randomUUID()
    refs.set(id, ref)
    controls.push({ id, name: name.slice(0, 100), operation, ...(ref.region ? {region:ref.region,cell:ref.cell} : {}) })
  }
}

function scrollRefs(scrolls) {
  const page = scrolls.find(item => item.main && item.page)
  const regions = scrolls.filter(item => !item.main || !item.page).sort((a, b) => (b.area ?? 0) - (a.area ?? 0)).slice(0, 3)
  const targets = [...(page ? [{ item: page, suffix: '' }] : []), ...regions.map((item, index) => ({ item, suffix: `（区域 ${index + 1}）` }))]
  return targets.flatMap(({ item, suffix }) => item.directions.map(direction => ({
    name: `向${direction < 0 ? '上' : '下'}滚动一屏${suffix}`,
    ref: { handle: item.handle, frame: item.frame, document: item.document, url: item.url, scroll: { page: item.page, direction } },
  })))
}

export async function release(observation) {
  if (!observation) return
  const owned = new Set()
  for (const ref of observation.refs.values()) {
    if (ref.handle) owned.add(ref.handle)
    if (ref.document) owned.add(ref.document)
  }
  await Promise.all([...owned].map(handle => handle.dispose().catch(() => {})))
}
