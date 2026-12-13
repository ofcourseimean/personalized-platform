import { useRef, useState, type RefObject } from 'react'

type Source = { page: string; target?: string; scroll: number }
type SearchSession = { source: Source; query: string; scroll: number; showing: boolean }

export function useSearchNavigation(content: RefObject<HTMLElement | null>, source: Omit<Source, 'scroll'>, navigate: (page: string, target?: string) => void) {
  const [session, setSession] = useState<SearchSession>()
  const frame = useRef(0)

  function restoreScroll(top: number) {
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => content.current?.scrollTo(0, top))
  }
  function closeSearch() {
    if (!session) return
    navigate(session.source.page, session.source.target)
    setSession(undefined)
    restoreScroll(session.source.scroll)
  }
  function toggleSearch() {
    if (session?.showing) return closeSearch()
    setSession({ source: { ...source, scroll: content.current?.scrollTop ?? 0 }, query: '', scroll: 0, showing: true })
    restoreScroll(0)
  }
  function openResult(page: string, target: string) {
    if (!session) return
    setSession({ ...session, scroll: content.current?.scrollTop ?? 0, showing: false })
    navigate(page, target)
  }
  function back() {
    if (!session) return false
    if (session.showing) closeSearch()
    else {
      navigate(session.source.page, session.source.target)
      setSession({ ...session, showing: true })
      restoreScroll(session.scroll)
    }
    return true
  }
  return {
    searching: session?.showing ?? false,
    hasSearch: Boolean(session),
    query: session?.query ?? '',
    setQuery: (query: string) => { if (session) setSession({ ...session, query }) },
    clearSearch: () => { cancelAnimationFrame(frame.current); setSession(undefined) },
    toggleSearch,
    openResult,
    back,
  }
}
