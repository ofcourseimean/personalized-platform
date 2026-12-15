// @vitest-environment-options {"url":"https://learn.tsinghua.edu.cn/"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { readManagedAssignments } from './assignments'
import { assignmentListRequest, studentAssignments } from '../../../../browser-runtime/learning-assignments.mjs'

const origin = 'https://learn.tsinghua.edu.cn'
const mock = vi.hoisted(() => vi.fn())
vi.mock('../native', () => ({ browserNative: mock }))

const receipt = {
  origin, verified:true, privateBrowser:true,
  data:{accountKey:'b'.repeat(64), courses:1, failed:0, rows:[]},
}
beforeEach(() => {
  const data = createSeedLibrary()
  data.companion.permissions.internet = true
  data.companion.browser = {backend:'managed', enabled:true, sites:[origin]}
  useLibraryStore.setState({data})
  mock.mockReset().mockImplementation(async cmd => cmd === 'managed_browser_configure'
    ? {enabled:true, sites:[origin], mode:'background', epoch:42} : receipt)
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

it('confines the assignment read to the configured browser epoch', async () => {
  const allowed = vi.fn()
  const result = await readManagedAssignments(new AbortController().signal, allowed)
  expect(result).toEqual(receipt.data)
  expect(allowed).toHaveBeenCalledTimes(3)
  expect(mock).toHaveBeenLastCalledWith('managed_browser_assignments',{expectedEpoch:42})
})

it('rejects missing grants before IPC and discards a late snapshot on cancellation', async () => {
  const policy = useLibraryStore.getState().data.companion.browser!
  policy.sites = []
  const controller = new AbortController()
  await expect(readManagedAssignments(controller.signal,vi.fn())).rejects.toThrow('授权')
  expect(mock).not.toHaveBeenCalled()
  policy.sites = [origin]
  mock.mockImplementation(async cmd => {
    if (cmd === 'managed_browser_configure') return {enabled:true, sites:[origin], mode:'background', epoch:1}
    if (cmd === 'managed_browser_assignments') controller.abort()
    return receipt
  })
  await expect(readManagedAssignments(controller.signal,vi.fn())).rejects.toMatchObject({name:'AbortError'})
  expect(mock).toHaveBeenCalledWith('managed_browser_cancel')
})

it('limits POST reads to three exact list routes', () => {
  const post = (url:string) => assignmentListRequest({method:()=>'POST', resourceType:()=>'fetch', url:()=>url})
  const base = origin+'/b/wlxt/kczy/zy/student/'
  for (const path of ['zyListWj','zyListYjwg','zyListYpg']) expect(post(base+path+'?_csrf=local')).toBe(true)
  for (const path of ['tjzy','zyListWj/submit','zyListYpg?other=1']) expect(post(base+path+'?_csrf=local')).toBe(false)
  expect(post('https://example.com/b/wlxt/kczy/zy/student/zyListWj?_csrf=local')).toBe(false)
})

function fixture(mode:'ok'|'partial'|'expired'|'missing'|'conflict'|'submitted'|'late') {
  document.body.innerHTML = '<a class="user-log">本地用户</a><div class="fl up-img-info"><p></p><p><label>本地院系</label></p></div><a href="?x=1&amp;_csrf=LOCALONLY"></a>'
  const response = (value:unknown) => new Response(JSON.stringify(value), {headers:{'Content-Type':'application/json'}})
  const fetch = vi.fn(async (url:string, init:RequestInit) => {
    if (url.includes('getCurrentAndNextSemester')) return response({message:'success',result:{id:'2026-1'}})
    if (url.includes('loadCourseBySemesterId')) return response({message:'success',resultList:[{wlkcid:'a',kcm:'数学'},{wlkcid:'b',kcm:'物理'}]})
    const id = JSON.parse(String((init.body as FormData).get('aoData')))[0].value
    const group = new URL(url).pathname.split('/').pop()
    if (mode === 'expired' && id === 'b') return new Response('', {status:403})
    if (mode === 'partial' && id === 'b') return response({result:'success',object:{iTotalRecords:2,aaData:[]}})
    if (mode === 'missing') return response({result:'success'})
    if (mode==='submitted' && group === 'zyListWj') return response({result:'success',object:{aaData:[]}})
    const target = mode==='submitted' ? 'zyListYjwg' : 'zyListWj'
    return response({result:'success',object:{aaData:[{
      wlkcid:id, xszyid:mode === 'conflict' ? id : id+group, zyid:mode !== 'conflict' && group === target ? 'stable' : undefined,
      bt:mode==='late' && id==='a'?'作业补交':'作业', tjzt:mode==='late' && id==='b'?'需补提交':'', cj:'私有评分',
      jzsj:'2026-12-16T16:00:00Z', sfbj:group==='zyListWj' && id==='b' ? '是' : '否',
    }]}})
  })
  vi.stubGlobal('fetch',fetch)
  return fetch
}

it('reads current term, confirms each course against all three lists and keeps only assignment fields', async () => {
  const fetch = fixture('ok')
  const result = await studentAssignments()
  expect(fetch).toHaveBeenCalledTimes(8)
  expect(result).toMatchObject({courses:2,failed:0})
  if ('error' in result) throw Error(result.error)
  expect(result.rows.filter(item=>item.status==='submitted')).toHaveLength(4)
  expect(result.rows.filter(item=>item.status==='ignored')).toHaveLength(1)
  expect(result.rows.find(item=>item.status==='pending')).toMatchObject({courseId:'a',subject:'数学',date:'2026-12-17',time:'00:00'})
  expect(JSON.stringify(result)).not.toMatch(/LOCALONLY|私有评分|本地用户|本地院系/)
  fixture('partial')
  const partial = await studentAssignments()
  expect(partial).toMatchObject({accountKey:result.accountKey, courses:2,failed:1})
  if ('rows' in partial) expect(partial.rows.every(item=>item.courseId==='a')).toBe(true)
})

it.each(['expired','missing','conflict'] as const)('does not accept a %s snapshot',async mode => {
  fixture(mode)
  expect(await studentAssignments()).toEqual({error:mode === 'expired' ? 'login' : 'invalid'})
})

it('keeps the assignment identity after submission and ignores both late titles and status labels', async () => {
  fixture('ok')
  const first = await studentAssignments()
  fixture('submitted')
  const second = await studentAssignments()
  if ('error' in first || 'error' in second) throw Error('unexpected failure')
  expect(second.accountKey).toBe(first.accountKey)
  const original = first.rows.find(row => row.courseId === 'a' && row.status === 'pending')!
  expect(original.assignmentId).toBe('stable')
  expect(second.rows).toContainEqual(expect.objectContaining({courseId:'a',assignmentId:original.assignmentId,status:'submitted'}))
  fixture('late')
  const late = await studentAssignments()
  if ('error' in late) throw Error(late.error)
  expect(late.rows.every(row => row.status === 'ignored')).toBe(true)
})
