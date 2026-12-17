import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DeviceLinkClient, DeviceLinkRow } from '@yiyu/sync'
import { RequestedFileActions } from './RequestedFileActions'

const client = {
  options: { config: { space: 'space' } },
  getSnapshot: () => ({ peers: [{ id: 'desktop', identity: { publicKey: 'test' } }] }),
} as unknown as DeviceLinkClient

const request = (id: string): DeviceLinkRow => ({
  route: { v: 1, from: 'desktop', to: 'mobile', id, expires: Date.now() + 60000 },
  payload: { type: 'task', action: 'request_file', goal: '把手机上下载文件夹第一个文件发过来' },
  at: Date.now(), phase: 'waiting', autoDeferred: true,
})

afterEach(() => vi.unstubAllGlobals())

it('locally previews only metadata, discards stale lookups and keeps the picker on permission loss', () => {
  const native = {
    linkDownloadAccess: vi.fn(() => 'denied'),
    openLinkDownloadSettings: vi.fn(),
    linkFindDownload: vi.fn((_ticket: string, _request: string, _name: string) => {}),
    linkDropDownload: vi.fn(),
    linkReadDownload: vi.fn(),
  }
  vi.stubGlobal('YiyuMobile', native)
  const run = vi.fn()
  const props = { client, run, disabled: false, android: true, peerName: '电脑' }
  const { rerender } = render(<RequestedFileActions {...props} row={request('one')} />)
  expect(native.linkFindDownload).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('授权查找下载目录'))
  expect(native.openLinkDownloadSettings).toHaveBeenCalledOnce()
  native.linkDownloadAccess.mockReturnValue('granted')
  act(() => { window.dispatchEvent(new Event('yiyu-link-resume')) })
  const [first, route, target] = native.linkFindDownload.mock.calls[0]
  expect(JSON.parse(route)).toMatchObject({ id: 'one', from: 'desktop', to: 'mobile', space: 'space' })
  expect(target).toBe('')
  rerender(<RequestedFileActions {...props} row={request('two')} />)
  expect(native.linkDropDownload).toHaveBeenCalledWith(first)
  const preview = (ticket: string) => act(() => {
    const detail = { ticket, name: '报告.pdf', size: 400, modified: Date.now() }
    window.dispatchEvent(new CustomEvent('yiyu-download', { detail }))
  })
  preview(first)
  expect(screen.queryByText('报告.pdf')).toBeNull()
  preview(native.linkFindDownload.mock.calls[1][0])
  expect(screen.getByText('报告.pdf')).toBeVisible()
  const button = screen.getByRole('button', { name: /确认发给.*电脑/ })
  fireEvent.click(button) // Synthetic click must not approve an automatic candidate.
  expect(native.linkReadDownload).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
  native.linkDownloadAccess.mockReturnValue('denied')
  act(() => { window.dispatchEvent(new Event('yiyu-link-resume')) })
  expect(screen.queryByText('报告.pdf')).toBeNull()
  expect(screen.getByText('选择文件')).toBeVisible()
  expect(screen.queryByText(/目录取最新/)).toBeNull()
  fireEvent.click(screen.getByText('选择文件'))
  act(() => { window.dispatchEvent(new Event('yiyu-link-pause')) })
  act(() => { window.dispatchEvent(new Event('yiyu-link-resume')) })
  expect(screen.getByText('授权查找下载目录')).toBeVisible()
})

it('recovers a failed scan, invalidates a background result, and allows a manual file to take precedence', () => {
  const native = {
    linkDownloadAccess: () => 'granted',
    linkFindDownload: vi.fn((_ticket: string) => {}),
    linkDropDownload: vi.fn(),
    linkReadDownload: vi.fn(),
  }
  vi.stubGlobal('YiyuMobile', native)
  const { container } = render(<RequestedFileActions client={client} row={request('one')} android
    peerName="电脑" disabled={false} run={vi.fn()} />)
  expect(container.querySelector('input[accept="application/x-yiyu-latest-document"]')).toBeNull()
  const result = (i: number, data: object) => act(() => {
    const detail = { ticket: native.linkFindDownload.mock.calls[i][0], ...data }
    window.dispatchEvent(new CustomEvent('yiyu-download', { detail }))
  })
  result(0, { reason: 'storage' })
  expect(screen.getByText(/系统未能读取 Download/)).toBeVisible()
  expect(screen.getByText('管理文件访问权限')).toBeVisible()
  fireEvent.click(screen.getByText('重新查找下载文件'))
  result(1, { reason: 'tie' })
  expect(screen.getByText(/同为最新/)).toBeVisible()
  fireEvent.click(screen.getByText('重新查找下载文件'))
  act(() => { window.dispatchEvent(new Event('yiyu-link-pause')) })
  const preview = { name: '报告.pdf', size: 400, modified: Date.now() }
  result(2, preview)
  expect(screen.queryByText('报告.pdf')).toBeNull()
  act(() => { window.dispatchEvent(new Event('yiyu-link-resume')) })
  result(3, preview)
  expect(screen.getByText('报告.pdf')).toBeVisible()
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['ok'], '手选.pdf')] } })
  act(() => { window.dispatchEvent(new Event('focus')) })
  expect(screen.getByText('手选.pdf')).toBeVisible()
  expect(screen.queryByText('报告.pdf')).toBeNull()
  expect(native.linkReadDownload).not.toHaveBeenCalled()
})

it('keeps a single-file fallback for a build without the private permission', () => {
  vi.stubGlobal('YiyuMobile', { linkDownloadAccess: () => 'unsupported', linkFindDownload: vi.fn() })
  render(<RequestedFileActions client={client} row={request('one')} android peerName="电脑" disabled={false} run={vi.fn()} />)
  expect(screen.getByText('选择文件')).toBeVisible()
  expect(screen.queryByText(/授权查找|目录取最新/)).toBeNull()
})
