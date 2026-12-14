import type { BrowserSettings } from '../../domain/browser'
import { configureBrowser } from './native'

// The two clients are deliberately disjoint. A disconnected backend never
// falls through to another account with the same domain.
export function usesManaged(settings: BrowserSettings | undefined, origin?: string) {
  return settings?.backend === 'managed' && !settings.profiles?.some(p => p.origin === origin && p.useEdge)
}
export function browserScope(settings: BrowserSettings | undefined, managed: boolean) {
  const sites = settings?.sites.filter(site => usesManaged(settings, site) === managed) ?? []
  return {
    sites,
    cachedLoginSites: settings?.cachedLoginSites?.filter(site => sites.includes(site)) ?? [],
    interactionSites: settings?.interactionSites?.filter(site => sites.includes(site)) ?? [],
  }
}
export function configureEdge(settings: BrowserSettings | undefined, enabled: boolean, invalidate = false) {
  const scope = browserScope(settings, false)
  return configureBrowser(enabled && (settings?.backend !== 'managed' || scope.sites.length > 0),
    scope.sites, invalidate, scope.cachedLoginSites, scope.interactionSites)
}
