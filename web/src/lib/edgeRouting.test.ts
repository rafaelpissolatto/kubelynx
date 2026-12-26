import type { Edge, Node } from '@xyflow/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EdgeRoute } from './edgeRoute'
import { routeEdges, type RouteRequest } from './edgeRouter'
import { createEdgeRouting, withRoutes, type RoutedLayout } from './edgeRouting'

const WIDTH = 220
const HEIGHT = 72

function workload(id: string, x: number, y = 0, height = HEIGHT): Node {
  return {
    id,
    type: 'workload',
    position: { x, y },
    style: { width: WIDTH, height },
    data: { workload: { id, name: id, namespace: id.split('/')[0] }, ports: [] },
  }
}

const edge = (source: string, target: string, port = '80', route?: EdgeRoute): Edge => ({
  id: `${source}->${target}|${port}`,
  source,
  target,
  data: { route },
})

const NODES = [workload('shop/cart', 0), workload('shop/web', 320), workload('payments/ledger', 720), workload('data/db', 720, 300)]
const CART_LEDGER = edge('shop/cart', 'payments/ledger')
const CART_DB = edge('shop/cart', 'data/db')

const layout = (change: Partial<RoutedLayout> = {}): RoutedLayout => ({
  scope: 'all|auto',
  nodes: NODES,
  edges: [CART_LEDGER],
  ...change,
})

// The worker, held: each run answers when the test says so.
function setup() {
  const runs: { request: RouteRequest; answer: (routes?: Map<string, { x: number; y: number }[]> | null) => Promise<void>; fail: (err: Error) => Promise<void> }[] = []
  const applied: Map<string, EdgeRoute>[] = []
  const routing = createEdgeRouting(
    (request) =>
      new Promise((resolve, reject) => {
        const settled = () => new Promise<void>((done) => setTimeout(done))
        runs.push({
          request,
          answer: (routes = routeEdges(request)) => (resolve(routes), settled()),
          fail: (err) => (reject(err), settled()),
        })
      }),
    (routes) => applied.push(routes),
  )
  const asked = () => runs.map(({ request }) => request.edges.map(({ id }) => id))
  return { routing, runs, applied, asked }
}

afterEach(() => vi.restoreAllMocks())

