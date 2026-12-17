// @vitest-environment node
import {expect,it,vi} from 'vitest'
import {FILE_LIMIT} from "@yiyu/sync"
import {downloadTarget,downloadRequest,readDownload} from "./downloadCandidate"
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

it.each([
  ['把手机上下载文件夹第一个文件发过来',''],
  ['麻烦帮我把手机上下载文件夹第一个文件发过来！',''],
  ['下载文件夹第一个',''],
  ['把手机下载文件夹内的第一个文件传过来',''],
  ['把手机下载文件夹里的第一个文件传过来',''],
  ['从手机的“下载”里取第一个文件传过来',''],
  ['向手机请求下载里的第一份文件',''],
  ['让手机把下载里第一个文件发我',''],
  ['下载目录中最新修改的文件',''],
  ['把手机上下载目录里的数学-3.docx发给我','数学-3.docx'],
  ['将平板的Download里的「实验 1.pdf」传到电脑','实验 1.pdf'],
  ['下载报告.pdf','下载报告.pdf'],
  ['report.zip','report.zip'],
])('locates a single requested download for %s',(goal,target)=>{
  expect(downloadTarget(goal)).toBe(target)
})
it.each([
  '请给我一个文件','下载里的第二个文件','下载中的第一张照片','下载里的第一份文档','桌面第一个文件',
  '下载里最新的 PDF 文件','下载里最大文件','下载里的../secret.txt','download\\..\\outside.docx',
  'file:///Download/sample.txt','下载文件夹里.隐藏.pdf','下载文件夹里可疑\u202Ecod.exe','下载里没完.part',
  '下载里的第一个文件和第二个文件','下载里a.pdf、b.pdf','下载里的链接:https://example.org/文件.zip',
])('leaves ambiguous, unsafe or unsupported requests for the picker: %s',goal=>{
  expect(downloadTarget(goal)).toBeUndefined()
})

it('binds the confirmed bytes to a single pending request and requester',async()=>{
  const {B,row,id}=await request()
  const bridge = fakeBridge()
  const candidate = { ticket:crypto.randomUUID(), request:downloadRequest(B,row)!, name:'报告.txt',size:5,modified:1000 }
  const signal=new AbortController().signal
  await expect(readDownload(bridge,B,{...row,route:{...row.route,id:crypto.randomUUID()}},candidate,signal)).rejects.toThrow()
  await expect(readDownload(bridge,B,row,{...candidate,request:'other'},signal)).rejects.toThrow()
  await expect(readDownload(bridge,B,row,{...candidate,size:FILE_LIMIT+1},signal)).rejects.toThrow()
  expect(bridge.linkReadDownload).not.toHaveBeenCalled()
  const file=await readDownload(bridge,B,row,candidate,signal)
  expect(await file.text()).toBe('hello')
  expect(bridge.linkReadDownload).toHaveBeenCalledWith(candidate.ticket,candidate.request,0)
  expect((await B.row(id))?.attachment).toBeUndefined()
  await respondWithFile(B,row,file)
  expect((await B.row(id))?.attachment).toBeTruthy()
  await expect(readDownload(bridge,B,row,candidate,signal)).rejects.toThrow()
  expect(bridge.linkReadDownload).toHaveBeenCalledTimes(1)
})
it('discards short reads, interrupted reads and revoked permission without publishing',async()=>{
  const {B,row,id}=await request()
  const bridge=fakeBridge()
  const candidate={ticket:crypto.randomUUID(),request:downloadRequest(B,row)!,name:'讲义.pdf',size:6,modified:1000}
  const controller=new AbortController()
  await expect(readDownload(bridge,B,row,candidate,controller.signal)).rejects.toThrow('无法读取')
  const inFlight=readDownload(bridge,B,row,{...candidate,size:5},controller.signal)
  controller.abort()
  await expect(inFlight).rejects.toThrow()
  bridge.linkDownloadAccess.mockReturnValue('denied')
  await expect(readDownload(bridge,B,row,candidate,new AbortController().signal)).rejects.toThrow()
  expect(bridge.linkReadDownload).toHaveBeenCalledTimes(2)
  expect(bridge.linkDropDownload).toHaveBeenCalledTimes(3)
  expect((await B.row(id))?.attachment).toBeUndefined()
})

function fakeBridge(){
  return {
    linkDownloadAccess:vi.fn(()=>'granted'),openLinkDownloadSettings:vi.fn(),
    linkFindDownload:vi.fn(),linkReadDownload:vi.fn(()=>btoa('hello')),linkDropDownload:vi.fn(),
  }
}
