import { visibleFrame } from './observe.mjs'

// Run only in an explicitly chosen tab. Never serialize HTML, form fields,
// hidden values, URLs, or message bodies. Rows never enter the model view.
export function renderedRows(site) {
  if (self.origin !== site || document.querySelector('input[type=password]')?.getClientRects().length) return []
  const visible = node => node?.getClientRects().length && !node.closest('form[hidden],[hidden],[inert],[aria-hidden=true],template,script,style,[contenteditable]')
    && (node.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? getComputedStyle(node).visibility === 'visible')
  const text = node => visible(node) ? (node.innerText || node.getAttribute('aria-label') || '').replace(/\s+/gu, ' ').trim().slice(0, 180) : ''
  const rows = []
  const selector = 'tr,[role=row],[role=listitem],li,article,[data-unread],[data-mail-id],.mail-item,.mailItem,.mail-row,.item-unread,.unread,.unRead,.gWel-list-item,.nui-list-item'
  const containers = 'tr,[role=row],[role=listitem],li,article,[data-mail-id],.mail-item,.mailItem,.mail-row,.gWel-list-item,.nui-list-item'
  const selected = [...document.querySelectorAll(selector)].slice(0, 1500)
  for (const row of selected) {
    if (rows.length >= 80) break
    if (!visible(row) || row.querySelector('tr,[role=row],[role=listitem],article,li') || row.closest('nav,header,[role=navigation]')) continue
    // An unread badge inside a message row is evidence, not a second message.
    if (!row.matches(containers) && row.parentElement?.closest(containers)) continue
    const cells = [...row.querySelectorAll('td,[role=cell],[role=gridcell],.cell')].filter(visible)
    const field = query => text([...row.querySelectorAll(query)].find(visible))
    const title = field('[data-field=subject],[data-field=title],[class*=subject i],[class*=mailtitle i],.title,.nui-list-item-title,h2,h3,h4')
    const sender = field('[data-field=from],[class*=sender i],.from,[class*=mailfrom i],.nui-list-item-from')
    const stamp = field('time,[data-field=date],[class*=date i],.time')
    const flags = [row, ...row.querySelectorAll('[title],[aria-label],[data-unread],img,[class*=unread i]')]
      .filter(visible).slice(0, 24).map(el => [el.getAttribute('class'),el.getAttribute('aria-label'),el.getAttribute('title'),el.getAttribute('alt'),el.matches('[data-unread=true],[data-unread="1"]')?'unread':''].join(' ')).join(' ')
    const unread = !row.matches('[data-unread=false],[data-unread="0"]') &&
      (row.matches('[data-unread=true],[data-unread="1"]') || /(?:^|[\s_-])unread(?:\b|[ _-])|未读(?:邮件)?(?:\s|$)/iu.test(flags) || cells.some(cell => /^(?:未读|unread)$/iu.test(text(cell))))
    const values = cells.map(text).filter(s => s && !/^(?:未读|已读|unread|read)$/iu.test(s))
    if (!title && !sender && values.length < 2 && !unread) continue
    if (row.querySelector('th,[role=columnheader]') || row.matches('[role=columnheader]')) continue
    const excerpt = (values.length ? values.slice(0, 4).join(' · ') : text(row)).slice(0, 230)
    if ((!title && !sender && excerpt.length < 3) || /^(?:未读邮件|收件箱|\d+\s*封未读)/u.test(excerpt)) continue
    const box = row.getBoundingClientRect()
    rows.push({ title, sender, stamp, excerpt: title ? '' : excerpt, unread, top: box.top, left: box.left })
  }
  return rows.sort((a,b) => a.top - b.top || a.left - b.left)
    .map(({top: _top, left: _left, ...item}) => item)
}

export async function readRows(engine, request) {
  const { origin, tabId, observationId } = request
  const tab = engine.pages.get(tabId), observed = engine.observations.get(tabId)
  const valid = () => engine.mode === 'background' && engine.taskSite === origin && engine.sites.includes(origin)
    && tab && !tab.isClosed() && new URL(tab.url()).origin === origin && observed?.url === tab.url()
    && observed.observationId === observationId && !observed.value.loading && (!observed.value.loginState || observed.value.loginState === 'continued')
    && Date.now() - observed.created < 30000
  if (!valid()) throw Error('BROWSER_STALE')
  const rows = []
  for (const frame of tab.frames().slice(0,8)) {
    if (new URL(frame.url() || 'about:blank').origin !== origin || !await visibleFrame(frame, origin)) continue
    rows.push(...await frame.evaluate(renderedRows, origin))
  }
  if (!valid()) throw Error('BROWSER_STALE')
  return { rows: rows.slice(0, 36) }
}
