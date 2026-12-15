export interface LinkNotice { id: number; source: string; title: string; body: string }

const stay = 4600
const collapse = 300
const swap = 215
const cadence = 280

function label(className: string, value: string) {
  const el = document.createElement('span')
  el.className = className
  el.textContent = value.replace(/[\r\n\t]+/g, ' ').trim()
  return el
}

function content(notice: LinkNotice, count: number) {
  const row = document.createElement('div')
  row.className = 'message'
  row.dataset.kind = notice.source === '跨端快传' ? 'file' : notice.source === '微信' ? 'wechat' : 'chat'
  const icon = label('icon', '')
  icon.setAttribute('aria-hidden', 'true')
  const lines = label('lines', '')
  const headline = label('headline', '')
  headline.append(label('title', notice.title), label('source', notice.source))
  const preview = label('preview', notice.body)
  lines.append(headline, preview)
  const timer = label('timer', count > 99 ? '99+' : count > 1 ? String(count) : '')
  timer.setAttribute('aria-label', count + ' 条提醒')
  row.append(icon, lines, timer)
  return { row, lines, preview }
}

// A burst keeps the newest preview. Only render once per transition, never
// queue up a series of animations or delay the first message in a group.
export function createPresenter(root: HTMLElement, hide: (id: number) => void) {
  let latest: LinkNotice | undefined
  let rendered: number | undefined
  let count = 0
  let closing = 0, closed = 0, retire = 0, enter = 0, cooldown = 0
  root.style.setProperty('--stay', stay + 'ms')

  function dismiss() {
    clearTimeout(closing)
    clearTimeout(closed)
    clearTimeout(retire)
    clearTimeout(cooldown)
    cancelAnimationFrame(enter)
    root.removeAttribute('data-open')
    root.removeAttribute('data-long')
    root.style.removeProperty('--island-width')
    root.replaceChildren()
    if (latest) hide(latest.id)
    latest = undefined
    rendered = undefined
    count = enter = cooldown = 0
  }

  function render() {
    if (!latest || rendered === latest.id) return
    rendered = latest.id
    const previous = root.lastElementChild
    const { row, lines, preview } = content(latest, count)
    if (previous && root.hasAttribute('data-open')) {
      previous.classList.add('leaving')
      previous.setAttribute('aria-hidden', 'true')
      root.replaceChildren(previous, row)
      retire = window.setTimeout(() => previous.remove(), swap)
    } else {
      root.replaceChildren(row)
    }

    // Measure in CSS pixels before clipping, including the active fallback
    // font for CJK and emoji. Keep the native window and its center fixed.
    row.classList.add('measure')
    const width = Math.min(404, Math.max(264, lines.offsetWidth + 140))
    const available = Math.min(width, window.innerWidth - 32) - 132
    const twoLines = preview.offsetWidth > available
    row.classList.remove('measure')
    root.style.setProperty('--island-width', width + 'px')
    root.toggleAttribute('data-long', twoLines)
    root.dataset.open = 'true'
    cooldown = window.setTimeout(() => {
      cooldown = 0
      render()
    }, cadence)
  }

  function show(notice: LinkNotice) {
    if (latest?.id === notice.id) return
    clearTimeout(closing)
    clearTimeout(closed)
    latest = notice
    count++
    // The native channel may deliver an entire batch in a single frame,
    // including while the island is already open. Paint only its last item.
    if (!cooldown && !enter) enter = requestAnimationFrame(() => { enter = 0; render() })
    closing = window.setTimeout(() => {
      cancelAnimationFrame(enter)
      enter = 0
      root.removeAttribute('data-open')
      closed = window.setTimeout(dismiss, collapse)
    }, stay)
  }

  return { show, dismiss }
}
