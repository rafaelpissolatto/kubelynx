import { describe, expect, it } from 'vitest'
import { detouringEdgeIds, drawnBounds, endpointBounds, overlaps } from './edgeBounds'

const source = { x: 0, y: 0, width: 100, height: 50 }
const target = { x: 300, y: 0, width: 100, height: 50 }
// Leaves the source, runs 500 below both boxes, and comes back up.
const route = {
  points: [
    { x: 100, y: 25 },
    { x: 150, y: 25 },
    { x: 150, y: 500 },
    { x: 250, y: 500 },
    { x: 250, y: 25 },
    { x: 300, y: 25 },
  ],
  source: { x: 0, y: 0 },
  target: { x: 300, y: 0 },
}
const viewOfDetour = { x: 100, y: 400, width: 200, height: 200 }

describe('edge bounds', () => {
  it('includes a detour that leaves the endpoints’ box', () => {
    expect(overlaps(endpointBounds(source, target), viewOfDetour)).toBe(false)
    expect(overlaps(drawnBounds(source, target, route), viewOfDetour)).toBe(true)
  })

  it('moves the detour with a pair moved as one block', () => {
    const down = (rect: typeof source) => ({ ...rect, y: rect.y + 1000 })
    const bounds = drawnBounds(down(source), down(target), route)
    expect(overlaps(bounds, viewOfDetour)).toBe(false)
    expect(overlaps(bounds, { ...viewOfDetour, y: 1400 })).toBe(true)
  })

  it('ignores a route its endpoints no longer fit', () => {
    expect(overlaps(drawnBounds(source, { ...target, x: 600 }, route), viewOfDetour)).toBe(false)
  })

  it('leaves room for the elbow’s stub', () => {
    expect(drawnBounds(source, target, undefined)).toEqual({ x: -20, y: -20, width: 440, height: 90 })
  })
})

describe('detouringEdgeIds', () => {
  const edges = [{ id: 'detour', box: endpointBounds(source, target), drawn: drawnBounds(source, target, route) }]

  it('picks an edge of which only the detour is in view', () => {
    expect(detouringEdgeIds(edges, viewOfDetour)).toEqual(['detour'])
  })

  it('leaves an edge React Flow draws itself, so none is drawn twice', () => {
    expect(detouringEdgeIds(edges, { x: 0, y: 0, width: 400, height: 600 })).toEqual([])
  })

  it('leaves an edge that is out of view altogether', () => {
    expect(detouringEdgeIds(edges, { ...viewOfDetour, y: 2000 })).toEqual([])
  })
})
