import type { Edge, Node } from '@xyflow/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EdgeRoute } from './edgeRoute'
import { routeEdges, type RouteRequest } from './edgeRouter'
import { createEdgeRouting, KEY_PAUSE_MS, mergeRoutes, withRoutes, type RoutedLayout } from './edgeRouting'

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

// Inside a namespace.
const ELK_ROUTE: EdgeRoute = { points: [{ x: 220, y: 36 }, { x: 320, y: 36 }], source: { x: 0, y: 0 }, target: { x: 320, y: 0 } }

const layout = (change: Partial<RoutedLayout> = {}): RoutedLayout => ({
  nodes: NODES,
  edges: [CART_LEDGER],
  ...change,
})

// The worker, held: each run answers when the test says so.
function setup(onApply: (routes: Map<string, EdgeRoute>) => void = () => {}) {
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
    (routes) => {
      applied.push(routes)
      onApply(routes)
    },
  )
  const asked = () => runs.map(({ request }) => request.edges.map(({ id }) => id))
  return { routing, runs, applied, asked }
}

afterEach(() => vi.restoreAllMocks())

describe('createEdgeRouting', () => {
  it('asks only for edges without a route', async () => {
    const { routing, runs, applied, asked } = setup()
    const route = { points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], source: { x: 0, y: 0 }, target: { x: 720, y: 300 } }
    routing.update(layout({ edges: [CART_LEDGER, edge('shop/cart', 'shop/web', '80', ELK_ROUTE), edge('shop/cart', 'data/db', '80', route)] }))
    expect(asked()).toEqual([[CART_LEDGER.id]])
    expect(runs[0].request.drawn).toEqual([ELK_ROUTE.points, route.points])
    await runs[0].answer()
    expect([...applied[0].keys()]).toEqual([CART_LEDGER.id])
    expect(applied[0].get(CART_LEDGER.id)).toMatchObject({ source: { x: 0, y: 0 }, target: { x: 720, y: 0 } })
  })

  it("does nothing for a graph with only ELK's routes", () => {
    const { routing, asked } = setup()
    routing.update(layout({ edges: [edge('shop/cart', 'shop/web', '80', ELK_ROUTE)] }))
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
    ['every box moved', layout({ nodes: NODES.map((node) => ({ ...node, position: { x: node.position.y, y: node.position.x } })) })],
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

  it('drops a run once its graph is off the screen', async () => {
    const { routing, runs, applied } = setup()
    routing.update(layout())
    routing.update(null)
    await runs[0].answer()
    expect(applied).toEqual([])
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

describe('createEdgeRouting and drags', () => {
  const CART_WEB = edge('shop/cart', 'shop/web', '80', ELK_ROUTE)
  const moveTo = (nodes: Node[], id: string, x: number, y: number, dragging = false) =>
    nodes.map((node) => (node.id === id ? { ...node, position: { x, y }, dragging } : node))

  // The graph as App holds it, its first routes drawn.
  async function drawn(edges = [CART_LEDGER, CART_DB, CART_WEB], nodes = NODES) {
    let shown = layout({ nodes, edges })
    const held = setup((routes) => show({ edges: withRoutes(shown.edges, routes) }))
    const show = (change: Partial<RoutedLayout>) => {
      shown = { ...shown, ...change }
      held.routing.update(shown)
    }
    const answer = (...routes: Parameters<(typeof held.runs)[0]['answer']>) => held.runs.at(-1)!.answer(...routes)
    const drag = (id: string, x: number, y: number) => show({ nodes: moveTo(shown.nodes, id, x, y, true) })
    const drop = (id: string, x: number, y: number) => {
      drag(id, x, y)
      show({ nodes: moveTo(shown.nodes, id, x, y) })
    }
    const routeOf = ({ id }: Edge) => shown.edges.find((e) => e.id === id)!.data!.route as EdgeRoute
    show({})
    await answer()
    return { ...held, show, answer, drag, drop, routeOf, nodes: () => shown.nodes }
  }

  it('asks for nothing while a Workload is dragged, a refresh included', async () => {
    const { asked, drag, show, nodes } = await drawn()
    drag('shop/cart', 40, 400)
    drag('shop/cart', 80, 400)
    show({ nodes: [...nodes()], edges: [CART_LEDGER, CART_DB, CART_WEB] })
    expect(asked()).toHaveLength(1)
  })

  it("routes the dropped Workload's edges, inside its namespace too, for where it is now", async () => {
    const { asked, answer, drop, routeOf } = await drawn()
    drop('shop/cart', 0, 400)
    expect(asked().slice(1)).toEqual([[CART_LEDGER.id, CART_DB.id, CART_WEB.id]])
    await answer()
    for (const id of [CART_LEDGER, CART_DB, CART_WEB]) {
      expect(routeOf(id)).toMatchObject({ source: { x: 0, y: 400 }, byRouter: true })
    }
    expect(asked()).toHaveLength(2)
  })

  it('routes the edges a dropped Workload blocks, and moves no other', async () => {
    const other = workload('data/other', 0, 900)
    const { asked, answer, drop, routeOf } = await drawn([CART_DB, CART_WEB], [...NODES, other])
    const before = routeOf(CART_DB)
    drop('data/other', 260, 30)
    expect(asked().slice(1)).toEqual([[CART_WEB.id]])
    await answer()
    expect(routeOf(CART_DB)).toBe(before)
    const detour = routeOf(CART_WEB)

    // Off again: what fits stays.
    drop('data/other', 0, 900)
    expect(asked()).toHaveLength(2)
    expect(routeOf(CART_WEB)).toBe(detour)
  })

  it('asks for an edge without a clear way only once per drop', async () => {
    const { asked, answer, show, drop, nodes } = await drawn()
    drop('shop/cart', 0, 400)
    await answer(new Map())
    show({ edges: [CART_LEDGER, CART_DB, edge('shop/cart', 'shop/web')], nodes: nodes().map((node) => ({ ...node })) })
    expect(asked()).toHaveLength(2)
    drop('data/db', 720, 500)
    expect(asked()).toHaveLength(3)
    expect(asked()[2]).toHaveLength(3)
  })

  it('never asks in a loop when a route comes back that does not fit', async () => {
    const { asked, applied, answer, drop } = await drawn([CART_WEB, CART_LEDGER])
    const known = applied.length
    drop('shop/cart', 0, 400)
    await answer(new Map([[CART_WEB.id, [{ x: 0, y: 0 }, { x: 1, y: 0 }]]]))
    expect(asked()).toHaveLength(2)
    expect(applied).toHaveLength(known)
  })

  it('does nothing when a Workload is dropped where it was', async () => {
    const { asked, answer, drop } = await drawn()
    drop('shop/cart', 0, 400)
    await answer(new Map())
    drop('shop/cart', 0, 400)
    // As a band's delta leaves it.
    drop('shop/cart', 0, 400.0000001)
    expect(asked()).toHaveLength(2)
  })

  it('replaces the run of an earlier drop instead of queueing another', async () => {
    const { runs, applied, asked, answer, drop, routeOf } = await drawn()
    const known = applied.length
    drop('shop/cart', 0, 400)
    drop('shop/cart', 0, 500)
    drop('shop/cart', 0, 600)
    expect(asked()).toHaveLength(4)
    await runs[1].answer()
    await runs[2].answer()
    expect(applied).toHaveLength(known)
    await answer()
    expect(asked()).toHaveLength(4)
    expect(routeOf(CART_DB)).toMatchObject({ source: { x: 0, y: 600 } })
  })

  it('takes a run that ends during the next drag, with the ends it was asked for', async () => {
    const { asked, answer, drag, drop, routeOf } = await drawn()
    drop('shop/cart', 0, 400)
    drag('shop/cart', 0, 450)
    await answer()
    expect(routeOf(CART_DB)).toMatchObject({ source: { x: 0, y: 400 } })
    expect(asked()).toHaveLength(2)
    drop('shop/cart', 0, 500)
    expect(asked()[2]).toEqual([CART_LEDGER.id, CART_DB.id, CART_WEB.id])
  })

  const ELK_ELSEWHERE: EdgeRoute = {
    points: [{ x: 110, y: 72 }, { x: 110, y: 236 }, { x: 320, y: 236 }],
    source: { x: 0, y: 0 },
    target: { x: 320, y: 200 },
  }

  it.each([false, true])("keeps ELK's route when a refresh brings another before the run ends (next drag begun: %s)", async (again) => {
    const { applied, answer, drag, drop, show, routeOf } = await drawn()
    drop('shop/web', 320, 200)
    if (again) drag('data/db', 720, 310)
    show({ edges: [CART_LEDGER, CART_DB, edge('shop/cart', 'shop/web', '80', ELK_ELSEWHERE)] })
    await answer()
    expect(routeOf(CART_WEB)).toBe(ELK_ELSEWHERE)
    expect(applied.at(-1)!.has(CART_WEB.id)).toBe(true)
  })

  it("gives an edge ELK's route back once it fits again, without asking the worker for it", async () => {
    const { asked, answer, drop, routeOf } = await drawn()
    drop('shop/web', 320, 200)
    await answer()
    // Twice, so that a route of ours replaces another.
    drop('shop/web', 320, 300)
    await answer()
    expect(routeOf(CART_WEB).byRouter).toBe(true)
    const runs = asked().length
    drop('shop/web', 320, 0)
    expect(routeOf(CART_WEB)).toBe(ELK_ROUTE)
    expect(asked().slice(runs).flat()).not.toContain(CART_WEB.id)
  })

  it("starts one run when a move brings one ELK route back and leaves another edge without one", async () => {
    const { asked, answer, drag, drop, show, routeOf, nodes } = await drawn()
    drop('shop/web', 320, 200)
    await answer()
    const runs = asked().length
    drag('data/db', 720, 400)
    show({ nodes: moveTo(moveTo(nodes(), 'shop/web', 320, 0), 'data/db', 720, 500) })
    expect(routeOf(CART_WEB)).toBe(ELK_ROUTE)
    expect(asked()).toHaveLength(runs + 1)
  })

  it("does not wait for the worker to give ELK's route back", async () => {
    const { runs, drop, routeOf } = await drawn()
    drop('shop/web', 320, 200)
    drop('shop/web', 320, 0)
    expect(routeOf(CART_WEB)).toBe(ELK_ROUTE)
    await runs[1].answer()
    expect(routeOf(CART_WEB)).toBe(ELK_ROUTE)
  })

  it('keeps routes inside a dragged band, and routes the others', async () => {
    const { asked, drop, show, nodes } = await drawn()
    drop('payments/ledger', 720, 10)
    const band: Node = { id: 'namespace-band:shop', type: 'namespaceBand', position: { x: -20, y: 160 }, data: { namespace: 'shop' } }
    const moved = nodes().map((node) =>
      node.id.startsWith('shop/') ? { ...node, position: { x: node.position.x, y: node.position.y + 200 } } : node,
    )
    show({ nodes: [{ ...band, dragging: true }, ...moved] })
    expect(asked()).toHaveLength(2)
    show({ nodes: [band, ...moved] })
    expect(asked()[2]).toEqual([CART_LEDGER.id, CART_DB.id])
  })

  it('leaves what came up during a drag for the drop, even one that moves nothing', async () => {
    const { runs, asked, drag, drop, show, nodes } = await drawn()
    vi.useFakeTimers()
    try {
      show({ nodes: moveTo(nodes(), 'shop/cart', 0, 300) })
      drag('shop/web', 330, 0)
      vi.advanceTimersByTime(KEY_PAUSE_MS)
      expect(asked()).toHaveLength(1)
      drop('shop/web', 320, 0)
      expect(asked()).toHaveLength(2)
      show({ edges: [CART_LEDGER, CART_DB, CART_WEB, edge('shop/web', 'data/db')] })
      drag('shop/web', 330, 0)
    } finally {
      vi.useRealTimers()
    }
    await runs[1].answer()
    expect(asked()).toHaveLength(2)
    drop('shop/web', 320, 0)
    expect(asked()).toHaveLength(3)
    expect(asked()[2]).toContain('shop/web->data/db|80')
  })

  it('waits for a pause in arrow key presses, which have no drop', async () => {
    const { asked, show, nodes } = await drawn()
    vi.useFakeTimers()
    try {
      for (let press = 1; press <= 5; press++) {
        show({ nodes: moveTo(nodes(), 'shop/cart', 0, 200 + press * 5) })
        vi.advanceTimersByTime(KEY_PAUSE_MS - 1)
      }
      expect(asked()).toHaveLength(1)
      vi.advanceTimersByTime(1)
      expect(asked()).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('createEdgeRouting and a graph that replaces another', () => {
  it('drops the run under way at once, before the new graph is known', async () => {
    const { routing, runs, applied, asked } = setup()
    routing.update(layout())
    routing.reset()
    await runs[0].answer()
    expect(applied).toEqual([])
    routing.update(layout())
    expect(asked()).toHaveLength(2)
  })

  // The router settles ties by exact positions, so noise left by a dragged band
  // would give other lines than the first load.
  it('routes with the exact positions of the new graph', async () => {
    const { routing, runs } = setup()
    routing.update(layout({ nodes: NODES.map((node) => ({ ...node, position: { x: node.position.x, y: node.position.y + 1e-13 } })) }))
    await runs[0].answer()
    routing.reset()
    routing.update(layout())
    expect(runs[1].request.workloads.map(({ y }) => y)).toEqual(NODES.map(({ position }) => position.y))
  })

  it('tries again after a failed run, though no Workload moved', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { routing, runs, asked } = setup()
    routing.update(layout())
    await runs[0].fail(new Error('worker blocked'))
    routing.reset()
    routing.update(layout())
    expect(asked()).toHaveLength(2)
  })
})

describe('withRoutes', () => {
  it("leaves another route of ELK's that a layout has brought meanwhile, as mergeRoutes does", () => {
    const at = { source: { x: 0, y: 0 }, target: { x: 1, y: 0 } }
    const ours: EdgeRoute = { points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], ...at, byRouter: true, elk: ELK_ROUTE }
    const cases: [EdgeRoute | undefined, boolean][] = [
      [undefined, true],
      [ELK_ROUTE, true],
      [{ ...ELK_ROUTE }, false],
      [{ ...ours }, true],
    ]
    for (const [current, replaced] of cases) {
      const [drawn] = withRoutes([edge('shop/cart', 'shop/web', '80', current)], new Map([['shop/cart->shop/web|80', ours]]))
      expect(drawn.data!.route).toBe(replaced ? ours : current)
      const known = new Map(current ? [['a', current]] : [])
      expect(mergeRoutes(known, new Map([['a', ours]])).get('a')).toBe(replaced ? ours : current)
    }
  })

  it('gives a new object only to edges that got a route', () => {
    const route: EdgeRoute = { points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], source: { x: 0, y: 0 }, target: { x: 1, y: 0 } }
    const [first, second] = withRoutes([CART_LEDGER, CART_DB], new Map([[CART_DB.id, route]]))
    expect(first).toBe(CART_LEDGER)
    expect(second.data?.route).toBe(route)
  })
})
