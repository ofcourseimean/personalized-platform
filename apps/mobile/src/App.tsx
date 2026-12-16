import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { Bookmark, ChevronLeft, Search, Settings2, X } from 'lucide-react'
import { getSnapshot, initialize, subscribe, sync } from './repository'
import { searchMobileRecords } from './data'
import { useSearchNavigation } from './searchNavigation'
import { HomePage } from './pages/HomePage'
import { PlannerPage } from './pages/PlannerPage'
import { DiaryPage } from './pages/DiaryPage'
import { SettingsPage } from './pages/SettingsPage'
import { Chat } from './Chat'
import { MobileDeviceLink } from './deviceLink'
import { mobilePage, pageLabels, parentPage } from './navigation'
import { PageIndex } from './components/PageIndex'
import { FolioLinks } from './components/FolioLinks'
import './native'
import { StageHost } from './companion/stage/StageHost'
import { VoiceCoordinator } from './companion/voice'
const IdeasPage = lazy(() => import('./pages/IdeasPage'))
const MoodPage = lazy(() => import('./pages/MoodPage'))
export default function App() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot)
  const [page, setPage] = useState(() =>
    mobilePage(sessionStorage.getItem('yiyu.mobile.page') || 'home'),
  )
  const [ready, setReady] = useState(false),
    [message, setMessage] = useState('')
  const [indexOpen, setIndexOpen] = useState(false)
  const [marginOpen, setMarginOpen] = useState(true)
  const closeIndex = useCallback(() => setIndexOpen(false), [])
  const [target, setTarget] = useState<string>()
  const restoringSearch = useRef(false)
  const scroll = useRef(new Map<string, number>())
  const content = useRef<HTMLElement>(null)
  const navigate = useCallback((next: string, key?: string) => {
    setPage(mobilePage(next))
    setTarget(key)
    setIndexOpen(false)
  }, [])
  const search = useSearchNavigation(content, { page, target }, navigate)
  const { searching, query } = search
  const go = (next: string, key?: string) => {
    if (!search.hasSearch) scroll.current.set(page, content.current?.scrollTop ?? 0)
    search.clearSearch()
    navigate(next, key)
  }
  const back = () => {
    if (searching) restoringSearch.current = true
    if (search.back()) return true
    if (page === 'home') return false
    go(parentPage(page))
    return true
  }
  useEffect(() => {
    sessionStorage.setItem('yiyu.mobile.page', page)
    if (search.hasSearch || restoringSearch.current) { restoringSearch.current = false; return }
    const frame = requestAnimationFrame(() => content.current?.scrollTo(0, scroll.current.get(page) ?? 0))
    return () => cancelAnimationFrame(frame)
  }, [page, search.hasSearch])
  useEffect(() => {
    const handleBack = (event: Event) => {
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"],dialog[open]')) return
      if (back()) event.preventDefault()
    }
    window.addEventListener('yiyu-back', handleBack)
    return () => window.removeEventListener('yiyu-back', handleBack)
  })
  const { matches, hasMore } = useMemo(
    () => searching ? searchMobileRecords(snapshot.records, query) : { matches: [], hasMore: false },
    [snapshot.records, searching, query],
  )
  useEffect(() => {
    void initialize()
      .then(() => {
        setReady(true)
        void sync()
      })
      .catch((error) => setMessage(error instanceof Error ? error.message : '资料暂时无法打开'))
    const resume = () => {
      if (!document.hidden) void sync()
    }
    const timer = setInterval(resume, 30_000)
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      clearInterval(timer)
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [])
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      document.documentElement.dataset.theme = media.matches ? 'dark' : 'warm'
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [])
  const action = async (job: () => Promise<unknown>) => {
    try {
      setMessage('')
      await job()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '尚未保存，请重试。')
    }
  }
  if (!ready)
    return (
      <main className="loading">
        <span className="seal">隅</span>
        <p>{message || '正在拾起这一隅…'}</p>
      </main>
    )
  const secondary = page !== 'home'
  return (
    <div className="mobile-app" data-page={page} data-margin={marginOpen ? 'open' : 'closed'}>
      <StageHost />
      <VoiceCoordinator />
      <header className="app-bar">
        <div className="brand">
          {secondary || search.hasSearch ? (
            <button
              aria-label={searching ? '关闭搜索' : search.hasSearch ? '回到搜索结果' : '回到' + pageLabels[parentPage(page)]}
              className="icon-button"
              onClick={back}
            >
              <ChevronLeft size={20} />
            </button>
          ) : (
            <span className="seal">隅</span>
          )}
          <div>
            <small>一 隅 · 随 行</small>
            <span>{secondary ? pageLabels[page] : '有一隅，便有归处。'}</span>
          </div>
        </div>
        <div className="toolbar">
          <MobileDeviceLink config={snapshot.state?.config} onConnect={() => go('settings')}/>
          <button
            className="icon-button"
            aria-label="搜索手机记录"
            aria-expanded={searching}
            onClick={() => { if (searching) restoringSearch.current = true; search.toggleSearch() }}
          >
            <Search size={19} />
          </button>
          <button
            className="icon-button"
            aria-label="连接与设置"
            aria-current={page === 'settings' ? 'page' : undefined}
            onClick={() => go('settings')}
          >
            <Settings2 size={19} />
          </button>
        </div>
      </header>
      {(message || snapshot.captureError || snapshot.error) && (
        <div className="notice" role="status">
          {message || snapshot.captureError || snapshot.error}
          {!message && snapshot.captureError && <button className="text-button" onClick={() => void sync()}>现在同步</button>}
          {message && (
            <button aria-label="收起提示" onClick={() => setMessage('')}>
              <X size={14} />
            </button>
          )}
        </div>
      )}
      <div className="folio-workspace">
        <nav id="folio-margin" className="folio-margin" aria-label="常用卷目">
          <header><span className="eyebrow">卷目 · 随手翻阅</span><button className="text-button" aria-label="收起大屏卷目" aria-controls="folio-margin" onClick={() => setMarginOpen(false)}>收起</button></header>
          <FolioLinks current={page} go={go}/>
          <p>各有一页，同在一隅。</p>
        </nav>
      <main key={searching ? `search:${page}` : page} ref={content} className="page-content">
        {searching ? (
          <section>
            <p className="eyebrow">只在手机保留的记录里寻找</p>
            <h1>找回一笔</h1>
            <input
              aria-label="搜索关键词"
              autoFocus
              type="search"
              value={query}
              onChange={(event) => search.setQuery(event.target.value)}
              placeholder="日记、待办、课程、想法…"
            />
            <div className="record-list">
              {matches.map(({ key, title, excerpt }) => (
                <button
                  className="paper-card search-result"
                  key={key}
                  onClick={() => search.openResult(key.split('/')[0], key)}
                >
                  <small>{pageLabels[key.split('/')[0]]}</small>
                  <h3>{title}</h3>
                  {excerpt && <p>{excerpt}</p>}
                </button>
              ))}
            </div>
            {hasMore && <p role="status">只显示前 80 条结果，细化关键词可继续查找。</p>}
            {query.trim() && !matches.length && <p className="empty">本机手机记录里还没有找到。</p>}
          </section>
        ) : (
          <Suspense fallback={<div className="empty">正在展开这一页…</div>}>
            {page === 'home' ? (
              <HomePage records={snapshot.records} go={go} />
            ) : ['planner', 'todos', 'assignments', 'calendar', 'courses'].includes(page) ? (
              <PlannerPage
                key={page + (target ?? '')}
                records={snapshot.records}
                initial={page}
                action={action}
                target={target}
              />
            ) : page === 'diary' ? (
              <DiaryPage records={snapshot.records} target={target} action={action} />
            ) : page === 'ideas' ? (
              <IdeasPage records={snapshot.records} target={target} />
            ) : page === 'moods' ? (
              <MoodPage key={target} records={snapshot.records} action={action} target={target} />
            ) : page === 'chat' ? (
              <Chat visitEnabled />
            ) : (
              <SettingsPage snapshot={snapshot} action={action} />
            )}
          </Suspense>
        )}
      </main>
      </div>
      <footer className="folio-foot"><span>各有一页，同在一隅。</span><div className="toolbar"><button className="tablet-margin-toggle text-button" aria-label="切换大屏卷目" aria-expanded={marginOpen} aria-controls="folio-margin" onClick={() => setMarginOpen(!marginOpen)}>{marginOpen ? '收起页边卷目' : '展开页边卷目'}</button><button className="folio-bookmark" aria-label="展开功能索引" aria-expanded={indexOpen} aria-controls="folio-index" onClick={() => setIndexOpen(true)}><Bookmark size={19} strokeWidth={1.5}/><span>卷目</span></button></div></footer>
      {indexOpen && <PageIndex current={page} go={go} close={closeIndex}/>}
    </div>
  )
}
