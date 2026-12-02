import type { CompanionComputerSettings } from '../../domain/models'

export type AttachmentDestination = { directory: string; openFile: boolean; openFolder: boolean } | { clarification: string }
const windowsPath = /^(?:[a-z]:[\\/]|\\\\[^?\\][^\\]*\\)/iu
const normalize = (value: string) => value.normalize('NFKC').trim().replaceAll('/', '\\').replace(/\\+$/u, '').toLowerCase()
const folderName = (value: string) => normalize(value).replace(/(?:文件夹|目录)$/u, '').trim()

export function requestedAttachmentDestination(goal: string, computer?: CompanionComputerSettings): AttachmentDestination | undefined {
  const trigger = /(?:下载[^，。；\n]{0,35}?(?:到|至)|(?:保存|放|存)(?:到|进|入|在|至))\s*/u.exec(goal)
  if (!trigger || !/下载/u.test(goal) || /(?:别|不要|无需|不用)\s*(?:下载|保存|放|存)/u.test(goal)) return
  const tail = goal.slice(trigger.index + trigger[0].length)
  const target = tail.match(/^(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|([^，。；\n]+?)(?=\s*(?:(?:然后|并且|并|再|之后|后)\s*(?:打开|查看|显示)|[，。；\n]|$)))/u)
  if (!target) return
  const raw = (target[1] ?? target[2] ?? target[3] ?? target[4]).trim()
  if (!raw || /^(?:本地|本机|电脑|我电脑)(?:上|里)?$/u.test(raw)) return
  const suffix = tail.slice(target[0].length).split(/(?:别|不要|无需|不用)\s*(?:打开|查看|显示)/u)[0]
  const open = /(?:打开|查看|显示)/u.test(suffix)
  const openFolder = open && /(?:打开|查看|显示).{0,12}(?:文件夹|目录)/u.test(suffix)
  const grants = computer?.enabled ? computer.grants : []
  const writable = (value: string) => {
    const path = normalize(value)
    const match = grants.findLast(grant => {
      if (grant.capability !== 'file_write') return false
      if (grant.targetKind === 'global' || grant.target === '*') return true
      const root = normalize(grant.target)
      return path === root || grant.targetKind === 'directory' && path.startsWith(root + '\\')
    })
    return match?.targetKind === 'directory' && match.mode === 'allow'
  }
  if (windowsPath.test(raw)) {
    if (writable(raw)) {
      return { directory: raw, openFile: open && !openFolder, openFolder }
    }
  } else {
    const names = grants.filter(grant => grant.targetKind === 'directory' && grant.mode === 'allow'
      && (grant.capability === 'file_read' || grant.capability === 'file_write') && windowsPath.test(grant.target) && writable(grant.target) &&
      [grant.alias, grant.target.split(/[\\/]/u).filter(Boolean).at(-1)].some(name => name && folderName(name) === folderName(raw)),
    )
    const candidates = new Map(names.map(item => [normalize(item.target), item.target]))
    if (candidates.size === 1) return { directory: [...candidates.values()][0], openFile: open && !openFolder, openFolder }
    if (candidates.size > 1) return { clarification: `有多个允许写入的目录叫「${raw}」。请给我目标文件夹的完整路径。` }
  }
  return { clarification: `还不能确定可写入的「${raw}」。可以在「设置 → 网页与电脑 → 电脑操作」授权该目录写入，或给出已授权的完整路径。` }
}
