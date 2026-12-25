import { describe, expect, it } from 'vitest'
import { rowWindow, WINDOW_ABOVE_ROWS } from './rowWindow'

const ROW = 28
const VIEW = 700

describe('rowWindow', () => {
  it('mounts a short table whole', () => {
    expect(rowWindow(WINDOW_ABOVE_ROWS, ROW, 0, VIEW)).toEqual({ start: 0, end: WINDOW_ABOVE_ROWS })
  })

  it('covers the view at every scroll offset, with few rows', () => {
    const count = 1438
    for (let top = -90; top <= count * ROW - VIEW; top += 7) {
      const { start, end } = rowWindow(count, ROW, top, VIEW)
      expect(start * ROW).toBeLessThanOrEqual(Math.max(0, top))
      expect(end * ROW).toBeGreaterThanOrEqual(top + VIEW)
      expect(end - start).toBeLessThanOrEqual(70)
    }
  })

  it('keeps rows ready on both sides of the view', () => {
    for (let top = 100 * ROW; top <= 140 * ROW; top += 7) {
      const { start, end } = rowWindow(1438, ROW, top, VIEW)
      expect(top / ROW - start).toBeGreaterThanOrEqual(10)
      expect(end - (top + VIEW) / ROW).toBeGreaterThanOrEqual(10)
    }
  })

  it('still shows the last rows when scrolled past the end', () => {
    const { start, end } = rowWindow(150, ROW, 40_000, VIEW)
    expect(end).toBe(150)
    expect(start).toBeLessThan(150 - VIEW / ROW)
  })
})
