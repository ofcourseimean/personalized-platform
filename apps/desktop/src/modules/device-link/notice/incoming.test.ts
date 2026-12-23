// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setup } from '../linkTestFixture'
import { desktopNoticeHandler } from './incoming'

afterEach(() => vi.unstubAllGlobals())

describe('跨端快传灵动岛', () => {
  it('waits for the recipient, then shows one receipt across reconnect and duplicate acknowledgements', async () => {
    const { A, B, C, owner, mobile, aOffline } = await setup({ onBSave: async () => 'content://downloads/7' })
    const show = vi.fn()
    A.options.onIncomingEvent = desktopNoticeHandler(show)
    const file = await A.offer(mobile.device, new File(['demo'], '讲义.pdf'))
    await A.files.transfer(file)
    await A.tick()
    await B.tick()
    const ack = { type: 'file_status', file, state: 'verified', text: '不显示回执原文' } as const
    await C.control(owner.device, ack)
    await C.tick()
    await A.tick()
    expect(show).not.toHaveBeenCalled()
    aOffline(true)
    await B.files.transfer(file)
    await B.tick()
    expect(show).not.toHaveBeenCalled()
    aOffline(false)
    await A.tick()
    expect(show).toHaveBeenCalledWith('跨端快传', '随身手机 已接收文件', '讲义.pdf')
    await B.control(owner.device, ack)
    await B.tick()
    await A.tick()
    expect(show).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['D:/快传/讲义.pdf', '文件已保存'],
    [undefined, '已收到文件'],
  ])('distinguishes local publication from cached files (%s)', async (path, title) => {
    const { A, B, owner } = await setup({ onASave: async () => path })
    const show = vi.fn()
    A.options.onIncomingEvent = desktopNoticeHandler(show)
    const file = await B.offer(owner.device, new File(['demo'], '讲义.pdf'))
    await B.files.transfer(file)
    await B.tick()
    await A.tick()
    await vi.waitFor(() => expect(show).toHaveBeenCalledExactlyOnceWith('跨端快传', title, '讲义.pdf'))
    expect((await A.row(file))?.transfer).toBe('verified')
  })

  it.each(['cancelled', 'rejected'] as const)('does not announce a %s transfer as received', async state => {
    const { A, B, owner, mobile } = await setup()
    const show = vi.fn()
    A.options.onIncomingEvent = desktopNoticeHandler(show)
    const file = await A.offer(mobile.device, new File(['demo'], '讲义.pdf'))
    await A.tick()
    await B.control(owner.device, { type: 'file_status', file, state, text: '已收到文件' })
    await B.tick()
    await A.tick()
    expect((await A.row(file))?.transfer).toBe(state)
    expect(show).not.toHaveBeenCalled()
  })

  it('respects the notification switch without blocking file completion', async () => {
    const { A, B, mobile } = await setup()
    const show = vi.fn()
    A.options.onIncomingEvent = desktopNoticeHandler(show)
    const file = await A.offer(mobile.device, new File(['demo'], '讲义.pdf'))
    await A.files.transfer(file)
    await A.tick()
    await B.tick()
    await B.files.transfer(file)
    await B.tick()
    vi.stubGlobal('localStorage', { getItem: () => '{"desktopNotifyOnMessage":false}' })
    await A.tick()
    expect((await A.row(file))?.transfer).toBe('verified')
    expect(show).not.toHaveBeenCalled()
  })
})
