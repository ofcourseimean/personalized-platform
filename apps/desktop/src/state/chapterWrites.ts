import type { JSONContent } from '@tiptap/react'
import { libraryRepository } from '../infrastructure/libraryRepository'
import type { LibraryStore } from './libraryStoreTypes'

type Edit = { chapterId: string; content: JSONContent; plainText: string; save: LibraryStore['saveChapter'] }
const pending = new Map<string, Edit & { editedAt: number }>()
const inFlight = new Set<Promise<boolean>>()
let drafts = Promise.resolve()

// Serialize disk draft changes so a late clear cannot remove newer text.
export function writeDraft(job: () => Promise<void>) {
  const result = drafts.then(job,job)
  drafts = result.catch(()=>undefined)
  return result
}
export function hasUncommittedEdits() { return pending.size > 0 || inFlight.size > 0 }
export function hasPendingChapter(id:string) { return pending.has(id) }
export function stageEdit(edit:Edit) { pending.set(edit.chapterId, { ...edit, editedAt: Date.now() }) }
export function flushChapter(id:string) {
  const edit = pending.get(id)
  if (!edit) return Promise.resolve(true)
  pending.delete(id)
  const result = edit.save(id, edit.content, edit.plainText, edit.editedAt).then(saved=>saved !== false,()=>false)
  inFlight.add(result)
  void result.then(()=>inFlight.delete(result))
  return result
}
export async function flushEdits() {
  for (const id of pending.keys()) void flushChapter(id)
  const results = await Promise.all(inFlight)
  await drafts
  return results.every(Boolean)
}
export async function clearCommittedDraft(id:string, get:()=>LibraryStore) {
  const draft = get().recoveryDrafts[id]
  if (!draft) return
  await writeDraft(async()=>{
    if (get().recoveryDrafts[id] === draft) await libraryRepository.clearDraft(id)
  })
  return draft
}
