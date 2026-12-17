// @vitest-environment node
import {expect,it,vi} from 'vitest'
import {setup} from './linkTestFixture'
import {awaitingFile,respondWithFile,invalidSelection} from './requestedFile'

async function request(){
  const saved=vi.fn(async(name:string, blob:Blob)=>({name,content:await blob.text()}))
  const ctx=await setup({onBTask:async()=>undefined,onASave:async (name,blob)=>{await saved(name,blob);return 'test/'+name}})
  const {A,B,mobile}=ctx
  const id=await A.send(mobile.device,{type:'task',action:'request_file',goal:'下载里的第一个文件'})
  await A.flushOutbox()
  await B.tick()
  await vi.waitFor(async()=>expect((await B.row(id))?.autoDeferred).toBe(true))
  const row=(await B.row(id))!
  expect(awaitingFile(row,mobile.device)).toBe(true)
  return {...ctx,id,row,saved}
}

it('returns only the approved document through a real encrypted request and checks the bound receipt',async()=>{
  const {A,B,C,id,row,saved}=await request()
  const file=new File(['hello'],'报告.txt',{type:'text/plain'})
  await respondWithFile(B,row,file)
  await B.flushOutbox()
  await A.tick()
  const attachment=(await B.row(id))!.attachment!
  expect(attachment).toBeTruthy()
  await vi.waitFor(async()=>expect((await A.row(attachment))?.transfer).toBe('verified'))
  expect(saved).toHaveBeenCalledTimes(1)
  expect(await saved.mock.results[0].value).toEqual({name:'报告.txt',content:'hello'})
  const status=await A.taskProgress(id)
  expect(status.task.phase).toBe('completed')
  expect(status.file?.savedPath).toBe('test/报告.txt')
  await C.tick()
  expect(await C.row(attachment)).toBeUndefined()
  await expect(respondWithFile(B,row,file)).rejects.toThrow()
})
it('decline does not publish a file',async()=>{
  const {B,row,id}=await request()
  await respondWithFile(B,row)
  expect((await B.row(id))?.phase).toBe('cancelled')
  expect(B.getSnapshot().rows.some(item=>item.payload.type==='file')).toBe(false)
})
it('rejects expired, revoked and incomplete file choices',async()=>{
  const {A,B,row,id}=await request()
  expect(invalidSelection(new File([],'empty'))).toBeTruthy()
  expect(invalidSelection(new File(['unfinished'],'demo.crdownload'))).toBeTruthy()
  expect(awaitingFile({...row,route:{...row.route,expires:1}},row.route.to)).toBe(false)
  await A.cancel(id)
  await A.flushOutbox()
  await B.tick()
  await expect(respondWithFile(B,row,new File(['hello'],'demo.txt'))).rejects.toThrow()
  expect(B.getSnapshot().rows.some(item=>item.payload.type==='file')).toBe(false)
})
