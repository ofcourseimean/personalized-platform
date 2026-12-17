// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { setup } from './linkTestFixture'
import { awaitingFile, respondWithFile } from './requestedFile'
import { downloadPermissionHint, fileRequestHint } from './fileRequestHint'

const goal = '把手机上下载文件夹第一个文件发过来'
it('sends a permission hint without disclosing a filename or consuming the choice', async () => {
  const { A, B, mobile } = await setup({ onBTask: async task => fileRequestHint(task.goal, () => 'denied') })
  const id = await A.send(mobile.device, { type: 'task', action: 'request_file', goal })
  await A.flushOutbox()
  await B.tick()
  await vi.waitFor(async () => expect((await B.row(id))?.autoDeferred).toBe(true))
  await B.flushOutbox()
  await A.tick()
  expect((await A.row(id))?.answer).toBe(downloadPermissionHint)
  const row = (await B.row(id))!
  expect(awaitingFile(row, mobile.device)).toBe(true)
  expect(row.owner).toBeUndefined()
  await respondWithFile(B, row)
  expect((await B.row(id))?.phase).toBe('cancelled')
  expect(B.getSnapshot().rows.some(item => item.payload.type === 'file')).toBe(false)
})
it('only offers the private Android permission for a supported download request', () => {
  expect(fileRequestHint(goal, () => 'granted')).toBeUndefined()
  expect(fileRequestHint(goal, () => 'unsupported')).toBeUndefined()
  expect(fileRequestHint('把相册第一张照片传来', () => 'denied')).toBeUndefined()
})
