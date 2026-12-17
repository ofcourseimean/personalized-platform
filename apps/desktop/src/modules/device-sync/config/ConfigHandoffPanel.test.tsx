import { DeviceSyncConnectionForm } from '../DeviceSyncConnectionForm'
import { act, cleanup, fireEvent, render, within, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConfigHandoff } from '@yiyu/sync'
import { ConfigHandoffPanel } from './ConfigHandoffPanel'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function fixture() {
  const tick = vi.fn(async (): Promise<[]> => [])
  const client = {
    tick,
    status: async () => ({ incoming: undefined, code: '', approvals: 0 }),
    sending: async () => [],
  } as unknown as ConfigHandoff
  return { client, tick }
}

describe('configuration handoff status', () => {
  it('shows the actual verification failure instead of claiming the hub needs updating', async () => {
    vi.useFakeTimers()
    const { client, tick } = fixture()
    tick.mockRejectedValueOnce(new Error('配置交接校验失败；没有应用设置。'))
    await act(async () => { render(<ConfigHandoffPanel client={client}/>) })
    expect(screen.getByText('配置交接校验失败；没有应用设置。')).toBeInTheDocument()
    expect(screen.queryByText(/确认中枢也已更新/)).not.toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(15000) })
    expect(screen.queryByText('配置交接校验失败；没有应用设置。')).not.toBeInTheDocument()
  })

  it('does not render unknown error objects or blame a server version', async () => {
    const { client, tick } = fixture()
    tick.mockRejectedValueOnce({ detail: 'fixture-not-for-display' })
    await act(async () => { render(<ConfigHandoffPanel client={client}/>) })
    expect(screen.getByText('配置交接暂不可用；现有配置保留。请稍后重试。')).toBeInTheDocument()
    expect(screen.queryByText(/fixture-not-for-display/)).not.toBeInTheDocument()
  })
})

it('requests model and voice together by default but allows opting out of either', async () => {
  const {client}=fixture()
  const request=vi.fn(async()=>{})
  Object.assign(client,{request})
  await act(async()=>{render(<ConfigHandoffPanel client={client}/>)})
  const apply=screen.getByRole('button',{name:'向已有设备申请沿用'})
  await act(async()=>{fireEvent.click(apply)})
  expect(request).toHaveBeenCalledWith(['model','voice'],true)
  fireEvent.click(screen.getByLabelText(/ElevenLabs/))
  await act(async()=>{fireEvent.click(apply)})
  expect(request).toHaveBeenLastCalledWith(['model'],true)
  fireEvent.click(screen.getByLabelText(/DeepSeek/))
  expect(apply).toBeDisabled()
})

it('passes both service scopes on invitation and allows pairing without requesting secrets',async()=>{
  const onConnect=vi.fn(async()=>false)
  render(<DeviceSyncConnectionForm working={false} onConnect={onConnect}/>)
  fireEvent.click(screen.getByRole('button',{name:'使用设备邀请'}))
  const submit=screen.getByRole('button',{name:'使用邀请连接'})
  const panel=within(submit.closest('.sync-connect-form') as HTMLElement)
  fireEvent.change(panel.getByLabelText('连接凭证'),{target:{value:'fixture'}})
  await act(async()=>{fireEvent.click(submit)})
  expect(onConnect).toHaveBeenCalledWith(expect.objectContaining({inherit:['model','voice']}))
  fireEvent.click(panel.getByLabelText(/DeepSeek/))
  fireEvent.click(panel.getByLabelText(/ElevenLabs/))
  await act(async()=>{fireEvent.click(submit)})
  expect(onConnect).toHaveBeenLastCalledWith(expect.objectContaining({inherit:[]}))
})
