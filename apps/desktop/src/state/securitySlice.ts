import { flushEdits, writeDraft } from './chapterWrites'
import { libraryRepository } from '../infrastructure/libraryRepository'
import { sanitizeEncryptedWork, vaultRepository } from '../infrastructure/vaultRepository'
import type { LibraryStore } from './libraryStoreTypes'

type SetStore = (partial: Partial<LibraryStore> | ((state: LibraryStore) => Partial<LibraryStore>)) => void
export function createSecuritySlice(get: () => LibraryStore, set: SetStore): Pick<LibraryStore, 'encryptWork' | 'unlockWork' | 'lockWork' | 'lockAllWorks' | 'refreshVaultLocks'> {
  return {
    encryptWork: async (workId, password) => { if (!await flushEdits()) { set({saveStatus:'error'}); return } const current = get().data; const chapters = Object.values(current.chapters).filter((chapter) => chapter.workId === workId); set({ saveStatus: 'saving' }); try { for (const chapter of chapters) await writeDraft(()=>libraryRepository.clearDraft(chapter.id)); const data = await vaultRepository.create(current, workId, password, current.settings.security.autoLockMinutes); set((state) => ({ data, recoveryDrafts: Object.fromEntries(Object.entries(state.recoveryDrafts).filter(([id]) => !chapters.some((chapter) => chapter.id === id))), saveStatus: 'saved' })); await libraryRepository.save(data) } catch (error) { set({ saveStatus: 'error' }); throw error } },
    unlockWork: async (workId, password) => { const data = await vaultRepository.unlock(get().data, workId, password, get().data.settings.security.autoLockMinutes); set({ data, saveStatus: 'saved' }) },
    lockWork: async (workId) => { if (!await flushEdits()) { set({saveStatus:'error'}); return } const current = get().data; await libraryRepository.save(current); await vaultRepository.lock(current, workId); set({ data:sanitizeEncryptedWork(get().data,workId), temporaryCompanionWorkIds: get().temporaryCompanionWorkIds.filter((id) => id !== workId), saveStatus: 'saved' }) },
    lockAllWorks: async () => { if (!await flushEdits()) { set({saveStatus:'error'}); return } const current = get().data; if (!current.works.some((work) => work.encrypted && !work.locked)) return; await libraryRepository.save(current); await vaultRepository.lockAll(current); const data = get().data; set({ data: current.works.filter(w=>w.encrypted&&!w.locked).reduce((next,w)=>sanitizeEncryptedWork(next,w.id),data), temporaryCompanionWorkIds: [], saveStatus: 'saved' }) },
    refreshVaultLocks: async () => {
      const expired = new Map<string,string>()
      for (const work of get().data.works) {
        if (work.encrypted && !work.locked && work.vaultId && !await vaultRepository.isUnlocked(work.vaultId)) {
          expired.set(work.id,work.vaultId)
        }
      }
      if (!expired.size) return
      set(state => {
        const locked = state.data.works.filter(w => w.vaultId && !w.locked && expired.get(w.id) === w.vaultId)
        return {
          data: locked.reduce((data,w) => sanitizeEncryptedWork(data,w.id),state.data),
          temporaryCompanionWorkIds: state.temporaryCompanionWorkIds.filter(id=>!expired.has(id)),
        }
      })
    },
  }
}
