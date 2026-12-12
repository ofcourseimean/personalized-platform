import { browserOrigin } from '../../domain/browser'
import { normalizeSiteName } from './siteDirectory'

const urlToken = /https?:\/\/[^\s，。；;"'\\<>）)！？]+/giu
const hostToken = /(?<![a-z0-9.@-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?![a-z0-9.@-])/giu
const documentName = /\.(?:pdf|txt|docx|pptx|xlsx|csv|md)$/iu

export function explicitBrowserTargets(message: string) {
  const found = new Map<string, number>()
  const pages = new Map<string, string>()
  const multipleEntries = new Set<string>()
  const spans: [number, number][] = []
  let invalid = false
  const add = (origin: string, index: number) => {
    const offset = normalizeSiteName(message.slice(0, index)).length
    found.set(origin, Math.min(found.get(origin) ?? offset, offset))
  }
  for (const match of message.matchAll(urlToken)) {
    spans.push([match.index, match.index + match[0].length])
    try {
      const url = new URL(match[0].replace(/[.,!?]+$/u,''))
      if (url.protocol !== 'https:' || url.username || url.password || url.port) invalid = true
      else {
        const origin = browserOrigin(url.origin)
        add(origin, match.index)
        if (!pages.has(origin)) pages.set(origin, url.href)
        else if (pages.get(origin) !== url.href) multipleEntries.add(origin)
      }
    } catch { invalid = true }
  }
  const bare = message.replace(urlToken, value => ' '.repeat(value.length))
  for (const match of bare.matchAll(hostToken)) {
    if (documentName.test(match[0])) continue
    spans.push([match.index, match.index + match[0].length])
    try { add(browserOrigin(`https://${match[0]}`), match.index) } catch { invalid = true }
  }
  // Preserve mention offsets after normalization so labels and explicit URLs can
  // be put in the user's order without interpreting labels inside a URL.
  let namesOnly = ''
  let cursor = 0
  for (const [start, end] of spans.sort(([left],[right]) => left - right)) {
    namesOnly += message.slice(cursor, start) + '\u0000'.repeat(normalizeSiteName(message.slice(start, end)).length)
    cursor = end
  }
  namesOnly += message.slice(cursor)
  const sites = [...found.entries()].sort((a,b) => a[1] - b[1])
  const paths = new Set([...pages].filter(([,page]) => new URL(page).pathname !== '/').map(([origin]) => origin))
  return { sites:sites.map(([origin]) => origin), positions:found, pages, paths, multipleEntries, invalid, namesOnly }
}
