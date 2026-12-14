export { describeElement } from './control-dom.mjs'

// Both browser-side probes receive this selector explicitly since Playwright
// serializes their functions without module scope. Only passive peripheral
// progress indicators can be ignored when there is a separate, visible main.
export const peripheralProgress=':is(aside,header,footer,[role=complementary]) [role=progressbar]:not(:is(main,[role=main],dialog,[role=dialog],form) *):not(:has(*))'

export function pageText(_root, peripheral=peripheralProgress) {
  const body = document.body
  if (!body) return { text: '', visibleText: '', otherText: '', truncated: false, login: false, loading: true }
  const limit = 12000
  const offscreen = { parts: [], size: 0 }, visible = { parts: [], size: 0 }
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const excluded = '[aria-busy=true],script,style,noscript,template,input,textarea,select,[contenteditable],[hidden],[inert],[aria-hidden="true"]'
  const sampled = new WeakMap()
  const render = parent => {
    if (sampled.has(parent)) return sampled.get(parent)
    const style = getComputedStyle(parent)
    let state = null
    if (!parent.closest(excluded) && !['hidden', 'collapse'].includes(style.visibility) && parent.getClientRects().length) {
      const box = parent.getBoundingClientRect()
      let left = Math.max(0, box.left), top = Math.max(0, box.top)
      let right = Math.min(innerWidth, box.right), bottom = Math.min(innerHeight, box.bottom)
      let hidden = false
      for (let node = parent; node; node = node.parentElement) {
        const css = getComputedStyle(node)
        if (css.opacity === '0' || css.contentVisibility === 'hidden') { hidden = true; break }
        if (node === parent || node === body || node === document.documentElement) continue
        const x = css.overflowX && css.overflowX !== 'visible', y = css.overflowY && css.overflowY !== 'visible'
        if (x || y) {
          const clip = node.getBoundingClientRect()
          if (['hidden', 'clip'].includes(css.overflowX) && (clip.width <= 0 || box.right <= clip.left || box.left >= clip.right)
            || ['hidden', 'clip'].includes(css.overflowY) && (clip.height <= 0 || box.bottom <= clip.top || box.top >= clip.bottom)) {
            hidden = true
            break
          }
          if (x) { left = Math.max(left, clip.left); right = Math.min(right, clip.right) }
          if (y) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom) }
        }
      }
      if (!hidden) state = left < right && top < bottom ? visible : offscreen
    }
    sampled.set(parent, state)
    return state
  }
  let node, budget = 0, truncated = false
  // Reserve the text budget for the viewport before adding rendered page text.
  // Reaching the offscreen budget must never stop the control or viewport scan.
  while ((node = walker.nextNode()) && budget++ < 20000) {
    const part = node.parentElement && render(node.parentElement)
    if (!part) continue
    if (part.size >= limit) { truncated = true; continue }
    const text = node.textContent.replace(/\s+/g, ' ').trim()
    if (!text) continue
    const remaining = limit - part.size
    part.parts.push(text.slice(0, remaining))
    part.size += Math.min(text.length, remaining) + 1
    truncated ||= text.length > remaining
  }
  const rendered = item => item.getClientRects().length > 0
    && !item.closest('[hidden],[inert],[aria-hidden="true"]')
    && !['hidden', 'collapse'].includes(getComputedStyle(item).visibility)
  const password = [...document.querySelectorAll('input[type="password"]')].some(rendered)
  const main=body.querySelector('main,[role=main]')
  const busy = [...document.querySelectorAll('[aria-busy="true"]')].some(node=>rendered(node) &&
    (!main || !rendered(main) || !node.matches(peripheral)))
  const visibleText = visible.parts.join('\n'), otherText = offscreen.parts.join('\n')
  const text = [visibleText, otherText].filter(Boolean).join('\n')
  const count = selector => [...body.querySelectorAll(selector)].slice(0,100).filter(node=>render(node)===visible).length
  const visual = password ? undefined : {
    canvases: count('canvas'), dialogs: count('dialog[open],[role=dialog]'),
    tables: count('table,[role=table],[role=grid]'), lists: count('ul,ol,[role=list],[role=listbox]'),
  }
  return { visual, text: text.slice(0, limit), visibleText, otherText, truncated: truncated || budget >= 20000 || text.length > limit, login: password, loading: document.readyState === 'loading' || busy }
}
