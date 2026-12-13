import type { LibraryData } from '../../domain/models'

export function continueWriting(data: LibraryData) {
  const works = data.works.filter(work => !work.deletedAt)
  const accessible = works.filter(work => !work.locked)
  const lastEdited = data.session.lastEditedChapter && data.chapters[data.session.lastEditedChapter.id]
  const lastEditedWork = lastEdited && !lastEdited.deletedAt && accessible.find(work => work.id === lastEdited.workId)
  const work = lastEditedWork || accessible.find(item => item.id === data.session.activeWorkId)
    || accessible.find(item => item.chapterIds.some(id => data.chapters[id] && !data.chapters[id].deletedAt))
    || accessible[0] || works[0]
  const chapters = work?.locked ? [] : Object.values(data.chapters).filter(chapter => chapter.workId === work?.id && !chapter.deletedAt)
  const chapter = lastEditedWork && lastEdited || chapters.find(item => item.id === data.session.activeChapterId)
    || [...chapters].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
  const words = chapters.reduce((total, item) => total + item.wordCount, 0)
  const progress = work && work.targetWords > 0 ? Math.min(100, Math.round(words / work.targetWords * 100)) : 0
  return { work, chapter, words, progress }
}
