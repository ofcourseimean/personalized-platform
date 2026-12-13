import { useEffect, useState } from 'react'
import type { LibraryData } from '../../domain/models'
import { searchApplicationResults, type ApplicationSearchHit, type ApplicationSearchResults } from './applicationSearch'

export type ApplicationSearcher = (data: LibraryData, query: string) => Promise<ApplicationSearchHit[] | ApplicationSearchResults>
const localSearch: ApplicationSearcher = async (data, query) => searchApplicationResults(data, query)
export function useApplicationSearch(data: LibraryData, query: string, open: boolean, search: ApplicationSearcher = localSearch) {
  const [state, setState] = useState({ results: [] as ApplicationSearchHit[], omitted: 0, loading: false, error: false, data, query })
  useEffect(() => {
    let current = true
    if (!open || !query.trim()) { setState({ results: [], omitted: 0, loading: false, error: false, data, query }); return }
    setState({ results: [], omitted: 0, loading: true, error: false, data, query })
    const timer = setTimeout(() => {
      void search(data, query).then(value => {
        const outcome = Array.isArray(value) ? { results: value, omitted: 0 } : value
        if (current) setState({ ...outcome, loading: false, error: false, data, query })
      })
        .catch(() => { if (current) setState({ results: [], omitted: 0, loading: false, error: true, data, query }) })
    }, 120)
    return () => { current = false; clearTimeout(timer) }
  }, [data, query, open, search])
  // Data identity invalidates even already-rendered excerpts immediately on lock/deletion.
  return state.data === data && state.query === query && open ? state : { results: [], omitted: 0, loading: Boolean(open && query.trim()), error: false }
}
