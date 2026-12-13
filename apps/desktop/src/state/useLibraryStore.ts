import { clearCommittedDraft, flushChapter, writeDraft } from './chapterWrites'
import type { JSONContent } from '@tiptap/react'
import { create } from 'zustand'
import type { LibraryData } from '../domain/models'
import { createSeedLibrary, normalizeLibrary } from '../domain/seed'
import { countChineseWords } from '../domain/wordCount'
import { libraryRepository, type RecoveryDraft } from '../infrastructure/libraryRepository'
import type { LibraryStore } from './libraryStoreTypes'
import { createRecordsSlice } from './recordsSlice'
import { createAssetsSlice } from './assetsSlice'
import { backupRepository } from '../infrastructure/backupRepository'
import { createSecuritySlice } from './securitySlice'
import { createMusicSlice, resolvePlaybackContext } from './musicSlice'
import { createCompanionSlice } from './companionSlice'
import { createAgentTaskSlice } from './agentTaskSlice'
import { createPlannerSlice } from './plannerSlice'
import { createAssignmentsSlice } from './assignmentsSlice'
import { createOperationsSlice } from './operationsSlice'
import { createBrowserSlice } from './browserSlice'
import { createPixelPetEnhancementsSlice } from './pixelPetEnhancementsSlice'
import { createFortuneSlice } from './fortuneSlice'
import { createExperiencesSlice } from './experiencesSlice'
import { createIdeasSlice } from './ideasSlice'
import { createAnswerBookSlice } from './answerBookSlice'
import { formatLocalDate } from '../domain/localDate'
import { viewForAgentDestination } from '../modules/companion/agent/featureContract'
import { queueLibrarySave } from './persistence'
import { sessionAfterRemovingChapter } from './chapterNavigation'

const initialData = createSeedLibrary()

function id(prefix: string) {
  return `${prefix}-${crypto.randomUUID()}`
}

export function retainVersions<T extends { pinned: boolean }>(versions: T[]) {
  const automatic = versions.filter((version) => !version.pinned).slice(-100)
  const retained = new Set(automatic)
  return versions.filter((version) => version.pinned || retained.has(version))
}

async function persist(data: LibraryData) {
  await libraryRepository.save(data)
}

