import { describe, expect, it } from 'vitest'
import type { Node } from '@xyflow/react'
import { keepDraggedPositions } from './dragRefresh'
import type { Workload } from './topology'

function workload(id: string, namespace: string, x: number, y: number, extra: Partial<Node> = {}): Node {
  const data = { workload: { id, name: id, namespace } as Workload, ports: [] }
  return { id, type: 'workload', position: { x, y }, style: { width: 100, height: 50 }, data, ...extra }
}

function band(namespace: string, x: number, y: number, extra: Partial<Node> = {}): Node {
  return {
    id: `namespace-band:${namespace}`,
    type: 'namespaceBand',
    position: { x, y },
    style: { width: 300, height: 200 },
    data: { namespace },
    ...extra,
  }
}

const position = (nodes: Node[], id: string) => nodes.find((n) => n.id === id)?.position

describe('keepDraggedPositions', () => {
  it('returns the refreshed nodes as-is when nothing is being dragged', () => {
    const current = [workload('a', 'ns', 500, 500), workload('b', 'ns', 0, 0)]
    const next = [workload('a', 'ns', 10, 10), workload('b', 'ns', 0, 0)]
    expect(keepDraggedPositions(current, next)).toBe(next)
  })

  it('keeps a workload mid-drag where the pointer has it, not at its last saved position', () => {
    const current = [workload('a', 'ns', 500, 400, { dragging: true }), workload('b', 'ns', 0, 0)]
    const next = [workload('a', 'ns', 10, 10), workload('b', 'ns', 0, 0)]

    const merged = keepDraggedPositions(current, next)

    expect(position(merged, 'a')).toEqual({ x: 500, y: 400 })
    expect(merged.find((n) => n.id === 'a')?.dragging).toBe(true)
    expect(position(merged, 'b')).toEqual({ x: 0, y: 0 })
  })

  it('takes everything else from the refresh, including new data for the dragged node', () => {
    const current = [workload('a', 'ns', 500, 400, { dragging: true })]
    const next = [workload('a', 'ns', 10, 10, { style: { width: 140, height: 60 } }), workload('c', 'ns', 0, 0)]

    const merged = keepDraggedPositions(current, next)

    expect(merged.map((n) => n.id)).toEqual(['a', 'c'])
    expect(merged[0].style).toEqual({ width: 140, height: 60 })
    expect(merged[0].data).toBe(next[0].data)
  })

  it("re-fits the dragged workload's band around it", () => {
    const current = [band('ns', 0, 0), workload('a', 'ns', 800, 600, { dragging: true }), workload('b', 'ns', 20, 40)]
    const next = [band('ns', 0, 0), workload('a', 'ns', 20, 140), workload('b', 'ns', 20, 40)]

    const merged = keepDraggedPositions(current, next)
    const fitted = merged.find((n) => n.type === 'namespaceBand')!

    expect(fitted.position.x).toBeLessThanOrEqual(20)
    expect(fitted.position.x + (fitted.style!.width as number)).toBeGreaterThanOrEqual(900)
    expect(fitted.position.y + (fitted.style!.height as number)).toBeGreaterThanOrEqual(650)
  })

  it('keeps a band mid-drag, and the workloads it carries, where they are on screen', () => {
    const current = [band('ns', 300, 300, { dragging: true }), workload('a', 'ns', 320, 340)]
    const next = [band('ns', 0, 0), workload('a', 'ns', 20, 40), workload('new', 'ns', 20, 140)]

    const merged = keepDraggedPositions(current, next)

    expect(position(merged, 'namespace-band:ns')).toEqual({ x: 300, y: 300 })
    expect(position(merged, 'a')).toEqual({ x: 320, y: 340 })
    // A workload the refresh added to the band moves with it.
    expect(position(merged, 'new')).toEqual({ x: 320, y: 440 })
  })

  it('leaves a band alone while one of its workloads in another band is dragged', () => {
    const current = [band('ns', 0, 0), band('other', 400, 0), workload('x', 'other', 999, 999, { dragging: true })]
    const next = [band('ns', 0, 0), band('other', 400, 0), workload('x', 'other', 420, 40)]

    const merged = keepDraggedPositions(current, next)

    expect(merged[0]).toBe(next[0])
  })
})
