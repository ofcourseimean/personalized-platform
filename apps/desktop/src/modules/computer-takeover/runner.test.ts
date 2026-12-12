import { afterEach, describe, expect, it, vi } from 'vitest'
import { TakeoverRunner } from './runner'
import { TakeoverProposalError, type TakeoverDecision } from './model'
import { takeoverActionLimit, type TakeoverAction, type TakeoverObservation, type TakeoverProgress } from './types'

const observation: TakeoverObservation = { revision: 1, windowTitle: '测试窗口', controls: [{ id: 'e0', name: '搜索', automationId: 'Search', controlType: 50004, canFill: true, canInvoke: false }], truncated: false }
const action: TakeoverDecision = { type: 'action', action: { elementId: 'e0', operation: 'fill', text: '报告' } }
const done: TakeoverDecision = { type: 'result', status: 'observed', evidence: '搜索结果已出现' }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
function fixture(decisions: TakeoverDecision[] = [action, done]) {
  const progress: TakeoverProgress[] = []
  const native = { begin: vi.fn(async () => 's1'), observe: vi.fn(async () => observation), act: vi.fn(async (_session: string, _revision: number, _action: TakeoverAction, _confirmed: boolean) => ({ verified: true })), end: vi.fn(async () => undefined) }
  const decide = vi.fn(async (_observation: TakeoverObservation, _context: string, _signal: AbortSignal) => decisions.shift() ?? done)
  const assertAllowed = vi.fn()
  const runner = new TakeoverRunner({ windowId: 'w1', control: true, native, decide, assertAllowed, progress: value => progress.push(value) })
  return { runner, native, decide, assertAllowed, progress }
}
afterEach(() => vi.restoreAllMocks())
describe('bounded takeover loop', () => {
  it('reports metadata as awaiting user review and does not turn later cleanup into a new failure', async () => {
    const result = vi.fn()
    const f = fixture()
    const runner = new TakeoverRunner({ windowId: 'w1', control: true, native: f.native, decide: f.decide, assertAllowed: f.assertAllowed, progress: () => {}, result })
    await runner.start(); await runner.stop()
    expect(result).toHaveBeenCalledExactlyOnceWith('awaiting_review', 1)
  })
  it('observes, acts once, re-observes, and releases its lease', async () => {
    const f = fixture(); await f.runner.start()
    expect(f.native.act).toHaveBeenCalledExactlyOnceWith('s1', 1, action.type === 'action' ? action.action : {}, false)
    expect(f.native.observe).toHaveBeenCalledTimes(2)
    expect(f.native.end).toHaveBeenCalledWith('s1')
    expect(f.progress.at(-1)?.phase).toBe('finished')
  })
  it('rechecks authority after the model returns', async () => {
    const f = fixture(); let denied = false
    f.assertAllowed.mockImplementation(() => { if (denied) throw new Error('revoked') })
    f.decide.mockImplementation(async () => { denied = true; return action })
    await f.runner.start()
    expect(f.native.act).not.toHaveBeenCalled()
    expect(f.progress.at(-1)?.message).toBe('revoked')
  })
  it('reobserves a new dialog after a proven pre-dispatch failure and uses only the new control', async () => {
    const dialog = { ...observation, revision: 2, windowKind: 'owned_dialog' as const,
      controls: [{ ...observation.controls[0], id: 'e1' }] }
    const next: TakeoverDecision = { type: 'action', action: { operation: 'fill', text: '报告', elementId: 'e1' } }
    const f = fixture([action, next, done])
    f.native.observe.mockResolvedValueOnce(observation).mockResolvedValueOnce(dialog).mockResolvedValueOnce(dialog)
    f.native.act.mockRejectedValueOnce(new Error('TAKEOVER_WINDOW_CHANGED_BEFORE_ACTION'))
    await f.runner.start()
    expect(f.native.act).toHaveBeenCalledTimes(1)
    expect(f.progress.at(-1)?.phase).toBe('waiting')
    await f.runner.confirmAction()
    expect(f.native.act.mock.calls.map(([, revision, action]) => [revision, action.elementId])).toEqual([[1, 'e0'], [2, 'e1']])
    expect(f.progress.at(-1)?.actions).toBe(1)
  })
  it('shows a local window preview after a handoff without sending the result back to the model', async () => {
    const f = fixture([{ type: 'result', status: 'handoff', evidence: '界面控件不足' }])
    const visual = vi.fn(async () => ({ revision: observation.revision, image: 'data:image/bmp;base64,Qk0=' }))
    const progress: TakeoverProgress[] = []
    const runner = new TakeoverRunner({ windowId: 'w1', control: true, native: { ...f.native, visual },
      decide: f.decide, assertAllowed: f.assertAllowed, progress: value => progress.push(value) })
    await runner.start()
    expect(visual).toHaveBeenCalledWith('s1', observation.revision)
    expect(f.decide).toHaveBeenCalledOnce()
    expect(progress.at(-1)?.localPreview).toBe('data:image/bmp;base64,Qk0=')
  })
  it('ignores a late model action after stop', async () => {
    const f = fixture(); const response = deferred<TakeoverDecision>()
    f.decide.mockReturnValue(response.promise)
    const work = f.runner.start(); await vi.waitFor(() => expect(f.decide).toHaveBeenCalled())
    await f.runner.stop(); response.resolve(action); await work
    expect(f.native.act).not.toHaveBeenCalled()
    expect(f.progress.at(-1)?.phase).toBe('stopped')
  })
  it('continues only after the paused request settles, using a fresh lease and observation', async () => {
    const f = fixture(); const response = deferred<TakeoverDecision>()
    f.decide.mockReturnValueOnce(response.promise).mockResolvedValue(done)
    const work = f.runner.start(); await vi.waitFor(() => expect(f.decide).toHaveBeenCalled())
    await f.runner.pause(); const resume = f.runner.resume(); response.resolve(action)
    await work; await resume
    expect(f.native.begin).toHaveBeenCalledTimes(2)
    expect(f.native.observe).toHaveBeenCalledTimes(2)
    expect(f.native.act).not.toHaveBeenCalled()
    expect(f.progress.at(-1)?.phase).toBe('finished')
  })
  it('does not retry a possibly dispatched failed write', async () => {
    const f = fixture(); f.native.act.mockRejectedValue(new Error('timeout after dispatch'))
    await f.runner.start()
    expect(f.native.act).toHaveBeenCalledTimes(1)
    expect(f.progress.at(-1)?.phase).toBe('error')
    expect(f.native.end).toHaveBeenCalled()
  })
  it('reobserves an unverified fill and stops subsequent actions until the user checks it', async () => {
    const next: TakeoverDecision = { type: 'action', action: { elementId: 'e1', operation: 'invoke' } }
    const f = fixture([action, next])
    f.native.act.mockResolvedValueOnce({ verified: false })
    await f.runner.start()
    expect(f.native.act).toHaveBeenCalledTimes(1)
    expect(f.native.observe).toHaveBeenCalledTimes(2)
    expect(f.decide.mock.calls[1][1]).toContain('只观察当前窗口')
    expect(f.progress.at(-1)?.message).toContain('尚未确认')
  })
  it('requires separate confirmation for exactly the pending control', async () => {
    const f = fixture(); f.native.act.mockRejectedValueOnce(new Error('TAKEOVER_ACTION_CONFIRMATION_REQUIRED'))
    await f.runner.start()
    expect(f.progress.at(-1)?.phase).toBe('waiting')
    expect(f.native.end).not.toHaveBeenCalled()
    await f.runner.confirmAction()
    expect(f.native.act.mock.calls[1]).toEqual(['s1', 1, action.type === 'action' ? action.action : {}, true])
    expect(f.native.end).toHaveBeenCalled()
  })
  it('uses its action budget and inspects the result of the last action', async () => {
    const f = fixture(Array(20).fill(action))
    let page = 0
    f.native.observe.mockImplementation(async () => ({ ...observation, windowTitle: '第' + ++page + '页' }))
    await f.runner.start()
    expect(f.native.act).toHaveBeenCalledTimes(takeoverActionLimit)
    expect(f.decide).toHaveBeenCalledTimes(takeoverActionLimit + 1)
    expect(f.native.observe).toHaveBeenCalledTimes(takeoverActionLimit + 1)
    expect(f.progress.at(-1)?.message).toContain('操作上限')
  })
  it('expires before applying a late response', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0); const f = fixture()
    f.decide.mockImplementation(async () => { clock.mockReturnValue(181000); return action })
    await f.runner.start()
    expect(f.native.act).not.toHaveBeenCalled()
    expect(f.progress.at(-1)?.phase).toBe('error')
  })
  it('uses a fresh observation for a single malformed proposal without premature dispatch', async () => {
    const f = fixture()
    f.decide.mockRejectedValueOnce(new TakeoverProposalError('上一轮引用无效'))
    const fresh = { ...observation, revision: 8 }
    f.native.observe.mockResolvedValueOnce(observation).mockResolvedValue(fresh)
    await f.runner.start()
    expect(f.native.act).toHaveBeenCalledExactlyOnceWith('s1', 8, action.type === 'action' ? action.action : {}, false)
    expect(f.decide.mock.calls[1][1]).toContain('根据新观察')
  })
  it('cannot revive a stopped runner by clicking old continue/confirm controls', async () => {
    const f = fixture(); await f.runner.stop(); await f.runner.resume(); await f.runner.confirmAction()
    expect(f.native.begin).not.toHaveBeenCalled(); expect(f.native.act).not.toHaveBeenCalled()
  })
  it('serializes repeated continue clicks while the previous model request settles', async () => {
    const f = fixture(); const response = deferred<TakeoverDecision>()
    f.decide.mockReturnValueOnce(response.promise).mockResolvedValue(done)
    const work = f.runner.start(); await vi.waitFor(() => expect(f.decide).toHaveBeenCalled())
    await f.runner.pause(); const a = f.runner.resume(); const b = f.runner.resume()
    response.resolve(action); await Promise.all([work, a, b])
    expect(f.native.begin).toHaveBeenCalledTimes(2); expect(f.native.act).not.toHaveBeenCalled()
  })
})

