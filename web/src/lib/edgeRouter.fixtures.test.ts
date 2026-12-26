import { describe, expect, it } from 'vitest'
import big from '../../fixtures/scenarios/big/topology.beyla.json?raw'
import problems from '../../fixtures/scenarios/istio-problems/topology.beyla.json?raw'
import problemsIstio from '../../fixtures/scenarios/istio-problems/topology.istio.json?raw'
import small from '../../fixtures/scenarios/small/topology.beyla.json?raw'
import type { EdgeRoute, Point, Rect } from './edgeRoute'
import { routeEdges } from './edgeRouter'
import { createEdgeRouting, withRoutes } from './edgeRouting'
import { BAND_HEADER_HEIGHT, finishLayout, nodeRect, planLayout, type WorkloadNodeData } from './layout'
import type { Graph } from './topology'

const CANVAS = { width: 1094, height: 783 }

// The part of a header its two buttons take up at 100% zoom.
const BUTTONS = { width: 115, height: 32 }

// Grazing a border isn't crossing.
function crosses(points: Point[], box: Rect): boolean {
  return points.slice(1).some((b, i) => {
    const a = points[i]
    return (
      Math.max(a.x, b.x) > box.x + 0.5 &&
      Math.min(a.x, b.x) < box.x + box.width - 0.5 &&
      Math.max(a.y, b.y) > box.y + 0.5 &&
      Math.min(a.y, b.y) < box.y + box.height - 0.5
    )
  })
}

// The whole graph, laid out and routed the way the app does it.
async function routed(graph: Graph, arrangement: 'vertical' | 'horizontal' | 'auto') {
  const { nodes, edges } = finishLayout(await planLayout(graph, arrangement, CANVAS))
  const routes = await new Promise<Map<string, EdgeRoute>>((resolve) => {
    createEdgeRouting(async (request) => routeEdges(request), resolve).update({ scope: arrangement, nodes, edges })
  })
  const boxes = nodes.filter((node) => node.type === 'workload')
  const namespace = new Map(boxes.map((node) => [node.id, (node.data as WorkloadNodeData).workload.namespace]))
  const cross = withRoutes(edges, routes).filter((edge) => namespace.get(edge.source) !== namespace.get(edge.target))
  return {
    boxes: boxes.map((node) => ({ id: node.id, ...nodeRect(node) })),
    bands: nodes.filter((node) => node.type === 'namespaceBand').map(nodeRect),
    edges: cross.map(({ id, source, target, data }) => ({ id, source, target, points: (data?.route as EdgeRoute)?.points })),
  }
}

describe.each([
  ['small', small],
  ['istio-problems (Beyla)', problems],
  ['istio-problems (Istio)', problemsIstio],
  ['big', big],
])('routes on the %s fixture', (name, raw) => {
  it.each(['vertical', 'horizontal', 'auto'] as const)('cross no Workload and no header button: %s', async (arrangement) => {
    const { boxes, bands, edges } = await routed(JSON.parse(raw) as Graph, arrangement)
    expect(edges.length).toBeGreaterThan(0)
    expect(edges.filter(({ points }) => !points)).toEqual([])
    const crossed = edges.flatMap(({ id, points }) =>
      boxes.filter((box) => crosses(points, box)).map((box) => `${id} crosses ${box.id}`),
    )
    expect(crossed).toEqual([])

    const over = (area: (band: Rect) => Rect) =>
      edges.filter(({ points }) => bands.some((band) => crosses(points, area(band)))).length
    expect(over((band) => ({ x: band.x + band.width - BUTTONS.width, y: band.y, ...BUTTONS }))).toBe(0)
    // On main, 18 of these 512 elbows cross a header.
    if (name === 'big' && arrangement === 'horizontal') {
      expect(over((band) => ({ ...band, height: BAND_HEADER_HEIGHT }))).toBeLessThan(50)
    }
  })
})
