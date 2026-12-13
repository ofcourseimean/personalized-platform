const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()

export function searchMatcher(query: string) {
  const needle = normalize(query.slice(0, 200))
  if (!needle) return undefined
  const tokens = needle.split(' ')
  return (title: string, fields: string[], body: string) => {
    const headings = [title, ...fields].map(normalize)
    const haystack = [...headings, normalize(body)].join(' ')
    if (!tokens.every(token => haystack.includes(token))) return undefined
    const score = headings[0] === needle ? 4 : headings.slice(1).includes(needle) ? 3 : headings.some(field => field.startsWith(needle)) ? 2 : headings.some(field => field.includes(needle)) ? 1 : 0
    const summary = [...fields.filter(field => tokens.some(token => normalize(field).includes(token))), body].filter(Boolean).join(' · ')
    const offset = Math.max(0, summary.toLocaleLowerCase().indexOf(tokens[0]) - 25)
    return { score, excerpt: summary.slice(offset, offset + 100).replace(/\s+/g, ' ') }
  }
}
