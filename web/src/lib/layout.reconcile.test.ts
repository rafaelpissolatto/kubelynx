import { describe, expect, it } from 'vitest'
import { reconcilePositions } from './layout'
import type { Graph, Workload } from './topology'
import type { Size } from './bandPacking'

type Point = { x: number; y: number }

const BOX: Size = { width: 220, height: 72 }

function workload(name: string): Workload {
  return { id: `shop/${name}`, name, namespace: 'shop', ownerKind: 'Deployment' }
}

function graphOf(names: string[], flows: [string, string][]): Graph {
  return {
    nodes: names.map(workload),
    edges: flows.map(([source, target]) => ({
      source: `shop/${source}`,
      target: `shop/${target}`,
      protocol: 'http',
      port: '8080',
      rate: 1,
      metric: 'requests' as const,
      query: '',
    })),
  }
}

function sizesOf(graph: Graph, overrides: Record<string, Size> = {}): Map<string, Size> {
  return new Map(graph.nodes.map((n) => [n.id, overrides[n.id] ?? BOX]))
}

function points(entries: Record<string, Point>): Map<string, Point> {
  return new Map(Object.entries(entries))
}

function overlaps(a: Point & Size, b: Point & Size): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

function expectNoOverlap(positions: Map<string, Point>, sizes: Map<string, Size>) {
  const rects = Array.from(positions, ([id, pos]) => ({ id, ...pos, ...sizes.get(id)! }))
  const collisions: string[] = []
  rects.forEach((a, i) => {
    for (const b of rects.slice(i + 1)) if (overlaps(a, b)) collisions.push(`${a.id} x ${b.id}`)
  })
  expect(collisions).toEqual([])
}

describe('reconcilePositions (issue #73)', () => {
  // frontend was dragged right, recommend was dragged into the spot where
  // ELK's fresh layout now offsets the new ads workload from frontend.
  const graph = graphOf(['frontend', 'recommend', 'ads'], [
    ['frontend', 'recommend'],
    ['frontend', 'ads'],
  ])
  const known = { 'shop/frontend': { x: 300, y: 0 }, 'shop/recommend': { x: 616, y: 120 } }
  const auto = points({ 'shop/frontend': { x: 0, y: 0 }, 'shop/recommend': { x: 316, y: 0 }, 'shop/ads': { x: 316, y: 120 } })

  it('nudges a new workload whose naive anchor lands on an existing node', () => {
    const sizes = sizesOf(graph)
    const result = reconcilePositions(graph, auto, known, sizes)

    expect(result.get('shop/frontend')).toEqual(known['shop/frontend'])
    expect(result.get('shop/recommend')).toEqual(known['shop/recommend'])
    expectNoOverlap(result, sizes)
  })

  it('keeps a new workload close to its anchor when nudged', () => {
    const result = reconcilePositions(graph, auto, known, sizesOf(graph))
    const ads = result.get('shop/ads')!
    expect(Math.hypot(ads.x - 616, ads.y - 120)).toBeLessThan(BOX.height * 2)
  })

  it('leaves a new workload at its anchor when that spot is already free', () => {
    const roomy = { ...known, 'shop/recommend': { x: 616, y: -200 } }
    expect(reconcilePositions(graph, auto, roomy, sizesOf(graph)).get('shop/ads')).toEqual({ x: 616, y: 120 })
  })

  it('separates several new workloads anchored near the same spot', () => {
    const crowd = graphOf(['frontend', 'recommend', 'ads', 'cart', 'email', 'quote'], [
      ['frontend', 'recommend'],
      ['frontend', 'ads'],
      ['frontend', 'cart'],
      ['frontend', 'email'],
      ['ads', 'quote'],
    ])
    // A wider, taller box among them too: sizes aren't uniform.
    const sizes = sizesOf(crowd, { 'shop/email': { width: 300, height: 100 } })
    const crowdAuto = points({
      'shop/frontend': { x: 0, y: 0 },
      'shop/recommend': { x: 316, y: 0 },
      'shop/ads': { x: 316, y: 120 },
      'shop/cart': { x: 320, y: 124 },
      'shop/email': { x: 310, y: 110 },
      'shop/quote': { x: 316, y: 130 },
    })

    const result = reconcilePositions(crowd, crowdAuto, known, sizes)

    expect(result.size).toBe(6)
    expectNoOverlap(result, sizes)
  })

  it('places nudged workloads deterministically', () => {
    const sizes = sizesOf(graph)
    expect(reconcilePositions(graph, auto, known, sizes)).toEqual(reconcilePositions(graph, auto, known, sizes))
  })

  it('stacks unconnected new workloads clear of taller existing boxes', () => {
    const loose = graphOf(['frontend', 'recommend', 'lonely', 'stray'], [['frontend', 'recommend']])
    // recommend is taller than the default box height the stacking assumes.
    const sizes = sizesOf(loose, { 'shop/recommend': { width: 220, height: 220 } })
    const looseAuto = points({
      'shop/frontend': { x: 0, y: 0 },
      'shop/recommend': { x: 316, y: 0 },
      'shop/lonely': { x: 616, y: 0 },
      'shop/stray': { x: 616, y: 120 },
    })

    expectNoOverlap(reconcilePositions(loose, looseAuto, known, sizes), sizes)
  })
})
