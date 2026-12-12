import type { CompanionData } from '../../domain/models'
import { requestsForm } from './forms/intent'
import { normalizeSiteName, siteDirectory, type BrowserSiteCardData } from './siteDirectory'
import { isMailHost } from './siteProfile'
import type { BrowserTaskGoal } from './taskGoal'

export type BrowserJourneyStage = {
  origin: string
  label: string
  objective: 'mail' | 'page'
  interactionAllowed: boolean
  explicitPage: boolean
}

export function namedBrowserCards(message: string, directory: BrowserSiteCardData[]) {
  const text = normalizeSiteName(message)
  const names = directory.flatMap(card => [card.label, ...(card.aliases ?? [])].flatMap(name => {
    const match = normalizeSiteName(name)
    return match.length >= 2 && text.includes(match) ? [{ card, match, index: text.indexOf(match) }] : []
  }))
  return names.filter(item => !names.some(other => other.match.length > item.match.length && other.index <= item.index
    && other.index + other.match.length >= item.index + item.match.length))
}

export function buildBrowserJourney(message: string, companion: CompanionData, origins: string[], paths: ReadonlySet<string> = new Set()): BrowserTaskGoal | undefined {
  const browser = companion.browser
  if (browser?.backend !== 'managed' || origins.length < 2 || origins.length > 3 || new Set(origins).size !== origins.length
    || requestsForm(message) || /下载|\bdownload\b|转发|发送|支付|删除|注销|写入/iu.test(message)
    || origins.some(origin => !browser.sites.includes(origin))) return
  const directory = siteDirectory(browser)
  const stages = origins.map(origin => {
    const card = directory.find(candidate => candidate.origin === origin)
    const host = new URL(origin).hostname
    return {
      origin, label: card?.label ?? host,
      objective: card?.role === 'mail' || isMailHost(host) ? 'mail' as const : 'page' as const,
      interactionAllowed: browser.interactionSites?.includes(origin) === true,
      explicitPage: paths.has(origin),
    }
  })
  return { objective: 'page', origins, candidates: origins, interactionAllowed: stages.some(stage => stage.interactionAllowed), stages }
}

export function explicitlyRequestsJourney(message: string) {
  return /分别|各自|对照|比对|对比|交叉核对|两(?:个|站|边)(?:都|分别)|(?:都|一起)(?:查|看|核对)|(?:然后|接着|再)(?:到|去|在|查|看)|\b(?:compare|cross-check|both)\b/iu.test(message)
}
