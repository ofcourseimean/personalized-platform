import { trackLibraryWrite } from './writeReceipts'
import type { LibraryData } from '../domain/models'
import { libraryRepository } from '../infrastructure/libraryRepository'
import type { LibraryStore } from './libraryStoreTypes'

export type LibraryStoreSetter = (
  partial: Partial<LibraryStore> | ((state: LibraryStore) => Partial<LibraryStore>),
) => void

export function queueLibrarySave(data: LibraryData, set: LibraryStoreSetter) {
  set({ saveStatus: 'saving' })
  return trackLibraryWrite(libraryRepository.save(data).then(() => {
    set((state) => state.data === data ? { saveStatus: 'saved' } : {})
    return true
  }).catch(() => {
    set((state) => state.data === data ? { saveStatus: 'error' } : {})
    return false
  }))
}

export function commitLibraryData(data: LibraryData, set: LibraryStoreSetter) {
  set({ data })
  return queueLibrarySave(data, set)
}
