import { describe, expect, it } from 'vitest'
import { JUMP_MIN_ZOOM, viewportShowing } from './bringIntoView'
import type { Rect } from './edgeRoute'

const canvas = { width: 1000, height: 800 }
// Shows x 0 to 2000 and y 0 to 1600.
const farOut = { x: 0, y: 0, zoom: 0.5 }
const box = (x: number, y: number): Rect => ({ x, y, width: 200, height: 80 })

function onScreen({ x, y, width, height }: Rect, view: { x: number; y: number; zoom: number }) {
  return {
    left: x * view.zoom + view.x,
    top: y * view.zoom + view.y,
    right: (x + width) * view.zoom + view.x,
    bottom: (y + height) * view.zoom + view.y,
  }
}

describe('viewportShowing', () => {
  it('leaves a view alone that already shows every box', () => {
    expect(viewportShowing([box(100, 100)], farOut, canvas)).toBeNull()
    expect(viewportShowing([box(0, 0), box(1800, 1520)], farOut, canvas)).toBeNull()
  })

  it('counts a box cut off by the edge as out of view', () => {
    expect(viewportShowing([box(1801, 100)], farOut, canvas)).not.toBeNull()
  })

  it('centres on one box, at a readable zoom', () => {
    const view = viewportShowing([box(5000, 3000)], farOut, canvas)!
    expect(view.zoom).toBe(JUMP_MIN_ZOOM)
    expect(onScreen(box(5000, 3000), view)).toEqual({ left: 400, top: 360, right: 600, bottom: 440 })
  })

  it('keeps a zoom that is closer than that', () => {
    expect(viewportShowing([box(5000, 3000)], { x: 0, y: 0, zoom: 1.5 }, canvas)!.zoom).toBe(1.5)
  })

  it('fits boxes that are far apart, however far out that is', () => {
    const boxes = [box(0, 0), box(14000, 8000)]
    const view = viewportShowing(boxes, farOut, canvas)!
    for (const shown of boxes.map((b) => onScreen(b, view))) {
      expect(shown.left).toBeGreaterThanOrEqual(0)
      expect(shown.top).toBeGreaterThanOrEqual(0)
      expect(shown.right).toBeLessThanOrEqual(canvas.width)
      expect(shown.bottom).toBeLessThanOrEqual(canvas.height)
    }
  })
})
