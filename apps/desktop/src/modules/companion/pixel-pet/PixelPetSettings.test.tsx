import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PixelPetSettings } from './PixelPetSettings'
import { PET_MODE_REBIND } from './usePetModeShortcut'

const store = vi.hoisted(() => ({ enabled: true, mode: 'interactive', setCompanionPixelPet: vi.fn(), setCompanionDesktopMode: vi.fn(), setCompanionPetStyle: vi.fn(), setCompanionPetSide: vi.fn() }))
vi.mock('../../../state/useLibraryStore', () => ({
  useLibraryStore: () => ({ data: { companion: { desktop: { pixelPetEnabled: store.enabled, mode: store.mode } } }, setCompanionPixelPet: store.setCompanionPixelPet, setCompanionDesktopMode: store.setCompanionDesktopMode, setCompanionPetStyle: store.setCompanionPetStyle, setCompanionPetSide: store.setCompanionPetSide }),
}))
vi.mock('./PixelPetRenderer', () => ({ PixelPetRenderer: () => <canvas data-testid="pet-preview" /> }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))

describe('pixel pet development settings', () => {
  beforeEach(() => { store.enabled = true; store.mode = 'interactive'; vi.clearAllMocks() })
  it('mounts the animated preview only while the details are open', () => {
    const { container } = render(<PixelPetSettings />)
    expect(screen.queryByTestId('pet-preview')).not.toBeInTheDocument()
    const details = container.querySelector('details')!
    details.open = true
    fireEvent(details, new Event('toggle'))
    expect(screen.getByTestId('pet-preview')).toBeInTheDocument()
    details.open = false
    fireEvent(details, new Event('toggle'))
    expect(screen.queryByTestId('pet-preview')).not.toBeInTheDocument()
  })
  it('explains click-through and provides a visible way to enable dragging', () => {
    store.mode = 'quiet'
    render(<PixelPetSettings />)
    expect(screen.getByText('穿透模式不会接收拖动或点击。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '开启鼠标互动' }))
    expect(store.setCompanionDesktopMode).toHaveBeenCalledWith('interactive')
  })
  it('offers the new full body and original half body and persists the selection', () => {
    render(<PixelPetSettings />)
    const picker = screen.getByRole('combobox', { name: '桌宠造型' })
    expect(picker).toHaveValue('pixel')
    expect(screen.queryByRole('option', { name: '精细插画' })).not.toBeInTheDocument()
    expect(screen.getByRole('option', { name: '像素半身' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '全身' })).toBeInTheDocument()
    fireEvent.change(picker, { target: { value: 'full' } })
    expect(store.setCompanionPetStyle).toHaveBeenCalledWith('full')
  })
  it('offers mirrored left-edge selection and explains the mode shortcut', () => {
    render(<PixelPetSettings />)
    const picker = screen.getByRole('combobox', { name: '扒边方向' })
    expect(picker).toHaveValue('right-edge')
    fireEvent.change(picker, { target: { value: 'left-edge' } })
    expect(store.setCompanionPetSide).toHaveBeenCalledWith('left-edge')
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('Ctrl+Alt+Q')
  })
  it('provides an explicit reversible mode switch without changing the asset configuration', () => {
    render(<PixelPetSettings />)
    fireEvent.change(screen.getByRole('combobox', { name: '伙伴渲染模式' }), { target: { value: 'webm' } })
    expect(store.setCompanionPixelPet).toHaveBeenCalledWith(false)
    fireEvent.change(screen.getByRole('combobox', { name: '伙伴渲染模式' }), { target: { value: 'pixel-pet' } })
    expect(store.setCompanionPixelPet).toHaveBeenLastCalledWith(true)
  })
  it('offers rebind without toggling the renderer or modifying any saved settings', () => {
    const requested = vi.fn()
    window.addEventListener(PET_MODE_REBIND, requested)
    render(<PixelPetSettings />)
    fireEvent.click(screen.getByRole('button', { name: '重新绑定' }))
    expect(requested).toHaveBeenCalledTimes(1)
    expect(store.setCompanionPixelPet).not.toHaveBeenCalled()
    expect(store.setCompanionDesktopMode).not.toHaveBeenCalled()
    window.removeEventListener(PET_MODE_REBIND, requested)
  })
})
