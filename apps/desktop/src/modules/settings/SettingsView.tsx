import { Cat, Database, LockKeyhole, MonitorCog, Palette, Search, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLibraryStore } from '../../state/useLibraryStore'
import { findSettingsPages, resolveSettingsPage, settingsGroups, type SettingsPage } from './settingsCatalog'
import { SettingsPageContent } from './SettingsPageContent'

const icons = { interface: Palette, companion: Cat, connections: MonitorCog, library: Database, security: LockKeyhole }
const storageKey = 'yiyu.settings.activeTab'

export function SettingsView() {
  const navigation = useLibraryStore(store => store.data.session.agentNavigation)
  const viewport = useRef<HTMLElement>(null)
  const [page, setPage] = useState<SettingsPage>(() => {
    try { return resolveSettingsPage(localStorage.getItem(storageKey)) ?? 'appearance' }
    catch { return 'appearance' }
  })
  const [query, setQuery] = useState('')
  const group = settingsGroups.find(group => group.pages.some(item => item.id === page)) ?? settingsGroups[0]
  const current = group.pages.find(item => item.id === page) ?? group.pages[0]
  const matches = findSettingsPages(query)

  const positions = useRef(new Map<SettingsPage, number>())
  const active = useRef(page)
  const [destination, setDestination] = useState<{ term: string }>()
  const choose = useCallback((next: SettingsPage, term = '') => {
    positions.current.set(active.current, viewport.current?.scrollTop ?? 0)
    active.current = next
    setDestination({ term: term.trim() })
    setPage(next)
    setQuery('')
    try { localStorage.setItem(storageKey, next) } catch { /* In-memory selection still works. */ }
  }, [])

  useLayoutEffect(() => {
    const root = viewport.current
    if (!root || !destination) return
    if (!destination.term) {
      root.scrollTop = positions.current.get(page) ?? 0
      return
    }
    const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
    const term = normalize(destination.term)
    const headings = Array.from(root.querySelectorAll<HTMLElement>('.settings-pane-content :is(h2,h3,summary strong)'))
    const target = Array.from(root.querySelectorAll<HTMLElement>('[data-settings-anchor]')).find(node => normalize(node.dataset.settingsAnchor ?? '').includes(term))
      ?? headings.find(node => normalize(node.textContent ?? '').includes(term))
      ?? root.querySelector<HTMLElement>('.settings-page-nav [aria-current="page"]')
    if (!target) return
    for (let parent = target.closest('details'); parent; parent = parent.parentElement?.closest('details') ?? null) {
      parent.open = true
    }
    const focus = target.closest('summary') ?? target
    if (focus === target && focus.tabIndex < 0) focus.tabIndex = -1
    focus.focus({ preventScroll: true })
    focus.scrollIntoView?.({ block: 'center' })
  }, [destination, page])

  useEffect(() => {
    if (navigation?.destination !== 'settings') return
    const next = resolveSettingsPage(navigation.section)
    if (next) choose(next)
  }, [choose, navigation])

  return <main ref={viewport} className="settings-view scroll-view">
    <header className="page-header settings-page-header">
      <div><p className="eyebrow">{group.title}</p><h1>设置</h1></div>
      <div className="settings-finder">
        <form role="search" aria-label="设置内搜索" onSubmit={event => { event.preventDefault(); if (matches[0]) choose(matches[0].id, query) }}>
          <Search size={17} aria-hidden="true" />
          <input aria-label="查找设置" placeholder="查找设置…" value={query} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery('') } }} />
          {query && <button type="button" aria-label="清空设置搜索" onClick={() => setQuery('')}><X size={15} /></button>}
        </form>
        {query.trim() && <div className="settings-search-results">
          {matches.length ? matches.map(item => <button type="button" key={item.id} onClick={() => choose(item.id, query)}>{item.title}</button>)
            : <p role="status">没有找到相关设置。</p>}
        </div>}
      </div>
    </header>

    <div className="settings-workspace">
      <nav className="settings-side-nav" aria-label="设置分类">
        {settingsGroups.map(item => {
          const Icon = icons[item.id]
          return <button type="button" key={item.id} className={group.id === item.id ? 'active' : ''}
            aria-current={group.id === item.id ? 'true' : undefined} onClick={() => choose(item.id === group.id ? page : item.pages[0].id)}>
            <Icon aria-hidden="true" /><span>{item.title}</span>
          </button>
        })}
      </nav>
      <section className="settings-pane" aria-labelledby="settings-pane-title">
        <nav className="settings-page-nav" aria-label={`${group.title}的设置`}>
          {group.pages.map(item => <button type="button" key={item.id} aria-current={page === item.id ? 'page' : undefined}
            onClick={() => choose(item.id)}>{item.title}</button>)}
        </nav>
        <h2 id="settings-pane-title" className="settings-pane-title">{current.title}</h2>
        <div className="settings-pane-content" key={page}><SettingsPageContent page={page} /></div>
      </section>
    </div>
  </main>
}
