import { describe, expect, it } from 'vitest'
import { endsOnBoxes, type EdgeRoute } from './edgeRoute'
import { createEdgeRouting } from './edgeRouting'
import { finishLayout, nodeRect, planLayout } from './layout'
import type { Flow, Graph } from './topology'

const CANVAS = { width: 1100, height: 780 }
const ID = 'shop/cart->data/db|TCP|5432'

const flow: Flow = {
  source: 'shop/cart',
  target: 'data/db',
  protocol: 'TCP',
  port: '5432',
  rate: 1,
  metric: 'bytes',
  query: '',
}
// An owner kind adds a row to a box, as a first port does.
const graphOf = ({ tall = [] as string[] } = {}): Graph => ({
  nodes: [
    { id: 'data/db', name: 'db', namespace: 'data' },
    { id: 'shop/cart', name: 'cart', namespace: 'shop' },
  ].map((node) => (tall.includes(node.id) ? { ...node, ownerKind: 'StatefulSet' } : node)),
  edges: [flow],
})

type Box = { x: number; y: number; width: number; height: number }
const middle = (box: Box) => box.y + box.height / 2
const nearBottom = (box: Box) => box.y + box.height - 6

// Lays `before` out with a route from cart's right side to db's, then lays
// out `after` over the same positions, as a refresh does.
async function refresh(before: Graph, after: Graph, leave: (box: Box) => number, arrive: (box: Box) => number) {
  const first = finishLayout(await planLayout(before, 'vertical', CANVAS))
  const [db, cart] = ['data/db', 'shop/cart'].map((id) => nodeRect(first.nodes.find((node) => node.id === id)!))
  const lane = Math.max(cart.x + cart.width, db.x + db.width) + 40
  const route: EdgeRoute = {
    points: [
      { x: cart.x + cart.width, y: leave(cart) },
      { x: lane, y: leave(cart) },
      { x: lane, y: arrive(db) },
      { x: db.x + db.width, y: arrive(db) },
    ],
    source: { x: cart.x, y: cart.y },
    target: { x: db.x, y: db.y },
    byRouter: true,
  }
  const { nodes, edges } = finishLayout(
    await planLayout(after, 'vertical', CANVAS),
    Object.fromEntries(first.positions),
    new Map([[ID, route]]),
  )
  const asked: string[] = []
  createEdgeRouting(
    async (request) => (asked.push(...request.edges.map(({ id }) => id)), null),
    () => {},
  ).update({ nodes, edges })
  return { kept: edges[0].data!.route === route, asked }
}

describe('routes from our own router across a refresh (issue #46)', () => {
  it('keeps a route while both boxes are the same', async () => {
    const graph = graphOf({ tall: ['data/db', 'shop/cart'] })
    expect(await refresh(graph, graph, nearBottom, nearBottom)).toEqual({ kept: true, asked: [] })
  })

  it.each([
    ['source', 'shop/cart', nearBottom, middle],
    ['target', 'data/db', middle, nearBottom],
  ] as const)('drops one that ends below a box that shrank, and asks again: %s', async (_, id, leave, arrive) => {
    expect(await refresh(graphOf({ tall: [id] }), graphOf(), leave, arrive)).toEqual({ kept: false, asked: [ID] })
  })

  it('keeps one whose ends are still on both boxes after one shrank', async () => {
    const result = await refresh(graphOf({ tall: ['data/db'] }), graphOf(), middle, (box) => box.y + 10)
    expect(result).toEqual({ kept: true, asked: [] })
  })

  // A Workload was dropped on ELK's route and taken off again: both fit now.
  it("keeps one inside a namespace, though ELK's own fits too", async () => {
    const inside = { ...flow, target: 'shop/web' }
    const id = 'shop/cart->shop/web|TCP|5432'
    const plan = await planLayout(
      { nodes: ['shop/cart', 'shop/web'].map((id) => ({ id, name: id.slice(5), namespace: 'shop' })), edges: [inside] },
      'vertical',
      CANVAS,
    )
    const { positions, routes } = finishLayout(plan)
    const known = Object.fromEntries(positions)
    const elk = routes.get(id)!
    const [cart, web] = ['shop/cart', 'shop/web'].map((id) => positions.get(id)!)
    const above = Math.min(cart.y, web.y) - 40
    const detour: EdgeRoute = {
      points: [
        { x: cart.x + 110, y: cart.y },
        { x: cart.x + 110, y: above },
        { x: web.x + 110, y: above },
        { x: web.x + 110, y: web.y },
      ],
      source: cart,
      target: web,
      byRouter: true,
    }
    const drawn = (route: EdgeRoute) => finishLayout(plan, known, new Map([[id, route]])).edges[0].data!.route
    expect(drawn(detour)).toBe(detour)
    // One that no longer fits gives way.
    expect(drawn({ ...detour, target: { x: 0, y: 900 } })).toEqual(elk)
    // ELK's is kept for when the Workload is moved back.
    known['shop/web'] = { x: web.x + 500, y: web.y + 500 }
    expect(drawn({ ...detour, elk })).toBe(elk)
    expect(drawn(elk)).toBe(elk)
  })

  it('tells an end on a border from one inside or beside the box', () => {
    const box = { x: 0, y: 0, width: 220, height: 72 }
    const far = { x: 500, y: 0, width: 220, height: 72 }
    const holds = (from: { x: number; y: number }, to: { x: number; y: number }) =>
      endsOnBoxes([from, to], box, far)
    expect(holds({ x: 100, y: 72 }, { x: 500, y: 36 })).toBe(true)
    // The old bottom border of a box that has grown.
    expect(holds({ x: 100, y: 50 }, { x: 500, y: 36 })).toBe(false)
    expect(holds({ x: 220, y: 36 }, { x: 600, y: 50 })).toBe(false)
    // In line with a border, past its end.
    expect(holds({ x: 220, y: 90 }, { x: 500, y: 36 })).toBe(false)
    expect(holds({ x: 220, y: 36 }, { x: 800, y: 72 })).toBe(false)
  })
})
