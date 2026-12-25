import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { autoAnimates } from './largeGraph'
import { useAutoAnimation } from './useAutoAnimation'

describe('autoAnimates', () => {
  it('goes by 300 flows the first time it sees a graph', () => {
    expect(autoAnimates(300, null)).toBe(true)
    expect(autoAnimates(301, null)).toBe(false)
  })

  it('stays on up to 300 flows, and once off stays off down to 270', () => {
    expect(autoAnimates(300, true)).toBe(true)
    expect(autoAnimates(301, true)).toBe(false)
    expect(autoAnimates(271, false)).toBe(false)
    expect(autoAnimates(270, false)).toBe(true)
  })
})

describe('useAutoAnimation', () => {
  it('holds its decision across refreshes and starts over for another graph', () => {
    const { result, rerender } = renderHook((flows: number | null) => useAutoAnimation(flows), { initialProps: 290 })
    const after = (flows: number | null) => {
      rerender(flows as number)
      return result.current
    }
    expect(result.current).toBe(true)
    expect(after(305)).toBe(false)
    expect(after(290)).toBe(false)
    expect(after(270)).toBe(true)
    expect(after(290)).toBe(true)
    expect(after(305)).toBe(false)

    after(null)
    expect(after(290)).toBe(true)
  })
})
