import { describe, expect, it } from 'vitest'
import { routeEdges, type RouteRequest } from './edgeRouter'
import type { Point, Rect } from './edgeRoute'

const HEADER = 40

// Boxes 220 x 72 in bands with the app's own padding, at the given spots.
function request(
  workloads: Record<string, [x: number, y: number]>,
  edges: [source: string, target: string, id?: string][],
): RouteRequest {
  const boxes = Object.entries(workloads).map(([id, [x, y]]) => ({
    id,
    namespace: id.split('/')[0],
    x,
    y,
    width: 220,
    height: 72,
  }))
  const bands = [...new Set(boxes.map((box) => box.namespace))].map((namespace) => {
    const own = boxes.filter((box) => box.namespace === namespace)
    const x = Math.min(...own.map((box) => box.x)) - 24
    const y = Math.min(...own.map((box) => box.y)) - HEADER
    return {
      namespace,
      x,
      y,
      width: Math.max(...own.map((box) => box.x + box.width)) + 24 - x,
      height: Math.max(...own.map((box) => box.y + box.height)) + 24 - y,
    }
  })
  return {
    workloads: boxes,
    bands,
    headerHeight: HEADER,
    edges: edges.map(([source, target, id = `${source}->${target}`]) => ({ id, source, target })),
    drawn: [],
  }
}

// Independent of the router's own geometry: any point along the line, one
// unit apart, strictly inside the box.
function passesThrough(points: Point[], { x, y, width, height }: Rect): boolean {
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]]
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y))
    for (let s = 0; s <= steps; s++) {
      const px = a.x + ((b.x - a.x) * s) / (steps || 1)
      const py = a.y + ((b.y - a.y) * s) / (steps || 1)
      if (px > x && px < x + width && py > y && py < y + height) return true
    }
  }
  return false
}

function isOnBorder({ x, y }: Point, box: Rect): boolean {
  const insideX = x >= box.x && x <= box.x + box.width
  const insideY = y >= box.y && y <= box.y + box.height
  return (insideX && (y === box.y || y === box.y + box.height)) || (insideY && (x === box.x || x === box.x + box.width))
}

const boxOf = (req: RouteRequest, id: string) => req.workloads.find((box) => box.id === id)!
const bandOf = (req: RouteRequest, namespace: string) => req.bands.find((band) => band.namespace === namespace)!
const headerOf = (req: RouteRequest, namespace: string) => ({ ...bandOf(req, namespace), height: HEADER })
const bends = (points: Point[]) => points.length - 2

// cart, web and ledger in one row, as in `istio-problems`: a straight line
// from cart to ledger would read as web -> ledger.
const ROW = { 'shop/cart': [0, 0], 'shop/web': [320, 0], 'payments/ledger': [720, 0] } satisfies Record<string, [number, number]>