describe('createEdgeRouting', () => {
  it('asks only for edges between namespaces that have no route', async () => {
    const { routing, runs, applied, asked } = setup()
    const route = { points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], source: { x: 0, y: 0 }, target: { x: 720, y: 300 } }
    routing.update(layout({ edges: [CART_LEDGER, edge('shop/cart', 'shop/web'), edge('shop/cart', 'data/db', '80', route)] }))
    expect(asked()).toEqual([[CART_LEDGER.id]])
    expect(runs[0].request.drawn).toEqual([route.points])
    await runs[0].answer()
    expect([...applied[0].keys()]).toEqual([CART_LEDGER.id])
    expect(applied[0].get(CART_LEDGER.id)).toMatchObject({ source: { x: 0, y: 0 }, target: { x: 720, y: 0 } })
  })

  it('does nothing for a graph without edges between namespaces', () => {
    const { routing, asked } = setup()
    routing.update(layout({ edges: [edge('shop/cart', 'shop/web')] }))
    expect(asked()).toEqual([])
  })

  it('does nothing on a refresh that only changes rates, even for an edge without a route', async () => {
    const { routing, runs, applied, asked } = setup()
    routing.update(layout())
    await runs[0].answer(new Map())
    routing.update(layout({ nodes: NODES.map((node) => ({ ...node })), edges: [{ ...CART_LEDGER }] }))
    expect(asked()).toHaveLength(1)
    expect(applied).toEqual([])
  })

  it('routes only the new edge when one appears, off the lines already drawn', async () => {
    const { routing, runs, applied, asked } = setup()
    routing.update(layout())
    await runs[0].answer()
    const edges = withRoutes([CART_LEDGER, CART_DB], applied[0])
    routing.update(layout({ edges }))
    expect(asked()[1]).toEqual([CART_DB.id])
    expect(runs[1].request.drawn).toEqual([applied[0].get(CART_LEDGER.id)!.points])
  })

  it('lets a run finish when only a new edge appears, then asks for that one', async () => {
    const { routing, runs, applied, asked } = setup()
    routing.update(layout())
    routing.update(layout({ edges: [CART_LEDGER, CART_DB] }))
    expect(asked()).toHaveLength(1)
    await runs[0].answer()
    expect(applied).toHaveLength(1)
    expect(asked()[1]).toEqual([CART_DB.id])
    expect(runs[1].request.drawn).toEqual([applied[0].get(CART_LEDGER.id)!.points])
  })

  it.each([
    ['a Workload came', layout({ nodes: [...NODES, workload('data/new', 1200)] })],
    ['a Workload grew', layout({ nodes: [...NODES.slice(1), workload('shop/cart', 0, 0, 94)] })],
    ['the arrangement changed', layout({ scope: 'all|horizontal' })],
  ])('starts over when %s, and drops the run that was under way', async (_, next) => {
    const { routing, runs, applied, asked } = setup()
    routing.update(layout())
    routing.update(next)
    expect(asked()).toEqual([[CART_LEDGER.id], [CART_LEDGER.id]])
    await runs[0].answer()
    expect(applied).toEqual([])
    await runs[1].answer()
    expect(applied).toHaveLength(1)
  })

  it('asks again for an edge whose route does not fit the graph it is on', () => {
    const at = { x: 0, y: 0 }
    const ledger = { x: 720, y: 0 }
    const flat = [{ x: 220, y: 36 }, { x: 720, y: 36 }]
    const cases: [string, EdgeRoute, Node[]][] = [
      ['a box moved', { points: flat, source: at, target: { x: 720, y: 40 }, byRouter: true }, [NODES[0], ...NODES.slice(2)]],
      ['a box is in the way', { points: flat, source: at, target: ledger, byRouter: true }, NODES],
      ['an end hangs in the air', { points: flat.map(({ x }) => ({ x, y: 90 })), source: at, target: ledger, byRouter: true }, [NODES[0], ...NODES.slice(2)]],
    ]
    for (const [why, route, nodes] of cases) {
      const { routing, asked } = setup()
      routing.update(layout({ nodes, edges: [edge('shop/cart', 'payments/ledger', '80', route)] }))
      expect(asked(), why).toEqual([[CART_LEDGER.id]])
    }
  })

  it('asks for nothing when a drag leaves a route that no longer fits', async () => {
    const { routing, runs, applied, asked } = setup()
    routing.update(layout())
    await runs[0].answer()
    const edges = withRoutes([CART_LEDGER], applied[0])
    routing.update(layout({ edges }))
    routing.update(layout({ edges: [...edges], nodes: [workload('shop/cart', 50, 500), ...NODES.slice(1)] }))
    expect(asked()).toHaveLength(1)
  })

  it('drops a run once its graph is off the screen', async () => {
    const { routing, runs, applied } = setup()
    routing.update(layout())
    routing.update(null)
    await runs[0].answer()
    expect(applied).toEqual([])
  })

  it('leaves edges alone after a drag, but still takes the routes that were on their way', async () => {
    const { routing, runs, applied, asked } = setup()
    routing.update(layout())
    const dragged = [workload('shop/cart', 50, 500), ...NODES.slice(1)]
    routing.update(layout({ nodes: dragged }))
    await runs[0].answer()
    expect(applied).toHaveLength(1)
    routing.update(layout({ nodes: dragged }))
    expect(asked()).toHaveLength(1)
  })

  it('ignores the frames of a drag', async () => {
    const { routing, runs, asked } = setup()
    const { edges } = layout()
    routing.update(layout({ edges }))
    await runs[0].answer(new Map())
    routing.update(layout({ edges, nodes: [...NODES, workload('data/new', 1200)] }))
    expect(asked()).toHaveLength(1)
  })

  it('asks for everything again after a reset, though the Workloads are the same', async () => {
    const { routing, runs, applied, asked } = setup()
    routing.update(layout())
    routing.reset()
    await runs[0].answer()
    expect(applied).toEqual([])
    routing.update(layout())
    expect(asked()).toHaveLength(2)
  })

  it('logs a failed run, and asks for its edges only once the Workloads change', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { routing, runs, applied, asked } = setup()
    routing.update(layout())
    await runs[0].fail(new Error('worker blocked'))
    expect(log).toHaveBeenCalledTimes(1)
    routing.update(layout())
    expect(asked()).toHaveLength(1)
    routing.update(layout({ nodes: [...NODES, workload('data/new', 1200)] }))
    await runs[1].answer()
    expect(applied).toHaveLength(1)
  })
})

describe('withRoutes', () => {
  it('gives a new object only to edges that got a route', () => {
    const route: EdgeRoute = { points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], source: { x: 0, y: 0 }, target: { x: 1, y: 0 } }
    const [first, second] = withRoutes([CART_LEDGER, CART_DB], new Map([[CART_DB.id, route]]))
    expect(first).toBe(CART_LEDGER)
    expect(second.data?.route).toBe(route)
  })
})