it('requires review for direct model text across windows and shares only an opaque fact reference', async () => {
  const windows = [{ index: 0, title: '资料' }, { index: 1, title: '搜索' }]
  const first = { ...observation, windows, windowIndex: 0 }
  const second = { ...observation, windows, windowIndex: 1, revision: 3, controls: [{ ...observation.controls[0], id: 'e7' }] }
  const f = fixture([
    { type: 'switch', windowIndex: 1, evidence: '报告编号 42' },
    { type: 'action', action: { operation: 'fill', elementId: 'e7', text: '42' } },
    done,
  ])
  f.native.observe.mockResolvedValueOnce(first).mockResolvedValue(second)
  const switchWindow = vi.fn(async () => ({ windowIndex: 1, foreground: false }))
  const visual = vi.fn()
  const progress: TakeoverProgress[] = []
  const runner = new TakeoverRunner({
    windowId:'w1', scope: { additionalWindowIds: ['w2'], foreground: false }, control: true,
    native: { ...f.native, switchWindow, visual }, progress: value => progress.push(value), assertAllowed: f.assertAllowed, decide: f.decide,
  })
  await runner.start()
  expect(switchWindow).toHaveBeenCalledExactlyOnceWith('s1', 1, 1)
  expect(f.native.act).not.toHaveBeenCalled()
  expect(progress.at(-1)).toMatchObject({ phase: 'waiting', pending: { text: '42' }, target: '搜索' })
  expect(f.decide).toHaveBeenNthCalledWith(2, second, expect.stringContaining('fact-1'), expect.any(AbortSignal))
  expect(f.decide.mock.calls[1][1]).not.toContain('报告编号 42')
  await runner.confirmAction()
  expect(f.native.act).toHaveBeenCalledExactlyOnceWith('s1', 3, { elementId: 'e7', operation: 'fill', text: '42' }, true)
  expect(visual).not.toHaveBeenCalled()
})

