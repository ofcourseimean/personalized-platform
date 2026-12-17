import { downloadTarget } from './downloadCandidate'

// Never send a listing, local paths or filenames in a pre-confirmation receipt.
export const downloadPermissionHint = '手机还没开启下载文件自动定位。请在手机的一隅「跨端联动 → 快传」开启「所有文件访问」，或手动选择单个文件。'

export function fileRequestHint(goal: string, access?: () => string) {
  if (downloadTarget(goal) === undefined) return
  if (access?.() === 'denied') return { phase: 'waiting' as const, answer: downloadPermissionHint }
}