export const useLibraryStore = create<LibraryStore>((set, get) => ({
  data: initialData,
  ready: false,
  saveStatus: 'idle',
  health: null,
  recoveryDrafts: {},
  playback: { playing: false, context: 'global', queue: [] },
  temporaryCompanionWorkIds: [],
  ...createExperiencesSlice(get, set),
  ...createIdeasSlice(get, set),
  ...createOperationsSlice(get, set),
  ...createBrowserSlice(get, set),
  ...createPixelPetEnhancementsSlice(get, set),

  hydrate: async () => {
    try {
      const [stored, health, drafts] = await Promise.all([libraryRepository.load(), libraryRepository.health(), libraryRepository.loadDrafts()])
      let data = stored?.schemaVersion === 1 ? normalizeLibrary(stored) : createSeedLibrary()
      if (data.session.agentNavigation) data = { ...data, session: { ...data.session, agentNavigation: undefined } }
      const [context, queue] = resolvePlaybackContext(data)
      const localDate = formatLocalDate()
      await persist(data)
      set({
        data,
        health,
        ready: true,
        recoveryDrafts: Object.fromEntries(drafts.map((draft) => [draft.chapterId, draft])),
        playback: { playing: false, context, queue },
      })
      if (data.settings.backup.dailyEnabled && health.runtime === 'tauri') void backupRepository.ensureAutomatic(data.settings.backup.retentionCount, data.settings.backup.intervalDays, data.settings.backup.directory).then(async (receipt) => {
        const current = get().data
        const updated = { ...current, settings: { ...current.settings, backup: { ...current.settings.backup, lastAutomaticDate: receipt ? localDate : current.settings.backup.lastAutomaticDate, lastAutomaticError: undefined } } }
        set({ data: updated }); await persist(updated)
      }).catch(async (error) => {
        const current = get().data
        const updated = { ...current, settings: { ...current.settings, backup: { ...current.settings.backup, lastAutomaticError: error instanceof Error ? error.message : String(error) } } }
        set({ data: updated }); await persist(updated)
      })
    } catch {
      set({
        data: initialData,
        health: { runtime: '__TAURI_INTERNALS__' in window ? 'tauri' : 'browser', storage: 'unavailable' },
        ready: true,
        saveStatus: 'error',
      })
    }
  },

  navigate: (activeView) => {
    const session = get().data.session
    const data = {
      ...get().data,
      session: {
        ...session,
        activeView,
        agentNavigation: undefined,
        ...(activeView === 'diary' ? { activeDiaryDate: formatLocalDate() } : {}),
      },
    }
    set({ data })
    queueLibrarySave(data, set)
  },

  openAgentDestination: (request) => {
    const activeView = viewForAgentDestination(request.destination)
    if (!activeView) return
    const current = get().data
    const targetChapter = request.destination === 'writing.chapter' && request.targetId ? current.chapters[request.targetId] : undefined
    const targetWork = current.works.find(work => work.id === targetChapter?.workId)
    if (request.destination === 'writing.chapter' && request.targetId && (!targetChapter || targetChapter.deletedAt || !targetWork || targetWork.deletedAt || targetWork.locked)) return
    const intent = { ...request, id: `agent-navigation-${crypto.randomUUID()}` }
    const nextSession = {
      ...current.session,
      activeView,
      agentNavigation: intent,
      ...(request.destination === 'diary.day' && request.date ? { activeDiaryDate: request.date } : {}),
      ...(request.destination === 'writing.chapter' && request.targetId && current.chapters[request.targetId] ? {
        activeWorkId: current.chapters[request.targetId].workId,
        activeChapterId: request.targetId,
        openChapterIds: current.session.openChapterIds.includes(request.targetId) ? current.session.openChapterIds : [...current.session.openChapterIds, request.targetId],
      } : {}),
      ...(request.targetId && request.destination.startsWith('record.') ? {
        activeRecord: { type: request.destination === 'record.person' ? 'person' as const : request.destination === 'record.place' ? 'place' as const : 'event' as const, id: request.targetId },
      } : {}),
    }
    const data = { ...current, session: nextSession }
    set({ data })
    queueLibrarySave(data, set)
  },

  selectWork: (activeWorkId) => {
    const work = get().data.works.find((item) => item.id === activeWorkId)
    if (!work || work.deletedAt) return
    // Selecting a locked work must still reach its password gate, without opening content.
    const activeChapterId = work.locked ? '' : work.chapterIds.find(id => { const chapter = get().data.chapters[id]; return chapter && !chapter.deletedAt && chapter.workId === work.id }) ?? ''
    const openChapterIds = activeChapterId ? [activeChapterId] : []
    const data = { ...get().data, session: { ...get().data.session, activeWorkId, activeChapterId, openChapterIds } }
    set({ data })
    queueLibrarySave(data, set)
  },

  selectChapter: (activeChapterId) => {
    const chapter = get().data.chapters[activeChapterId]
    const work = get().data.works.find(item => item.id === chapter?.workId)
    if (!chapter || chapter.deletedAt || !work || work.deletedAt || work.locked) return
    const session = get().data.session
    const openChapterIds = session.openChapterIds.includes(activeChapterId)
      ? session.openChapterIds
      : [...session.openChapterIds, activeChapterId]
    const data = { ...get().data, session: { ...session, activeView: 'writing' as const, activeWorkId: work.id, activeChapterId, openChapterIds } }
    set({ data })
    queueLibrarySave(data, set)
  },

  closeChapter: (chapterId) => {
    const current = get().data
    const data = { ...current, session: sessionAfterRemovingChapter(current, chapterId, true) }
    set({ data })
    queueLibrarySave(data, set)
  },

  createWork: () => {
    const now = new Date().toISOString()
    const workId = id('work')
    const chapterId = id('chapter')
    const emptyContent: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] }
    const data: LibraryData = {
      ...get().data,
      works: [...get().data.works, { id: workId, kind: 'memoir', title: '未命名作品', description: '一段新的故事', chapterIds: [chapterId], targetWords: 50000, createdAt: now, updatedAt: now }],
      chapters: { ...get().data.chapters, [chapterId]: { id: chapterId, workId, title: '第一章', content: emptyContent, plainText: '', wordCount: 0, revision: 0, status: 'draft', versions: [], updatedAt: now } },
      session: { ...get().data.session, activeView: 'writing', activeWorkId: workId, activeChapterId: chapterId, openChapterIds: [chapterId] },
    }
    set({ data })
    queueLibrarySave(data, set)
  },

  renameWork: (workId, title) => {
    if (!title.trim()) return
    const current = get().data
    const data = { ...current, works: current.works.map((work) => work.id === workId ? { ...work, title: title.trim(), updatedAt: new Date().toISOString() } : work) }
    set({ data }); queueLibrarySave(data, set)
  },

  trashWork: (workId) => {
    const current = get().data
    const works = current.works.map((work) => work.id === workId ? { ...work, deletedAt: new Date().toISOString() } : work)
    const next = works.find((work) => !work.deletedAt)
    if (!next) return
    const activeChapterId = next.locked ? '' : next.chapterIds.find(chapterId => { const chapter = current.chapters[chapterId]; return chapter && !chapter.deletedAt && chapter.workId === next.id }) ?? ''
    const data = { ...current, works, session: { ...current.session, activeWorkId: next.id, activeChapterId, openChapterIds: activeChapterId ? [activeChapterId] : [] } }
    set({ data }); queueLibrarySave(data, set)
  },

  createChapter: () => {
    const current = get().data
    const work = current.works.find((item) => item.id === current.session.activeWorkId)
    if (!work) return
    const chapterId = id('chapter')
    const now = new Date().toISOString()
    const volumeId = work.volumeIds?.at(-1)
    const data: LibraryData = {
      ...current,
      works: current.works.map((item) => item.id === work.id ? { ...item, chapterIds: [...item.chapterIds, chapterId], updatedAt: now } : item),
      volumes: current.volumes.map((volume) => volume.id === volumeId ? { ...volume, chapterIds: [...volume.chapterIds, chapterId], updatedAt: now } : volume),
      chapters: { ...current.chapters, [chapterId]: { id: chapterId, workId: work.id, volumeId, title: `第 ${work.chapterIds.length + 1} 章`, content: { type: 'doc', content: [{ type: 'paragraph' }] }, plainText: '', wordCount: 0, revision: 0, status: 'draft', versions: [], updatedAt: now } },
      session: { ...current.session, activeChapterId: chapterId, openChapterIds: [...current.session.openChapterIds, chapterId] },
    }
    set({ data })
    queueLibrarySave(data, set)
  },

  importChapters: (workId, imported) => {
    const current = get().data; const work = current.works.find((item) => item.id === workId); if (!work || imported.length === 0) return
    const now = new Date().toISOString(); const chapters = { ...current.chapters }; const newIds: string[] = []
    imported.forEach((item) => { const chapterId = id('chapter'); const wordCount = countChineseWords(item.plainText); newIds.push(chapterId); chapters[chapterId] = { id: chapterId, workId, title: item.title, content: item.content, plainText: item.plainText, wordCount, revision: 1, status: 'draft', versions: [{ id: id('version'), revision: 1, content: item.content, plainText: item.plainText, wordCount, reason: 'initial', label: '导入版本', pinned: true, createdAt: now }], updatedAt: now } })
    const data = { ...current, chapters, works: current.works.map((item) => item.id === workId ? { ...item, chapterIds: [...item.chapterIds, ...newIds], updatedAt: now } : item), session: { ...current.session, activeWorkId: workId, activeChapterId: newIds[0], openChapterIds: [newIds[0]], activeView: 'writing' as const } }; set({ data }); queueLibrarySave(data, set)
  },

  createVolume: () => {
    const current = get().data
    const work = current.works.find((item) => item.id === current.session.activeWorkId)
    if (!work) return
    const volumeId = id('volume')
    const now = new Date().toISOString()
    const data: LibraryData = {
      ...current,
      volumes: [...current.volumes, { id: volumeId, workId: work.id, title: `新卷 ${current.volumes.filter((item) => item.workId === work.id).length + 1}`, chapterIds: [], createdAt: now, updatedAt: now }],
      works: current.works.map((item) => item.id === work.id ? { ...item, volumeIds: [...(item.volumeIds ?? []), volumeId] } : item),
    }
    set({ data }); queueLibrarySave(data, set)
  },

  renameVolume: (volumeId, title) => {
    if (!title.trim()) return
    const current = get().data
    const data = { ...current, volumes: current.volumes.map((volume) => volume.id === volumeId ? { ...volume, title: title.trim(), updatedAt: new Date().toISOString() } : volume) }
    set({ data }); queueLibrarySave(data, set)
  },

  trashVolume: (volumeId) => {
    const current = get().data
    const data = { ...current, volumes: current.volumes.map((volume) => volume.id === volumeId ? { ...volume, deletedAt: new Date().toISOString() } : volume) }
    set({ data }); queueLibrarySave(data, set)
  },

  moveChapter: (chapterId, direction) => {
    const current = get().data
    const chapter = current.chapters[chapterId]
    const work = current.works.find((item) => item.id === chapter?.workId)
    if (!chapter || !work) return
    const chapterIds = work.chapterIds.filter((item) => !current.chapters[item]?.deletedAt)
    const index = chapterIds.indexOf(chapterId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= chapterIds.length) return
    ;[chapterIds[index], chapterIds[target]] = [chapterIds[target], chapterIds[index]]
    const deleted = work.chapterIds.filter((item) => current.chapters[item]?.deletedAt)
    const data = { ...current, works: current.works.map((item) => item.id === work.id ? { ...item, chapterIds: [...chapterIds, ...deleted] } : item) }
    set({ data }); queueLibrarySave(data, set)
  },

  reorderChapter: (sourceId, targetId) => {
    if (sourceId === targetId) return
    const current = get().data
    const chapter = current.chapters[sourceId]
    const work = current.works.find((item) => item.id === chapter?.workId)
    if (!chapter || !work || current.chapters[targetId]?.workId !== work.id) return
    const chapterIds = [...work.chapterIds]
    const source = chapterIds.indexOf(sourceId)
    const target = chapterIds.indexOf(targetId)
    if (source < 0 || target < 0) return
    chapterIds.splice(target, 0, chapterIds.splice(source, 1)[0])
    const data = { ...current, works: current.works.map((item) => item.id === work.id ? { ...item, chapterIds, updatedAt: new Date().toISOString() } : item) }
    set({ data }); queueLibrarySave(data, set)
  },

  trashChapter: (chapterId) => {
    const current = get().data
    const chapter = current.chapters[chapterId]
    if (!chapter) return
    const chapters = { ...current.chapters, [chapterId]: { ...chapter, deletedAt: new Date().toISOString() } }
    const data = { ...current, chapters, session: sessionAfterRemovingChapter({ ...current, chapters }, chapterId) }
    set({ data }); queueLibrarySave(data, set)
  },

  restoreChapter: (chapterId) => {
    const current = get().data
    const chapter = current.chapters[chapterId]
    if (!chapter) return
    const { deletedAt: _, ...restored } = chapter
    const data = { ...current, chapters: { ...current.chapters, [chapterId]: restored } }
    set({ data }); queueLibrarySave(data, set)
  },

  permanentlyDeleteChapter: (chapterId) => {
    const current = get().data
    if (!current.chapters[chapterId]?.deletedAt) return
    const chapters = { ...current.chapters }
    delete chapters[chapterId]
    const data = { ...current, chapters, works: current.works.map((work) => ({ ...work, chapterIds: work.chapterIds.filter((id) => id !== chapterId) })), volumes: current.volumes.map((volume) => ({ ...volume, chapterIds: volume.chapterIds.filter((id) => id !== chapterId) })) }
    set({ data }); queueLibrarySave(data, set); void libraryRepository.clearDraft(chapterId)
  },

  renameChapter: (chapterId, title) => {
    const current = get().data
    const chapter = current.chapters[chapterId]
    if (!chapter || !title.trim()) return
    const data = { ...current, chapters: { ...current.chapters, [chapterId]: { ...chapter, title: title.trim(), updatedAt: new Date().toISOString() } } }
    set({ data })
    queueLibrarySave(data, set)
  },

  updateChapterSummary: (chapterId, summary) => {
    const current = get().data
    const chapter = current.chapters[chapterId]
    if (!chapter) return
    const data = { ...current, chapters: { ...current.chapters, [chapterId]: { ...chapter, summary: summary.trim().slice(0, 160), updatedAt: new Date().toISOString() } } }
    set({ data })
    queueLibrarySave(data, set)
  },

  saveChapter: async (chapterId, content, plainText, editedAt) => {
    const current = get().data
    const chapter = current.chapters[chapterId]
    if (!chapter || current.works.some(work=>work.id===chapter.workId && work.locked)) return false
    const draft = get().recoveryDrafts[chapterId]
    const revision = chapter.revision + 1
    const now = new Date().toISOString()
    const shouldSnapshot = revision === 1 || revision % 10 === 0
    const versions = shouldSnapshot
      ? retainVersions([...chapter.versions, { id: id('version'), revision, content, plainText, wordCount: countChineseWords(plainText), reason: 'automatic' as const, pinned: false, createdAt: now }])
      : chapter.versions
    const session = editedAt !== undefined && editedAt >= (current.session.lastEditedChapter?.at ?? 0)
      ? { ...current.session, lastEditedChapter: { id: chapterId, at: editedAt } }
      : current.session
    const data = { ...current, session, chapters: { ...current.chapters, [chapterId]: { ...chapter, content, plainText, wordCount: countChineseWords(plainText), revision, versions, updatedAt: now } } }
    // Publish the revision before the first await. All subsequent edits and
    // other modules build on that revision. A save callback never restores a snapshot.
    set({ data })
    if (!await queueLibrarySave(data,set)) return false
    if (draft && get().recoveryDrafts[chapterId] === draft && get().data.chapters[chapterId]?.revision === revision) {
      try {
        await clearCommittedDraft(chapterId,get)
        set((state) => {
          if (state.recoveryDrafts[chapterId] !== draft) return {}
          const recoveryDrafts = { ...state.recoveryDrafts }
          delete recoveryDrafts[chapterId]
          return { recoveryDrafts }
        })
      } catch { /* Keep the draft if cleanup failed. The chapter was committed. */ }
    }
    return true
  },

  createManualVersion: async (chapterId) => {
    if (!await flushChapter(chapterId)) throw new Error('当前编辑尚未保存，无法固定版本。')
    const current = get().data
    const chapter = current.chapters[chapterId]
    if (!chapter) return
    const version = { id: id('version'), revision: chapter.revision, content: chapter.content, plainText: chapter.plainText, wordCount: chapter.wordCount, reason: 'manual' as const, label: `手动版本 ${chapter.versions.length + 1}`, pinned: true, createdAt: new Date().toISOString() }
    const data = { ...current, chapters: { ...current.chapters, [chapterId]: { ...chapter, versions: [...chapter.versions, version] } } }
    set({ data })
    if (!await queueLibrarySave(data,set)) throw new Error('固定版本保存失败。')
  },

  restoreVersion: async (chapterId, versionId) => {
    if (!await flushChapter(chapterId)) throw new Error('当前编辑尚未保存，无法恢复旧版本。')
    const current = get().data
    const chapter = current.chapters[chapterId]
    const source = chapter?.versions.find((version) => version.id === versionId)
    if (!chapter || !source) return
    await get().saveChapter(chapterId, source.content, source.plainText)
  },

  toggleVersionPinned: (chapterId, versionId) => {
    const current = get().data
    const chapter = current.chapters[chapterId]
    if (!chapter) return
    const versions = chapter.versions.map((version) => version.id === versionId ? { ...version, pinned: !version.pinned } : version)
    const data = { ...current, chapters: { ...current.chapters, [chapterId]: { ...chapter, versions } } }
    set({ data }); queueLibrarySave(data, set)
  },

  ...createRecordsSlice(get, set),
  ...createAssetsSlice(get, set),
  ...createSecuritySlice(get, set),
  ...createMusicSlice(get, set),
  ...createCompanionSlice(get, set),
  ...createAgentTaskSlice(get, set),
  ...createPlannerSlice(get, set),
  ...createAssignmentsSlice(get, set),
  ...createAnswerBookSlice(get, set),
  ...createFortuneSlice(get, set),

  setTheme: (theme) => {
    const data = { ...get().data, settings: { ...get().data.settings, theme } }
    set({ data })
    queueLibrarySave(data, set)
  },

  toggleRightPanel: () => {
    const data = { ...get().data, settings: { ...get().data.settings, showRightPanel: !get().data.settings.showRightPanel } }
    set({ data })
    queueLibrarySave(data, set)
  },

  setDailyTarget: (dailyTarget) => {
    const data = { ...get().data, settings: { ...get().data.settings, dailyTarget: Math.max(0, dailyTarget) } }
    set({ data })
    queueLibrarySave(data, set)
  },

  setLayoutProfile: (layoutProfile) => {
    const showRightPanel = layoutProfile === 'minimal' ? false : get().data.settings.showRightPanel
    const data = { ...get().data, settings: { ...get().data.settings, layoutProfile, showRightPanel } }
    set({ data }); queueLibrarySave(data, set)
  },

  setBackgroundImage: (backgroundImage) => {
    const current = get().data
    const data = { ...current, settings: { ...current.settings, backgroundImage: undefined, backgrounds: { ...current.settings.backgrounds, images: { ...current.settings.backgrounds.images, default: backgroundImage } } } }
    set({ data }); queueLibrarySave(data, set)
  },

  setBackgroundSettings: (changes) => {
    const current = get().data
    const backgrounds = { ...current.settings.backgrounds, ...changes, images: { ...current.settings.backgrounds.images, ...changes.images } }
    const data = { ...current, settings: { ...current.settings, backgrounds, backgroundImage: undefined } }
    set({ data }); queueLibrarySave(data, set)
  },

  setAiSettings: (changes) => { const current = get().data; const data = { ...current, settings: { ...current.settings, ai: { ...current.settings.ai, ...changes } } }; set({ data }); queueLibrarySave(data, set) },
  setWebSearchSettings: (changes) => { const current = get().data; const data = { ...current, settings: { ...current.settings, webSearch: { ...current.settings.webSearch, ...changes } } }; set({ data }); queueLibrarySave(data, set) },
  setBackupSettings: (changes) => { const current = get().data; const data = { ...current, settings: { ...current.settings, backup: { ...current.settings.backup, ...changes } } }; set({ data }); queueLibrarySave(data, set) },
  setSecuritySettings: (changes) => { const current = get().data; const data = { ...current, settings: { ...current.settings, security: { ...current.settings.security, ...changes } } }; set({ data }); queueLibrarySave(data, set) },
  setTrustSettings: (changes) => { const current = get().data; const data = { ...current, settings: { ...current.settings, trust: { ...current.settings.trust, ...changes } } }; set({ data }); queueLibrarySave(data, set) },
  moveNavigation: (view, direction) => {
    const current = get().data
    const navigationOrder = [...current.settings.navigationOrder]
    const index = navigationOrder.indexOf(view)
    const target = index + direction
    if (index < 0 || target < 0 || target >= navigationOrder.length) return
    ;[navigationOrder[index], navigationOrder[target]] = [navigationOrder[target], navigationOrder[index]]
    const data = { ...current, settings: { ...current.settings, navigationOrder } }
    set({ data }); queueLibrarySave(data, set)
  },

  toggleModule: (moduleId) => {
    const current = get().data
    const module = current.settings.modules.find((item) => item.id === moduleId)
    if (!module?.available) return
    const modules = current.settings.modules.map((item) => item.id === moduleId ? { ...item, enabled: !item.enabled } : item)
    const hidesActiveView = module.enabled && (
      (moduleId === 'writing' && ['writing', 'diary', 'people', 'places', 'timeline', 'assets'].includes(current.session.activeView))
      || (moduleId === 'music' && current.session.activeView === 'music')
      || (moduleId === 'answerBook' && current.session.activeView === 'answerBook')
      || (moduleId === 'truth' && current.session.activeView === 'truth')
      || (moduleId === 'fortune' && current.session.activeView === 'fortune')
      || (moduleId === 'experiences' && current.session.activeView === 'experiences')
      || (moduleId === 'ideas' && current.session.activeView === 'ideas')
    )
    const session = hidesActiveView
      ? { ...current.session, activeView: 'home' as const }
      : current.session
    const data = { ...current, settings: { ...current.settings, modules }, session }
    set({ data }); queueLibrarySave(data, set)
  },

  toggleFocusMode: () => {
    const data = { ...get().data, session: { ...get().data.session, focusMode: !get().data.session.focusMode } }
    set({ data }); queueLibrarySave(data, set)
  },

  updateChapterSession: (chapterId, cursor, scroll) => {
    const current = get().data
    const data = { ...current, session: { ...current.session, cursorByChapter: { ...current.session.cursorByChapter, [chapterId]: cursor }, scrollByChapter: { ...current.session.scrollByChapter, [chapterId]: scroll } } }
    set({ data }); queueLibrarySave(data, set)
  },

  saveRecoveryDraft: async (chapterId, content, plainText) => {
    const work = get().data.works.find((item) => item.id === get().data.chapters[chapterId]?.workId)
    if (!work || work.encrypted) return
    const draft: RecoveryDraft = { chapterId, content, plainText, updatedAt: new Date().toISOString() }
    set((state) => ({ recoveryDrafts: { ...state.recoveryDrafts, [chapterId]: draft } }))
    await writeDraft(() => libraryRepository.saveDraft(draft))
  },

  restoreRecoveryDraft: (chapterId) => {
    const draft = get().recoveryDrafts[chapterId]
    const chapter = get().data.chapters[chapterId]
    if (!draft || !chapter) return
    const data = { ...get().data, chapters: { ...get().data.chapters, [chapterId]: { ...chapter, content: draft.content, plainText: draft.plainText } } }
    set({ data })
  },

  discardRecoveryDraft: async (chapterId) => {
    await writeDraft(() => libraryRepository.clearDraft(chapterId))
    set((state) => { const recoveryDrafts = { ...state.recoveryDrafts }; delete recoveryDrafts[chapterId]; return { recoveryDrafts } })
  },
}))
