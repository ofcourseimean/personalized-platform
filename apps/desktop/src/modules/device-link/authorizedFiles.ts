import { invoke } from '@tauri-apps/api/core'
import { FILE_CHUNK, FILE_LIMIT } from '@yiyu/sync'
import { useLibraryStore } from '../../state/useLibraryStore'

export interface NativeFileEntry {
  path: string
  name: string
  isDirectory: boolean
  size: number
  modified?: string
}

function guessMime(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  const map: Record<string, string> = {
    pdf: 'application/pdf',
    txt: 'text/plain',
    md: 'text/markdown',
    json: 'application/json',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  }
  return map[ext] || 'application/octet-stream'
}

// Never persist a picker selection or pass it to the model. Native policy
// resolves the last matching rule, so existing deny/ask rules still win.
function transferPolicy(directory?:string) {
  const policy = useLibraryStore.getState().data.companion.computer
  if (!directory) return policy
  const temporary = { capability:'file_read', targetKind:'directory', mode:'allow', target:directory }
  return { ...policy, grants:[temporary,...policy.grants] }
}

export async function readAuthorizedFileAsFile(path: string, name: string, guard: () => void, directory?:string, selected?: NativeFileEntry): Promise<File> {
  const parts: BlobPart[] = []
  let offset = 0
  for (;;) {
    guard()
    const policy = transferPolicy(directory)
    const chunk = await invoke<{ size: number; dataB64: string }>('device_link_read_file_chunk', {
      path,
      offset,
      length: FILE_CHUNK,
      policy,
      selection: selected?.modified ? { path: selected.path, size: selected.size, modified: selected.modified } : null,
    })
    guard()
    if (selected && (chunk.size !== selected.size || (!chunk.dataB64 && offset !== selected.size))) {
      throw Error('文件已变化，请重新查找。')
    }
    if (!chunk.dataB64) break
    const binary = atob(chunk.dataB64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    parts.push(bytes)
    offset += bytes.byteLength
    if (offset > FILE_LIMIT) throw Error('文件超过 64 MiB 传输上限。')
    if (offset >= chunk.size) break
  }
  return new File(parts, name, { type: guessMime(name) })
}

export async function findAuthorizedFiles(query: string, guard: () => void, folder?: string,
  local?: { interactive:boolean; directory?:string }) {
  const policy = useLibraryStore.getState().data.companion.computer
  if (!policy.enabled) throw Error('目标电脑已关闭文件授权，请在 AI 伙伴设置中开启。')
  const grants = policy.grants
    .filter(g => g.capability === 'file_read' && g.mode === 'allow' && g.targetKind === 'directory')
  // A named grant limits the search to that folder. Otherwise the requested
  // directory may be a descendant, so the caller also checks each result.
  const named = folder ? grants.filter(g => [g.alias, g.target.split(/[\\/]/).filter(Boolean).at(-1)]
    .some(name => name?.trim().toLowerCase() === folder.toLowerCase())) : []
  const aliases = named.filter(g => g.alias?.trim().toLowerCase() === folder?.toLowerCase())
  if (policy.profile === 'trusted_workstation' && !local?.directory) {
    guard()
    const result = await invoke<{ entries: NativeFileEntry[]; complete: boolean }>('search_fixed_files', {
      policy, query, folder: folder ?? null, aliases: aliases.map(g => g.target),
    })
    guard()
    if (!Array.isArray(result?.entries) || result.entries.some(entry => !entry.modified || entry.isDirectory))
      throw Error('固定盘搜索返回格式无效。')
    return { hits: result.entries, complete: result.complete === true, trusted: true }
  }
  const roots = new Set((named.length ? named : grants).map(g => g.target))
  let directory = local?.directory
  if (!roots.size && local?.interactive && !directory) {
    guard()
    directory = await invoke<string | null>('choose_transfer_directory') ?? undefined
    guard()
    if (!directory) return { hits:[], complete:false, cancelled:true }
  }
  if (directory) {
    roots.clear()
    roots.add(directory)
  }
  if (!roots.size) throw Error('目标电脑尚未配置允许读取的文件夹范围。')

  const hits: NativeFileEntry[] = []
  const seen = new Set<string>()
  let searched = 0
  let complete = true
  for (const root of roots) {
    guard()
    try {
      const result = await invoke<NativeFileEntry[] | { entries: NativeFileEntry[]; complete: boolean }>('computer_execute', {
        request: { action: 'file_search', params: { path: root, query } },
        policy: transferPolicy(directory),
        confirmed: false,
      })
      const entries = Array.isArray(result) ? result : result?.entries
      if (!Array.isArray(entries)) throw Error('文件搜索返回格式无效。')
      complete &&= !Array.isArray(result) && result.complete === true
      searched++
      for (const entry of entries) {
        if (entry.isDirectory || seen.has(entry.path)) continue
        if (folder && !named.length && !entry.path.toLowerCase().split(/[\\/]/u).slice(0,-1).includes(folder.toLowerCase())) continue
        seen.add(entry.path)
        hits.push(entry)
      }
    } catch {
      // Ignore inaccessible individual root and continue searching other grants.
      complete = false
    }
  }
  guard()
  if (!searched) throw Error('当前无法读取任何已授权目录。请核对目录权限和可用性。')
  return { hits, complete, directory }
}
