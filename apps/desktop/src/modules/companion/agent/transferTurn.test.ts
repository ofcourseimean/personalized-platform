import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { sendCompanionTurn } from '../companionConversation'
import { clearTransferTurn } from './transferChoices'
import { prepareTransferTurn } from './transferTurn'

const mocks = vi.hoisted(() => ({ active: vi.fn(), search: vi.fn(), read: vi.fn() }))
vi.mock('../../device-link/runtime', () => ({ getActiveDeviceLink: mocks.active, getRecentMirroredNotifications: () => [] }))
vi.mock('../../device-link/authorizedFiles', () => ({ findAuthorizedFiles: mocks.search, readAuthorizedFileAsFile: mocks.read }))
vi.mock('../../../infrastructure/libraryRepository', () => ({ libraryRepository: { save: vi.fn() } }))

const request = '把家教文件夹里的数学-3发到我手机上'
const phone = (name: string) => ({ id: name, name, identity: { publicKey: name, platform: 'android' }, seen: 0 })
const entry = (name: string, folder = '家教') => ({ path: 'D:/' + folder + '/' + name, name, size: 3, isDirectory: false })
const doc = entry('数学-3.docx')
const pdf = entry('数学-3-原卷逐题解答.pdf')
const permission = vi.fn()
const options = { conversationChannel: 'desktop' as const, requestPermission: permission, onTransientMessage: vi.fn() }
const view = { online: true, peers: [phone('Redmi')] }
const client = {
  tick: vi.fn(), getSnapshot: () => view, offer: vi.fn(), files: { transfer: vi.fn() },
  row: vi.fn(async () => ({ transfer: 'uploaded' })),
}

describe('outbound file choices', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    const data = createSeedLibrary()
    data.companion.computer.enabled = true
    useLibraryStore.setState({ data, temporaryCompanionWorkIds: [] })
    view.online = true
    view.peers = [phone('Redmi'), phone('小米Pad')]
    mocks.active.mockReturnValue(client)
    mocks.search.mockResolvedValue({ hits: [pdf, doc, entry(doc.name, '其他')], complete: true })
    mocks.read.mockImplementation(async (_path, name) => new File(['abc'], name))
    permission.mockResolvedValue(true)
    client.offer.mockResolvedValue('offer')
  })
  afterEach(() => { clearTransferTurn(); vi.useRealTimers() })

  it('resolves 第一个 locally against the displayed order even with old heartbeats and reordered hits', async () => {
    const list = await sendCompanionTurn(request, options)
    expect(list).toContain('1. 数学-3.docx')
    expect(list).toContain('2. 数学-3-原卷逐题解答.pdf')
    expect(list).not.toContain('其他')
    expect(mocks.search).toHaveBeenCalledWith('数学-3', expect.any(Function), '家教', {interactive:true})
    expect(mocks.read).not.toHaveBeenCalled()
    mocks.search.mockResolvedValue({ hits: [doc, pdf], complete: true })
    expect(await sendCompanionTurn('第一个', options)).toContain('等待「Redmi」接收')
    expect(permission.mock.calls[0][0].call.arguments).toMatchObject({ path: doc.path, device: 'Redmi' })
    expect(client.offer).toHaveBeenCalledWith('Redmi', expect.objectContaining({ name: doc.name }), undefined, expect.anything())
    expect(client.files.transfer).toHaveBeenCalledWith('offer', expect.anything())
    expect(options.onTransientMessage).toHaveBeenCalledTimes(4)
    expect(prepareTransferTurn('第一个', 'desktop:private', options)).toBeUndefined()
  })

  const turn = (text: string) => prepareTransferTurn(text, 'lane', options)?.()
  it('keeps device and file choices separate and respects refusal', async () => {
    view.peers.push(phone('Pixel'))
    expect(await turn(request)).toContain('2. Pixel')
    expect(await turn('第二台')).toContain('Pixel')
    permission.mockResolvedValue(false)
    expect(await turn('第一份')).toContain('未确认')
    expect(mocks.read).not.toHaveBeenCalled()
    expect(client.offer).not.toHaveBeenCalled()
  })

  it('does not send a substitute when the file disappears', async () => {
    await turn(request)
    mocks.search.mockResolvedValue({ hits: [pdf], complete: true })
    expect(await turn('第一个')).toContain('变化')
    expect(permission).not.toHaveBeenCalled()
  })

  it('rechecks the device key after approval', async () => {
    await turn(request)
    permission.mockImplementationOnce(async () => { view.peers[0].identity.publicKey = 'other'; return true })
    await turn('第一个')
    expect(mocks.read).not.toHaveBeenCalled()
    expect(client.offer).not.toHaveBeenCalled()
  })

  it('keeps selections within one lane, topic and time window', async () => {
    vi.useFakeTimers()
    await turn(request)
    expect(prepareTransferTurn('第一个', 'other', options)).toBeUndefined()
    expect(turn('查邮箱')).toBeUndefined()
    expect(turn('第一个')).toBeUndefined()
    await turn(request)
    vi.advanceTimersByTime(301_000)
    expect(turn('第一个')).toBeUndefined()
    expect(client.offer).not.toHaveBeenCalled()
  })

  it('distinguishes loss of hub connectivity from peer inactivity', async () => {
    view.online = false
    expect(await turn(request)).toContain('电脑暂时连不上云中枢')
    expect(mocks.search).not.toHaveBeenCalled()
  })
})
