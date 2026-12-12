import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { emptyCompanionDesktopSnapshot } from '../companionDesktop'
import { PixelPetWindow } from './PixelPetWindow'
import { DEFAULT_PIXEL_ENHANCEMENTS } from '../../../domain/pixelPetEnhancements'

const native = vi.hoisted(() => ({
  emit: vi.fn().mockResolvedValue(undefined), down: vi.fn(),
  ignore: vi.fn().mockResolvedValue(undefined), top: vi.fn().mockResolvedValue(undefined),
  pointer: vi.fn(() => ({ pointer: { current: null }, error: '' })),
}))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setIgnoreCursorEvents: native.ignore, setAlwaysOnTop: native.top }) }))
vi.mock('@tauri-apps/api/event', () => ({ emitTo: native.emit, listen: async () => () => {} }))
vi.mock('./usePixelPetPointer', () => ({ usePixelPetPointer: native.pointer }))
vi.mock('./usePixelPetInteraction', () => ({ usePixelPetInteraction: () => ({ error: '', onPointerDown: native.down }) }))
vi.mock('./PixelPetAppearance', () => ({ PixelPetAppearance: ({ pose, heartInput }: { pose: string; heartInput?: unknown }) => <div data-testid="pet-pose" data-heart-input={Boolean(heartInput)}>{pose}</div> }))
const snapshot = { ...emptyCompanionDesktopSnapshot, pixelPetEnabled: true, desktopVisible: true, desktopMode: 'interactive' as const }
const layout = { scale: 1, pixelRatio: 1, ready: true, side: 'right-edge' as const, pose: 'float' as const }
describe('pet window menu integration', () => {
  it('samples the global pointer only for classic/other styles, never for the camera edition',()=>{
    const view=render(<PixelPetWindow snapshot={{...snapshot,pixelPetStyle:'pixel',pixelEnhancements:{...DEFAULT_PIXEL_ENHANCEMENTS,enabled:true}}} layout={layout}/>)
    expect(native.pointer).toHaveBeenLastCalledWith(false)
    view.rerender(<PixelPetWindow snapshot={{...snapshot,pixelPetStyle:'pixel',pixelEnhancements:{...DEFAULT_PIXEL_ENHANCEMENTS,enabled:false}}} layout={layout}/>)
    expect(native.pointer).toHaveBeenLastCalledWith(true)
    view.rerender(<PixelPetWindow snapshot={{...snapshot,pixelPetStyle:'full',pixelEnhancements:{...DEFAULT_PIXEL_ENHANCEMENTS,enabled:true}}} layout={layout}/>)
    expect(native.pointer).toHaveBeenLastCalledWith(false)
  })
  it('keeps the local heart input in quiet mode without changing cursor passthrough', () => {
    const heartInput = { sample: { current: null }, marker: { current: null } }
    render(<PixelPetWindow snapshot={{ ...snapshot, desktopMode: 'quiet' }} layout={layout} heartInput={heartInput} />)
    expect(screen.getByTestId('pet-pose')).toHaveAttribute('data-heart-input', 'true')
    expect(native.ignore).toHaveBeenLastCalledWith(true)
  })
  it('dismisses menu on pet click without beginning a drag or chat gesture', () => {
    native.down.mockClear()
    render(<PixelPetWindow snapshot={snapshot} layout={layout} />)
    const interaction = screen.getByRole('button', { name: /拖动移动/ })
    fireEvent.contextMenu(interaction, { clientX: 100, clientY: 200 })
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.pointerDown(interaction)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(native.down).not.toHaveBeenCalled()
    fireEvent.pointerDown(interaction)
    expect(native.down).toHaveBeenCalledTimes(1)
  })
  it('requests local pose choice and bounded main settings without chat events', () => {
    native.emit.mockClear()
    const onPose = vi.fn().mockResolvedValue(undefined)
    render(<PixelPetWindow snapshot={snapshot} layout={layout} onPose={onPose} />)
    const interaction = screen.getByRole('button', { name: /拖动移动/ })
    fireEvent.contextMenu(interaction)
    fireEvent.click(screen.getByRole('menuitem', { name: /摆放姿态/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: '底部趴边' }))
    expect(onPose).toHaveBeenCalledWith('bottom-edge')
    fireEvent.contextMenu(interaction)
    fireEvent.click(screen.getByRole('menuitem', { name: '打开设置' }))
    expect(native.emit).toHaveBeenCalledExactlyOnceWith('main', 'companion:pet-menu-action', { kind: 'settings' })
  })
})
