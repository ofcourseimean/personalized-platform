export type BrowserSiteRole = 'general' | 'mail' | 'portal'
export interface BrowserSiteProfile {
  origin: string
  role: BrowserSiteRole
  label?: string
  entryUrl?: string
  purpose?: string
  abilities?: string[]
}
export interface BrowserSettings {
  enabled:boolean
  sites:string[]
  backend?:'managed'
  pendingSites?:string[]
  identitySites?:string[]
  cachedLoginSites?:string[]
  interactionSites?:string[]
  profiles?:BrowserSiteProfile[]
  preferredSites?:Partial<Record<BrowserSiteRole,string>>
  foregroundQueries?:boolean
  confirmQueryEgress?:boolean
  semanticRouting?:boolean
}
export const identityServices = new Map([
  ['https://seat.lib.tsinghua.edu.cn','座位系统'],
  ['https://learn.tsinghua.edu.cn','网络学堂'],
])
export const bilibiliBrowserSites = ['https://live.bilibili.com', 'https://api.bilibili.com', 'https://api.live.bilibili.com']
export const bilibiliSetupSites = [...bilibiliBrowserSites, 'https://t.bilibili.com', 'https://www.bilibili.com']
export const bilibiliCreatorSites = ['https://search.bilibili.com', 'https://space.bilibili.com'] as const
export function browserOrigin(raw: string) {
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || url.pathname !== '/' || !url.hostname.includes('.') || url.hostname.includes('*') || /^[\d.]+$/u.test(url.hostname) || url.hostname.includes(':') || /\.(?:local|localhost|internal|test|invalid)$/u.test(url.hostname)) throw new Error('请填写精确的公共HTTPS网站域名，不含端口、路径或通配符')
  return url.origin
}
export function normalizeBrowser(value?: Partial<BrowserSettings>): BrowserSettings {
  const sites = Array.isArray(value?.sites) ? value.sites.slice(0, 32).flatMap(site => { try { return [browserOrigin(site)] } catch { return [] } }) : []
  const pendingSites = Array.isArray(value?.pendingSites) ? [...new Set(value.pendingSites.flatMap(site=>{
    try { return [browserOrigin(site)] } catch { return [] }
  }))].filter(site=>!sites.includes(site)).slice(0,32) : []
  const known = [...sites,...pendingSites]
  const cachedLoginSites = Array.isArray(value?.cachedLoginSites) ? [...new Set(value.cachedLoginSites.filter(site => sites.includes(site)))] : []
  const interactionSites = Array.isArray(value?.interactionSites) ? [...new Set(value.interactionSites.filter(site => sites.includes(site)))] : []
  const profiles = Array.isArray(value?.profiles) ? value.profiles.slice(0,64).flatMap(profile => {
    if (!profile || !known.includes(profile.origin) || !['general','mail','portal'].includes(profile.role)) return []
    try {
      const purpose = typeof profile.purpose === 'string' ? profile.purpose.trim().slice(0, 160) : ''
      const abilities = Array.isArray(profile.abilities)
        ? [...new Set(profile.abilities.slice(0, 6).flatMap(value => typeof value === 'string' && value.trim() ? [value.trim().slice(0, 100)] : []))]
        : []
      return [{
        origin: profile.origin,
        role: profile.role,
        label: typeof profile.label === 'string' ? profile.label.trim().slice(0, 60) : undefined,
        entryUrl: profile.entryUrl ? browserPageUrl(profile.entryUrl, profile.origin) : undefined,
        ...(purpose ? { purpose } : {}),
        ...(abilities.length ? { abilities } : {}),
      }]
    } catch { return [] }
  }).filter((profile,index,all)=>all.findIndex(item=>item.origin===profile.origin)===index) : []
  const preferredSites=Object.fromEntries((['mail','portal','general'] as const).flatMap(role=>{const site=value?.preferredSites?.[role];return typeof site==='string'&&known.includes(site)?[[role,site]]:[]}))
  const identitySites = cachedLoginSites.filter(site => identityServices.has(site) &&
    interactionSites.includes(site) && Array.isArray(value?.identitySites) && value.identitySites.includes(site))
  return { backend:'managed',...(identitySites.length?{identitySites}:{}),...(pendingSites.length?{pendingSites}:{}),enabled: value?.enabled === true, sites: [...new Set(sites)], ...(cachedLoginSites.length ? { cachedLoginSites } : {}),...(interactionSites.length?{interactionSites}:{}),...(profiles.length?{profiles}:{}),...(Object.keys(preferredSites).length?{preferredSites}:{}),...(value?.foregroundQueries===true?{foregroundQueries:true}:{}),...(value?.confirmQueryEgress===true?{confirmQueryEgress:true}:{}),...(value?.semanticRouting===true?{semanticRouting:true}:{}) }
}
export function browserPageUrl(raw: string, origin: string) {
  const url=new URL(raw)
  if(browserOrigin(url.origin)!==origin || url.username || url.password || url.search || url.hash || url.href.length>2048)throw new Error('入口必须是同网站HTTPS页面，不含账号、查询参数或片段')
  return url.href
}

/** Legacy grants belong to the daily Edge account. Keep only site metadata. */
export function restoreBrowser(raw?: Partial<BrowserSettings>) {
  const settings=normalizeBrowser(raw)
  const legacy = new Set(Array.isArray(raw?.profiles) ? raw.profiles
    .filter(profile=>(profile as BrowserSiteProfile & {useEdge?:boolean})?.useEdge===true)
    .map(profile=>profile.origin) : [])
  const pending = settings.sites.filter(site=>raw?.backend!=='managed'||legacy.has(site))
  if (!pending.length) return settings
  return normalizeBrowser({...settings,sites:settings.sites.filter(site=>!pending.includes(site)),
    pendingSites:[...pending,...(settings.pendingSites??[])]})
}