it('pauses a multi-window task without rebinding its window selection', async () => {
  const f = fixture()
  const waiting = deferred<TakeoverDecision>()
  f.decide.mockReturnValueOnce(waiting.promise).mockResolvedValue(done)
  const suspend = vi.fn(async () => {})
  const runner = new TakeoverRunner({
    windowId:'w1', scope: { additionalWindowIds: ['w2'], foreground: false }, control: true,
    native: { ...f.native, suspend }, progress: () => {}, assertAllowed: f.assertAllowed, decide: f.decide,
  })
  const first = runner.start()
  await vi.waitFor(() => expect(f.decide).toHaveBeenCalledOnce())
  await runner.pause()
  const resuming = runner.resume()
  waiting.resolve(action)
  await Promise.all([first, resuming])
  expect(suspend).toHaveBeenCalledExactlyOnceWith('s1')
  expect(f.native.begin).toHaveBeenCalledOnce()
  expect(f.native.observe).toHaveBeenCalledTimes(2)
  expect(f.native.act).not.toHaveBeenCalled()
  expect(f.native.end).toHaveBeenCalledExactlyOnceWith('s1')
})

it('waits for a slow window and stops before dispatching the same action twice', async () => {
  const f = fixture([action, action, action])
  let revision = 0
  f.native.observe.mockImplementation(async () => ({ ...observation, revision: ++revision }))
  await f.runner.start()
  expect(f.native.act).toHaveBeenCalledTimes(1)
  expect(f.native.observe).toHaveBeenCalledTimes(3)
  expect(f.progress.at(-1)?.message).toContain('停止重复')
  expect(f.decide.mock.calls.at(-1)?.[1]).not.toContain('报告')
})

