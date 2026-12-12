import {beforeEach, expect, it, vi} from 'vitest'
import {createSeedLibrary} from '../domain/seed'
import {libraryRepository} from '../infrastructure/libraryRepository'
import {useLibraryStore as store} from './useLibraryStore'
import {flushChapter,flushEdits,hasUncommittedEdits,stageEdit} from './chapterWrites'
import {withWriteReceipts} from './writeReceipts'

vi.mock('../infrastructure/libraryRepository',async original=>({
  ...await original<typeof import('../infrastructure/libraryRepository')>(),
  libraryRepository:{save:vi.fn(async()=>{}),saveDraft:vi.fn(async()=>{}),clearDraft:vi.fn(async()=>{})},
}))
beforeEach(()=>{
  store.setState({data:createSeedLibrary(),recoveryDrafts:{},saveStatus:'idle'})
  vi.clearAllMocks()
})
const doc={type:'doc',content:[{type:'paragraph'}]}
function edit(plainText:string) {
  const {data,saveChapter}=store.getState()
  const chapterId=data.session.activeChapterId
  stageEdit({chapterId,content:doc,plainText,save:saveChapter})
  return chapterId
}
it('commits the last keystroke on immediate chapter switch or exit, only once',async()=>{
  edit('a')
  const id=edit('ab')
  await Promise.all([flushChapter(id),flushEdits()])
  expect(store.getState().data.chapters[id].plainText).toBe('ab')
  expect(libraryRepository.save).toHaveBeenCalledTimes(1)
})
it('a late save never restores an older revision or clears a newer draft',async()=>{
  let finish!:()=>void
  vi.mocked(libraryRepository.save).mockImplementationOnce(()=>new Promise<void>(resolve=>{finish=resolve}))
  const id=edit('first')
  await store.getState().saveRecoveryDraft(id,doc,'first')
  expect(hasUncommittedEdits()).toBe(true)
  const old=flushChapter(id)
  expect(hasUncommittedEdits()).toBe(true)
  const revision=store.getState().data.chapters[id].revision
  edit('second')
  await flushChapter(id)
  await store.getState().saveRecoveryDraft(id,doc,'third')
  finish()
  await old
  expect(hasUncommittedEdits()).toBe(false)
  expect(store.getState().data.chapters[id]).toMatchObject({revision:revision+1,plainText:'second'})
  expect(store.getState().recoveryDrafts[id].plainText).toBe('third')
})
it('rejects a failed agent write and preserves recovery data',async()=>{
  const id=edit('changed')
  await store.getState().saveRecoveryDraft(id,doc,'changed')
  vi.mocked(libraryRepository.save).mockRejectedValueOnce(new Error('disk'))
  await expect(withWriteReceipts(()=>flushChapter(id))).rejects.toThrow('保存')
  expect(store.getState().saveStatus).toBe('error')
  expect(libraryRepository.clearDraft).not.toHaveBeenCalled()
})

it('locks every expired work even when two vaults expire together',async()=>{
  const {vaultRepository}=await import('../infrastructure/vaultRepository')
  const probe=vi.spyOn(vaultRepository,'isUnlocked').mockResolvedValue(false)
  try {
    const data=store.getState().data
    data.works=['one','two'].map(id=>({...data.works[0],id,encrypted:true,locked:false,vaultId:id,chapterIds:[]}))
    await store.getState().refreshVaultLocks()
    expect(store.getState().data.works.map(work=>work.locked)).toEqual([true,true])
  } finally {probe.mockRestore()}
})
