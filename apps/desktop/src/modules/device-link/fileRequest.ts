import type { NativeFileEntry } from './authorizedFiles'

export function isExactFileName(name: string, query: string) {
  const lower = name.toLowerCase()
  const wanted = query.trim().toLowerCase()
  return lower === wanted || lower.replace(/\.[^.]+$/u, '') === wanted
}

// Paired devices exchange names, never a drive, absolute path or traversal.
export function parseFileRequest(goal: string) {
  const parts = goal.trim().split('/').map(part => part.trim())
  if (parts.length > 2 || parts.some(part => !part || part === '.' || part === '..' || /[\\:*?"<>|\p{C}]/u.test(part))) return
  return { query: parts.at(-1)!, folder: parts.length === 2 ? parts[0] : undefined }
}

export function bestMatches(files: NativeFileEntry[], query: string) {
  const exact = files.filter(file => isExactFileName(file.name, query))
  return exact.length ? exact : files
}

// Show only as much directory context as needed to tell identical names apart.
export function choiceDirectory(entry: NativeFileEntry, hits: NativeFileEntry[]) {
  const parent = (file: NativeFileEntry) => file.path.split(/[/\\]/u).slice(0, -1)
  const parts = parent(entry)
  const others = hits.filter(hit => hit !== entry && hit.name === entry.name).map(parent)
  for (let depth = 1; depth <= parts.length; depth++) {
    const detail = parts.slice(-depth).join('/')
    if (!others.some(other => other.slice(-depth).join('/') === detail)) return detail.slice(-300)
  }
  return parts.join('/').slice(-300)
}
