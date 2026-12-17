import { visibleFrame } from './observe.mjs'

// Run only in an explicitly chosen tab. Never serialize HTML, form fields,
// hidden values, URLs, or message bodies. Rows never enter the model view.
export function renderedRows(site) {
  if (self.origin !== site || document.querySelector('input[type=password]')?.getClientRects().length) return []
  const visible = node => node?.getClientRects().length && !node.closest('form[hidden],[hidden],[inert],[aria-hidden=true],template,script,style,[contenteditable]')
    && (node.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? getComputedStyle(node).visibility === 'visible')
  const text = node => visible(node) ? (node.innerText || node.getAttribute('aria-label') || '').replace(/\s+/gu, ' ').trim().slice(0, 180) : ''
  const rows = []
  const folderNames = [...document.querySelectorAll('h1,h2,[role=heading],[aria-current=page],[aria-selected=true],nav .active,.folder.selected,.folder.active')]
    .filter(visible).map(text).map(s => s.replace(/[()（）\s\d]/gu, ''))
  const folder = folderNames.some(s => /^(?:已发送|已发邮件|发件箱|草稿箱|垃圾邮件|已删除|sent|drafts|trash|spam)$/iu.test(s))
    ? 'other' : folderNames.some(s => /^(?:收件箱|inbox)$/iu.test(s)) ? 'inbox' : undefined
  const selector = 'tr,[role=row],[role=listitem],li,article,[data-unread],[data-mail-id],.mail-item,.mailItem,.mail-row,.item-unread,.unread,.unRead,.gWel-list-item,.nui-list-item'
  const containers = 'tr,[role=row],[role=listitem],li,article,[data-mail-id],.mail-item,.mailItem,.mail-row,.gWel-list-item,.nui-list-item'
  // A generic grid can describe mail fields through its visible column headers.
  // Don't assume fixed positions or pass the remaining cells as message text.
  const headers = new Map()
  const column = (row, cells, pattern) => {
    const grid = row.closest('table,[role=grid],[role=table]')
    if (!grid) return ''
    if (!headers.has(grid)) {
      const heading = grid.querySelector('th,[role=columnheader]')?.closest('tr,[role=row]')
      headers.set(grid, heading ? [...heading.querySelectorAll('th,td,[role=columnheader],[role=cell],[role=gridcell]')].filter(visible).map(text) : [])
    }
    const labels = headers.get(grid)
    return labels.length === cells.length ? text(cells[labels.findIndex(label => pattern.test(label))]) : ''
  }
  const selected = [...document.querySelectorAll(selector)].slice(0, 1500)
  for (const row of selected) {
    if (rows.length >= 80) break
    if (!visible(row) || row.querySelector('tr,[role=row],[role=listitem],article,li,th,[role=columnheader]') ||
      row.closest('nav,header,[role=navigation],[role=menu],[role=menuitem],[role=tree],[role=tablist],[role=columnheader]')) continue
    // An unread badge inside a message row is evidence, not a second message.
    if (!row.matches(containers) && row.parentElement?.closest(containers)) continue
    const cells = [...row.querySelectorAll('td,[role=cell],[role=gridcell],.cell')].filter(visible)
    const field = query => text([...row.querySelectorAll(query)].find(visible))
    // Prefer the subject leaf over wrappers that also render body previews.
    const subject = field('[data-field=subject],.subject') || field('[class*=subject i]:not(:has(.summary,.snippet,.preview)),[class*=mailtitle i]') || column(row, cells, /^(?:邮件主题|主题|subject)$/iu)
    const title = subject || field('[data-field=title],.title,.nui-list-item-title,h2,h3,h4')
    const sender = field('[data-field=from],[data-field=sender],[class*=sender i],.from,.fromto,[class*=mailfrom i],.nui-list-item-from') ||
      column(row, cells, /^(?:发件人|寄件人|from|sender)$/iu)
    const time = [...row.querySelectorAll('time,[data-field=date],[data-field=received],[class*=date i],.time,.nui-list-item-time,.mailTime')].find(visible)
    const detail = time?.getAttribute('datetime') || time?.getAttribute('title') || ''
    const stamp = (/^20\d\d[-./年]\d{1,2}[-./月]\d{1,2}日?(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/u.test(detail) ? detail : text(time)) ||
      column(row, cells, /^(?:收件时间|接收时间|收到时间|日期|时间|date|received|time)$/iu)
    // An unread badge alone identifies neither a message nor a list item.
    const mail = Boolean(sender || subject || title && row.matches('[data-mail-id],.mail-item,.mailItem,.mail-row'))
    if (!mail && row.closest('aside,[role=complementary]')) continue
    const status = cells.map(text)
    const knownRead = row.matches('[data-unread=false],[data-unread="0"]') || status.some(value => /^(?:已读|read)$/iu.test(value))
    const markers = [row, ...row.querySelectorAll('[title],[aria-label],[data-unread],img,[class*=unread i]')]
    const unread = !knownRead && (status.some(value => /^(?:未读|unread)$/iu.test(value)) ||
      markers.filter(visible).slice(0, 24).some(el => {
        if (el !== row && el.closest('button,[role=button],[role=menuitem]')) return false
        return el.matches('[data-unread=true],[data-unread="1"]') ||
          /(?:^|[\s_-])unread(?:$|[\s_-])/iu.test(el.getAttribute('class') || '') ||
          ['aria-label','title','alt'].some(attr => /^(?:未读(?:邮件)?|unread)$/iu.test(el.getAttribute(attr)?.trim() || ''))
      }))
    const values = status.filter(s => s && !/^(?:未读|已读|unread|read)$/iu.test(s))
    if (!title && !sender && values.length < 2) continue
    const excerpt = title || sender ? '' : values.slice(0, 4).join(' · ').slice(0, 230)
    if (!title && !sender && excerpt.length < 3) continue
    if (!mail && /^(?:\d+)?(?:未读邮件|收件箱|inbox|unread)(?:\d+)?$/iu.test((title || excerpt).replace(/[\s·()（）]/gu,''))) continue
    const box = row.getBoundingClientRect()
    rows.push({ title, sender, stamp, excerpt, unread, knownRead, mail, folder, top: box.top, left: box.left })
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
