import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { mobileMotion, type PetInput } from '../../../../mobile/src/companion/figurineMotion'
import { DesktopSenseSettings } from '../../../../mobile/src/companion/DesktopSenseSettings'

afterEach(() => { cleanup(); delete window.YiyuMobile; vi.useRealTimers() })
describe('mobile companion contact motion', () => {
  const initial: PetInput = {
    phase: 'idle', seated: true, resting: false, contact: false,
    edge: 'left-edge', action: 'idle', actionKey: 0, greeting: 0,
  }

  it('keeps the seat anchored during breathing and settling, with bounded movement', () => {
    for (const action of ['idle', 'lift', 'land', 'sit', 'stand', 'edge', 'pet', 'stretch', 'walk'] as const) {
      const sample = mobileMotion()
      for (let time = 0; time < 21000; time += 37) {
        const { pose, tilt, landing, lift } = sample({ ...initial, action, actionKey: 1 }, time, true)
        expect([tilt, pose.x, pose.y, pose.time].every(Number.isFinite)).toBe(true)
        expect([pose.strength, pose.seated, landing, lift].every(n => n >= 0 && n <= 1)).toBe(true)
        expect(Math.abs(tilt)).toBeLessThan(.075)
        if (action !== 'lift') expect(lift).toBe(0)
        if (action !== 'lift' && action !== 'walk') expect(pose.seated).toBe(1)
      }
    }
  })

  it('previews contact continuously and settles on the support after release', () => {
    const sample = mobileMotion()
    const lifted = { ...initial, action: 'lift' as const, actionKey: 1 }
    expect(sample(lifted, 100, true)).toMatchObject({ lift: 1, pose: { seated: 0, action: 'stretch' } })
    const near = { ...lifted, contact: true }
    sample(near, 200, true)
    const preview = sample(near, 400, true).pose
    expect(preview.seated).toBeGreaterThan(0)
    expect(preview.seated).toBeLessThan(1)
    expect(preview.y).toBeGreaterThan(0)
    const released = { ...initial, action: 'sit' as const, actionKey: 2 }
    expect(sample(released, 400, true).pose.seated).toBe(preview.seated)
    expect(sample(released, 750, true).pose.seated).toBe(1)
    expect(sample(released, 1100, true).lift).toBeLessThan(.002)
    expect(sample(lifted, 1150, false)).toMatchObject({ lift: 0, pose: { seated: 1, action: 'idle' } })
  })

  it('looks inward at the side edges and upward when sitting at the bottom', () => {
    expect(mobileMotion()(initial, 0, true).pose.x).toBeGreaterThan(0)
    expect(mobileMotion()({ ...initial, edge: 'right-edge' }, 0, true).pose.x).toBeLessThan(0)
    expect(mobileMotion()({ ...initial, edge: 'bottom-edge' }, 0, true).pose.y).toBeLessThan(-.4)
  })
})
describe('optional launcher sensing settings', () => {
  it('does not request permission automatically and keeps the system grant separate', () => {
    vi.useFakeTimers()
    const native = { desktopSenseStatus: vi.fn(() => JSON.stringify({ requested: false, enabled: false, connected: false, desktop: false, surfaces: 0 })), setDesktopSense: vi.fn() }
    window.YiyuMobile = native as unknown as NonNullable<Window['YiyuMobile']>
    render(<DesktopSenseSettings />)
    expect(screen.getByRole('status')).toHaveTextContent('尚未开启')
    expect(native.setDesktopSense).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '开启桌面停靠' }))
    expect(native.setDesktopSense).toHaveBeenCalledExactlyOnceWith(true)
    expect(screen.getByRole('status')).toHaveTextContent('尚未开启')
  })
  it('allows immediate opt-out while preserving the rest of companion settings', () => {
    const native = { desktopSenseStatus: () => JSON.stringify({ requested: true, enabled: true, connected: true, desktop: false, surfaces: 0 }), setDesktopSense: vi.fn() }
    window.YiyuMobile = native as unknown as NonNullable<Window['YiyuMobile']>
    render(<DesktopSenseSettings />)
    fireEvent.click(screen.getByRole('button', { name: '关闭感知' }))
    expect(native.setDesktopSense).toHaveBeenCalledExactlyOnceWith(false)
    expect(screen.getByRole('status')).toHaveTextContent('回到桌面')
  })
  it('fails closed when the native status is missing or malformed', () => {
    window.YiyuMobile = { desktopSenseStatus: () => '{broken' } as unknown as NonNullable<Window['YiyuMobile']>
    render(<DesktopSenseSettings />)
    expect(screen.getByRole('button', { name: '开启桌面停靠' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('新版安卓版')
  })
})