describe('routeEdges', () => {
  it('goes around a Workload that stands between the two ends', () => {
    const req = request(ROW, [['shop/cart', 'payments/ledger']])
    const points = routeEdges(req).get('shop/cart->payments/ledger')!
    expect(passesThrough(points, boxOf(req, 'shop/web'))).toBe(false)
    expect(isOnBorder(points[0], boxOf(req, 'shop/cart'))).toBe(true)
    expect(isOnBorder(points.at(-1)!, boxOf(req, 'payments/ledger'))).toBe(true)
    for (let i = 1; i < points.length; i++) {
      expect(points[i].x === points[i - 1].x || points[i].y === points[i - 1].y).toBe(true)
    }
  })

  it('draws a straight line when nothing is in the way', () => {
    const req = request({ 'shop/cart': [0, 0], 'payments/ledger': [500, 0] }, [['shop/cart', 'payments/ledger']])
    expect(routeEdges(req).get('shop/cart->payments/ledger')).toEqual([
      { x: 220, y: 36 },
      { x: 500, y: 36 },
    ])
  })

  it('goes around an unrelated namespace when the detour is short', () => {
    // There is room below b/three inside its band, but a little further down
    // there is room outside it.
    const req = request({ 'a/one': [0, 0], 'b/two': [320, -200], 'b/three': [1220, 0], 'c/four': [1640, 0] }, [['a/one', 'c/four']])
    const points = routeEdges(req).get('a/one->c/four')!
    expect(passesThrough(points, bandOf(req, 'b'))).toBe(false)
  })

  it('crosses a header beside its buttons when that is close by', () => {
    const req = request({ 'a/one': [2700, -300], 'b/wide': [0, 0] }, [['a/one', 'b/wide']])
    boxOf(req, 'b/wide').width = 3000
    // So that it can't simply go round the end.
    req.workloads.push({ id: 'c/side', namespace: 'c', x: 3010, y: -20, width: 220, height: 800 })
    const band = bandOf(req, 'b')
    band.width = 3048
    const points = routeEdges(req).get('a/one->b/wide')!
    expect(passesThrough(points, headerOf(req, 'b'))).toBe(true)
    expect(passesThrough(points, { x: band.x + band.width - 230, y: band.y, width: 230, height: 32 })).toBe(false)
  })

  it('crosses an unrelated namespace, but none of its Workloads, when going around is long', () => {
    const wall = Object.fromEntries(
      Array.from({ length: 21 }, (_, i) => [`wall/w${i}`, [(i - 10) * 300 + 40, 300] as [number, number]]),
    )
    const req = request({ 'a/one': [0, 0], ...wall, 'c/three': [0, 600] }, [['a/one', 'c/three']])
    const points = routeEdges(req).get('a/one->c/three')!
    expect(passesThrough(points, bandOf(req, 'wall'))).toBe(true)
    for (const box of req.workloads) expect(passesThrough(points, box)).toBe(false)
  })

  it('leaves by the side rather than up through its own header', () => {
    const req = request({ 'a/one': [0, 0], 'b/two': [320, 0], 'c/three': [640, 0] }, [['a/one', 'c/three']])
    const points = routeEdges(req).get('a/one->c/three')!
    for (const namespace of ['a', 'b', 'c']) expect(passesThrough(points, headerOf(req, namespace))).toBe(false)
  })

  it('has no route for an edge whose Workload is boxed in by another one', () => {
    const req = request({ 'a/one': [0, 0], 'b/two': [600, 0] }, [['a/one', 'b/two']])
    req.workloads.push({ id: 'c/over', namespace: 'c', x: -40, y: -40, width: 300, height: 152 })
    expect(routeEdges(req).size).toBe(0)
  })

  // Boxes dropped anywhere, some of them on top of each other.
  it('draws a line that runs behind no Workload, or none at all, however the boxes lie', () => {
    let seed = 1
    const random = (max: number) => {
      seed = (seed * 48271) % 2147483647
      return seed % max
    }
    let drawn = 0
    for (let round = 0; round < 300; round++) {
      const spots: Record<string, [number, number]> = {}
      for (let i = 0; i < 12; i++) spots[`ns${i % 3}/w${i}`] = [random(1100), random(700)]
      const ids = Object.keys(spots)
      const req = request(spots, ids.flatMap((id, i) => [1, 2, 4].map((k): [string, string] => [id, ids[(i + k) % 12]])))
      for (const [id, points] of routeEdges(req)) {
        drawn++
        expect(points.length, id).toBeGreaterThan(1)
        for (const { x, y, width, height, id: box } of req.workloads) {
          const inside = { x: x + 2, y: y + 2, width: width - 4, height: height - 4 }
          expect(passesThrough(points, inside), `round ${round}: ${id} behind ${box}`).toBe(false)
        }
      }
    }
    expect(drawn).toBeGreaterThan(1000)
  })

  // Workloads outside the selected namespaces are packed this close.
  it('reaches a Workload in the middle of a pack', () => {
    const spots: Record<string, [number, number]> = { 'b/out': [1100, 700] }
    for (let col = 0; col < 3; col++) for (let row = 0; row < 3; row++) spots[`a/${col}${row}`] = [col * 240, row * 92]
    const req = request(spots, [['b/out', 'a/11']])
    const points = routeEdges(req).get('b/out->a/11')
    expect(points).toBeDefined()
    for (const box of req.workloads) expect(passesThrough(points!, box), box.id).toBe(false)
  })

  it('has no route between boxes that touch at one point', () => {
    const req = request({ 'a/one': [0, 0], 'b/two': [220, 0] }, [['a/one', 'b/two']])
    for (const points of routeEdges(req).values()) expect(points.length).toBeGreaterThan(1)
  })

  // One Workload dropped partly onto another: the way out and back is no line.
  it('has no route that ends where it starts', () => {
    for (const spot of [[80, 0], [0, 18]] satisfies [number, number][]) {
      expect(routeEdges(request({ 'a/one': [0, 0], 'b/two': spot }, [['a/one', 'b/two']])).size).toBe(0)
    }
  })

  it('keeps the ends of an edge off the corners of its boxes', () => {
    const flows = ['p', 'q', 'r', 's', 't', 'u']
    for (let y = -64; y <= 64; y += 4) {
      const req = request({ 'a/one': [0, 0], 'b/two': [500, y] }, flows.map((id) => ['a/one', 'b/two', id]))
      for (const points of routeEdges(req).values()) {
        for (const [end, id] of [[points[0], 'a/one'], [points.at(-1)!, 'b/two']] as const) {
          const box = boxOf(req, id)
          const alongSide = end.x === box.x || end.x === box.x + box.width ? end.y - box.y : null
          const fromCorner = alongSide === null ? Math.min(end.x - box.x, box.x + 220 - end.x) : Math.min(alongSide, 72 - alongSide)
          expect(fromCorner, `${id} at ${y}`).toBeGreaterThanOrEqual(6)
        }
      }
    }
  })

  it('ignores an edge to a Workload that is not there', () => {
    expect(routeEdges(request({ 'a/one': [0, 0] }, [['a/one', 'b/gone']])).size).toBe(0)
  })

  it('keeps flows between the same two Workloads apart', () => {
    const ids = ['x', 'y', 'z']
    const req = request(ROW, ids.map((id) => ['shop/cart', 'payments/ledger', id]))
    const routes = routeEdges(req)
    // The longest run is where they would be told apart.
    const run = (points: Point[]) => {
      const i = points.findIndex((p, k) => k > 0 && Math.abs(p.x - points[k - 1].x) > 300)
      return points[i].y
    }
    const at = ids.map((id) => run(routes.get(id)!)).sort((a, b) => a - b)
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(3)
    expect(at[2] - at[1]).toBeGreaterThanOrEqual(3)
    for (const points of routes.values()) expect(passesThrough(points, boxOf(req, 'shop/web'))).toBe(false)
  })

  it('keeps a new flow off a line that is already drawn', () => {
    const first = request(ROW, [['shop/cart', 'payments/ledger', 'x']])
    const drawn = routeEdges(first).get('x')!
    const second = { ...request(ROW, [['shop/cart', 'payments/ledger', 'y']]), drawn: [drawn] }
    expect(routeEdges(second).get('y')).not.toEqual(drawn)
    expect(bends(routeEdges(second).get('y')!)).toBe(bends(drawn))
  })

  it('gives the same routes whatever order it is asked in', () => {
    const spots: Record<string, [number, number]> = {}
    for (let i = 0; i < 24; i++) spots[`ns${i % 4}/w${i}`] = [(i % 4) * 700 + (Math.floor(i / 4) % 2) * 300, Math.floor(i / 8) * 140]
    const ids = Object.keys(spots)
    const edges = ids.flatMap((id, i): [string, string][] => [
      [id, ids[0]],
      [ids[(i * 7 + 3) % 24], id],
    ])
    const req = request(spots, edges.filter(([a, b]) => a.split('/')[0] !== b.split('/')[0]))
    const shuffled = {
      ...req,
      workloads: req.workloads.toReversed(),
      bands: req.bands.toReversed(),
      edges: req.edges.toReversed(),
    }
    const expected = routeEdges(req)
    expect(expected.size).toBeGreaterThan(20)
    const actual = routeEdges(shuffled)
    expect(actual.size).toBe(expected.size)
    for (const [id, points] of expected) expect(actual.get(id), id).toEqual(points)
  })
})