it('resolves a cross-window quote locally, with one confirmation and no clipboard',async()=>{
  const windows = [{index:0,title:'资料'},{index:1,title:'搜索'}]
  const f=fixture([{type:'switch',windowIndex:1,evidence:'报告 42'},
    {type:'action',action:{elementId:'e0',operation:'fill'},factId:'fact-1'},done])
  f.native.observe.mockResolvedValueOnce({...observation,windows,windowIndex:0})
    .mockResolvedValue({...observation,windows,windowIndex:1,revision:3})
  const runner = new TakeoverRunner({windowId:'w1',scope:{additionalWindowIds:['w2'],foreground:false},control:true,
    native:{...f.native,switchWindow:async()=>({windowIndex:1,foreground:false})},progress:()=>{},assertAllowed:f.assertAllowed,decide:f.decide})
  await runner.start()
  expect(f.native.act).not.toHaveBeenCalled()
  expect(f.decide.mock.calls[1][1]).toContain('fact-1')
  await runner.confirmAction()
  expect(f.native.act).toHaveBeenCalledExactlyOnceWith('s1',3,{elementId:'e0',operation:'fill',text:'报告 42'},true)
})

it('bounds model waits without dispatching any input',async()=>{
  vi.useFakeTimers()
  const f=fixture(Array(4).fill({type:'wait'}))
  const run=f.runner.start()
  await vi.advanceTimersByTimeAsync(5000)
  await run
  expect(f.native.observe).toHaveBeenCalledTimes(4)
  expect(f.native.act).not.toHaveBeenCalled()
  expect(f.native.end).toHaveBeenCalledOnce()
})
