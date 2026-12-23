import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../domain/seed'
import { emptyCompanionDesktopSnapshot } from './companionDesktop'
import { showcaseKeys, showcaseSelection } from './webmShowcase'
import { SHOWCASE_TOGGLE, useWebmShowcase } from './useWebmShowcase'

const native = vi.hoisted(() => ({ windows: vi.fn(), register: vi.fn(), stop: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))
vi.mock('@tauri-apps/api/window', () => ({ getAllWindows: native.windows }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async (_: string, end: () => void) => {
  native.stop.mockImplementation(end)
  return () => undefined
} }))
vi.mock('@tauri-apps/plugin-global-shortcut', () => ({ register: native.register, unregister: async () => undefined }))

function makeWindow(label: string, visible: boolean) {
  return { label, show: vi.fn(async () => {}), hide: vi.fn(async () => {}),
    setFocus: vi.fn(async () => {}), isVisible: async () => visible, isMinimized: async () => false }
}

describe('WebM showcase', () => {
  beforeEach(() => vi.clearAllMocks())
  it('keeps all eighteen keys unique and skips empty slots in either direction', () => {
    expect(new Set(Object.values(showcaseKeys)).size).toBe(18)
    const library = { idle: ['a', 'b'], celebrating: ['c'] }
    expect(showcaseSelection(library, 'Digit1')).toBeUndefined()
    expect(showcaseSelection(library, 'ArrowLeft', 'c')).toBe('b')
    expect(showcaseSelection(library, 'ArrowRight', 'b')).toBe('c')
    expect(showcaseSelection(library, 'Digit0', 'b')).toBe('a')
  })
  it('temporarily replaces a pixel portrait, then restores only windows it hid', async () => {
    const main = makeWindow('main', true), chat = makeWindow('companion-chat', false), pet = makeWindow('companion', true)
    native.windows.mockResolvedValue([main, chat, pet])
    const desktop = { ...createSeedLibrary().companion.desktop, videoClips: { idle: ['base'], greeting: ['gone', 'wave'] } }
    const source = { ...emptyCompanionDesktopSnapshot, pixelPetEnabled: true, assetMimeTypes: { base: 'video/webm', wave: 'video/webm' } }
    const { result, unmount } = renderHook(() => useWebmShowcase(source, desktop, () => false))
    await waitFor(() => expect(native.register).toHaveBeenCalledWith('Control+Alt+W', expect.any(Function)))
    act(() => { native.register.mock.calls[0][1]({ state: 'Pressed' }) })
    await waitFor(() => expect(pet.setFocus).toHaveBeenCalledOnce())
    expect(result.current.pixelPetEnabled).toBe(false)
    expect(result.current.showcase?.greeting).toEqual(['wave'])
    expect(main.hide).toHaveBeenCalledOnce()
    act(() => { native.stop() })
    await waitFor(() => expect(main.show).toHaveBeenCalledOnce())
    expect(chat.show).not.toHaveBeenCalled()
    expect(result.current).toBe(source)
    unmount()
  })
  it('never hides the app on a pending confirmation or missing base clip', async () => {
    const desktop = { ...createSeedLibrary().companion.desktop, videoClips: { idle: ['base'] } }
    const { unmount } = renderHook(() => useWebmShowcase(emptyCompanionDesktopSnapshot, desktop, () => false))
    act(() => { window.dispatchEvent(new Event(SHOWCASE_TOGGLE)) })
    expect(native.windows).not.toHaveBeenCalled()
    unmount()
    const source = { ...emptyCompanionDesktopSnapshot, assetMimeTypes: { base: 'video/webm' } }
    const second = renderHook(() => useWebmShowcase(source, desktop, () => true))
    act(() => { window.dispatchEvent(new Event(SHOWCASE_TOGGLE)) })
    expect(native.windows).not.toHaveBeenCalled()
    second.unmount()
  })
})
