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
  // Keep the geometry of simple accessible tables, using only the very
  // same rendered text nodes as the normal scan. Never read input values,
  // hidden text, markup or a second unbounded copy of the document.
  const tables = new Map()
  function captureCell(parent,part,index) {
    const cell = parent.closest('td,th')
    const row = cell?.parentElement
    const table = row?.closest('table')
    if (!table || row.tagName !== 'TR') return
    if (!tables.has(table)) tables.set(table,{part,rows:new Map(),start:index,end:index})
    const group = tables.get(table)
    if (part !== group.part || cell.colSpan !== 1 || cell.rowSpan !== 1 ||
        index !== group.end && index !== group.end+1) group.invalid=true
    group.end=index
    if (!group.rows.has(row)) group.rows.set(row,new Map())
    const cells=group.rows.get(row)
    if (!cells.has(cell)) cells.set(cell,[])
    cells.get(cell).push(part.parts[index])
  }
  function joinRows(part) {
    const replacements=new Map()
    for (const group of tables.values()) {
      if (group.part!==part || group.invalid || group.rows.size<2) continue
      const rows=[...group.rows]
      const first=rows[0][0]
      const width=first.cells.length
      // Data cells must never be interpreted as request labels. Treat
      // only explicit column headings and row headers as anchors.
      if (width<2 || width>24 ||
          ![...first.cells].slice(1).every(c=>c.matches('th,[role=columnheader]')) ||
          !rows.slice(1).every(([row])=>row.cells[0]?.matches('th[scope=row],[role=rowheader]')) ||
          rows.some(([row,cells])=>row.cells.length!==width || cells.size!==width)) continue
      const lines=rows.map(([,cells])=>[...cells.values()].map(parts=>parts.join(' ')).join('\t'))
      replacements.set(group.start,{end:group.end,text:'\n'+lines.join('\n')+'\n'})
    }
    const lines=[]
    for(let i=0;i<part.parts.length;i++){
      const item=replacements.get(i)
      lines.push(item?.text??part.parts[i])
      if(item)i=item.end
    }
    return lines.join('\n')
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
    captureCell(node.parentElement,part,part.parts.length-1)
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
  const visibleText = joinRows(visible), otherText = joinRows(offscreen)
  const text = [visibleText, otherText].filter(Boolean).join('\n')
  const count = selector => [...body.querySelectorAll(selector)].slice(0,100).filter(node=>render(node)===visible).length
  const visual = password ? undefined : {
    canvases: count('canvas'), dialogs: count('dialog[open],[role=dialog]'),
    tables: count('table,[role=table],[role=grid]'), lists: count('ul,ol,[role=list],[role=listbox]'),
  }
  return { visual, text: text.slice(0, limit), visibleText, otherText, truncated: truncated || budget >= 20000 || text.length > limit, login: password, loading: document.readyState === 'loading' || busy }
}
