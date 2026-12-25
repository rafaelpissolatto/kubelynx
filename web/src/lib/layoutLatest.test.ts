import { describe, expect, it, vi } from 'vitest'
import { layoutLatest, MAX_LAYOUTS } from './layoutLatest'

describe('layoutLatest', () => {
  it('lays out once when nothing newer arrives', async () => {
    const layout = vi.fn(async (n: number) => `layout of ${n}`)
    expect(await layoutLatest(() => 1, layout)).toEqual({ input: 1, result: 'layout of 1' })
    expect(layout).toHaveBeenCalledTimes(1)
  })

  it('lays out again when a newer input arrived meanwhile', async () => {
    let latest = 1
    const layout = vi.fn(async (n: number) => {
      if (n === 1) latest = 2
      return `layout of ${n}`
    })
    expect(await layoutLatest(() => latest, layout)).toEqual({ input: 2, result: 'layout of 2' })
    expect(layout).toHaveBeenCalledTimes(2)
  })

  it('stops after a few tries when inputs arrive faster than layouts', async () => {
    let latest = 1
    const layout = vi.fn(async (n: number) => {
      latest++
      return n
    })
    expect((await layoutLatest(() => latest, layout)).result).toBe(MAX_LAYOUTS)
    expect(layout).toHaveBeenCalledTimes(MAX_LAYOUTS)
  })
})
