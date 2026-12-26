// Finds a way around Workload boxes for the edges ELK has no route for (issue
// #46). It lays out one namespace at a time, so it never sees edges between
// two, and it can't route around Workloads the user has put somewhere else.
// Pure, so it runs in a worker as well as in tests.
//
// How it works:
// 1. Lines are drawn along the sides and centres of every box, and in the
//    gaps around the bands. Routes run along those lines only.
// 2. Edges are grouped by their busiest Workload. One Dijkstra flood from it
//    finds the cheapest route to every Workload at the other end, so 300
//    edges to a DNS server cost about as much as one.
// 3. Edges that share a line are moved a few units apart.
//
// No route runs more than 2 units (OBSTACLE_INSET) inside a Workload's box.
// Bands of other namespaces and all band headers only cost extra, so they are
// crossed when going around would be long.
import { routeCrossesAny, type Point, type Rect } from './edgeRoute'

export type RouteRequest = {
  workloads: (Rect & { id: string; namespace: string })[]
  bands: (Rect & { namespace: string })[]
  // The strip at the top of each band that holds its name and buttons.
  headerHeight: number
  edges: { id: string; source: string; target: string }[]
  // Lines already on the graph. They stay; new ones keep off them.
  drawn: Point[][]
}

// Lines run this far from a box, which leaves an arrowhead room to be seen.
const CLEARANCE = 20
// Lines closer together than this count as one.
const LINE_GAP = 8
// No line of another box is used, and no edge moved, closer to a box than
// this.
const MARGIN = 8
// Lines around each band, as distances from it. Those of two neighbours fill
// the gap between them.
const BAND_LANES = [12, 24, 36]
// An edge doesn't leave a box closer than this to one of its corners.
const CORNER = 6

// Costs, in units of length. A bend is worth a detour of this much.
const BEND_COST = 80
// Added per unit inside the band of another namespace.
const BAND_COST = 1
// Crossing a header is worth a detour of this share of the drawing's width
// plus height. What counts as short depends on the drawing: on a large one,
// an edge is tens of thousands of units long. Its ends hold the name and the
// buttons, and cost twice as much. They are as wide as the buttons get at 50%
// zoom, where their text is drawn at twice the size.
const HEADER_DETOUR = 0.05
const MIN_HEADER_DETOUR = 80
const HEADER_END = 240

// Edges that share a line are put this far apart, if there is room, and at
// most SPREAD to either side of it.
const EDGE_GAP = 6
const SPREAD = 18

type Box = RouteRequest['workloads'][number]
type Axis = 'x' | 'y'
// Where an edge can leave a box: the grid cell in front of it, the direction
// it leaves in, the point on the border, and what using it costs.
type Port = { cell: number; vertical: 0 | 1; at: Point; cost: number }

const across = (axis: Axis): Axis => (axis === 'x' ? 'y' : 'x')
const sizeOf = (box: Rect, axis: Axis) => (axis === 'x' ? box.width : box.height)

// Index of the first value that isn't below `value`.
function lowerBound(sorted: ArrayLike<number>, value: number): number {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid] < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function mergeLines(wanted: number[], apart: number): number[] {
  const lines: number[] = []
  for (const value of wanted.sort((a, b) => a - b)) {
    if (lines.length === 0 || value - lines[lines.length - 1] >= apart) lines.push(value)
  }
  return lines
}

// The middle of every gap between two facing boxes that has room for a line,
// but not for one at CLEARANCE from either. Workloads outside the selected
// namespaces are packed that close, and could not be reached otherwise.
function narrowGaps(boxes: Rect[], axis: Axis): number[] {
  const side = across(axis)
  const middles = new Set<number>()
  for (const a of boxes) {
    const end = a[axis] + sizeOf(a, axis)
    for (const b of boxes) {
      const gap = b[axis] - end
      if (gap < 2 * MARGIN || gap >= CLEARANCE + MARGIN) continue
      if (a[side] < b[side] + sizeOf(b, side) && b[side] < a[side] + sizeOf(a, side)) middles.add(end + gap / 2)
    }
  }
  return mergeLines([...middles], 1)
}

// Drops repeated points and points in the middle of a straight run.
function simplify(points: Point[]): Point[] {
  const out: Point[] = []
  for (const p of points) {
    const last = out[out.length - 1]
    const before = out[out.length - 2]
    if (last && last.x === p.x && last.y === p.y) continue
    if (before && ((before.x === last.x && last.x === p.x) || (before.y === last.y && last.y === p.y))) {
      out.pop()
      // Straight out and back again.
      if (before.x === p.x && before.y === p.y) continue
    }
    out.push(p)
  }
  return out
}

// A binary heap of grid states, cheapest first.
class Queue {
  private costs = new Float64Array(1 << 14)
  private states = new Int32Array(1 << 14)
  size = 0

  push(cost: number, state: number) {
    if (this.size === this.costs.length) {
      const costs = new Float64Array(this.size * 2)
      const states = new Int32Array(this.size * 2)
      costs.set(this.costs)
      states.set(this.states)
      this.costs = costs
      this.states = states
    }
    const { costs, states } = this
    let i = this.size++
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (costs[parent] <= cost) break
      costs[i] = costs[parent]
      states[i] = states[parent]
      i = parent
    }
    costs[i] = cost
    states[i] = state
  }

  pop(): number {
    const { costs, states } = this
    const top = states[0]
    const n = --this.size
    const cost = costs[n]
    const state = states[n]
    let i = 0
    for (;;) {
      let child = 2 * i + 1
      if (child >= n) break
      if (child + 1 < n && costs[child + 1] < costs[child]) child++
      if (costs[child] >= cost) break
      costs[i] = costs[child]
      states[i] = states[child]
      i = child
    }
    costs[i] = cost
    states[i] = state
    return top
  }
}

// The lines, what stands on them, and what it costs to follow them. A cell is
// where two lines cross: row * width + column.
class Grid {
  readonly xs: number[]
  readonly ys: number[]
  private readonly blocked: Uint8Array
  // Cost of the step from a cell to the next one right, and down.
  private readonly baseRight: Float64Array
  private readonly baseDown: Float64Array
  private readonly right: Float64Array
  private readonly down: Float64Array
  // Per state (cell * 2 + 1 if it was entered vertically).
  private readonly cost: Float64Array
  private readonly from: Int32Array
  private readonly seen: Uint8Array // 0 new, 1 queued, 2 done
  private readonly queue = new Queue()
  private readonly bands: RouteRequest['bands']

  constructor({ workloads, bands, headerHeight }: RouteRequest) {
    this.bands = bands
    const lines = (axis: Axis) => {
      const aroundBoxes = workloads.flatMap((box) => {
        const size = sizeOf(box, axis)
        return [box[axis] - CLEARANCE, box[axis] + size / 2, box[axis] + size + CLEARANCE]
      })
      const aroundBands = bands.flatMap((band) =>
        BAND_LANES.flatMap((lane) => [band[axis] - lane, band[axis] + sizeOf(band, axis) + lane]),
      )
      return [...narrowGaps(workloads, axis), ...mergeLines([...aroundBoxes, ...aroundBands], LINE_GAP)].sort(
        (a, b) => a - b,
      )
    }
    this.xs = lines('x')
    this.ys = lines('y')
    const cells = this.xs.length * this.ys.length
    this.blocked = new Uint8Array(cells)
    this.baseRight = new Float64Array(cells)
    this.baseDown = new Float64Array(cells)
    this.right = new Float64Array(cells)
    this.down = new Float64Array(cells)
    this.cost = new Float64Array(cells * 2)
    this.from = new Int32Array(cells * 2)
    this.seen = new Uint8Array(cells * 2)

    const width = this.xs.length
    for (let row = 0; row < this.ys.length; row++) {
      for (let col = 0; col < width; col++) {
        this.baseRight[row * width + col] = this.xs[col + 1] - this.xs[col]
        this.baseDown[row * width + col] = this.ys[row + 1] - this.ys[row]
      }
    }
    const extent = this.xs[width - 1] - this.xs[0] + this.ys[this.ys.length - 1] - this.ys[0]
    const headerCost = Math.max(MIN_HEADER_DETOUR, HEADER_DETOUR * extent) / headerHeight
    for (const band of bands) {
      const header = { ...band, height: headerHeight }
      const end = Math.min(HEADER_END, band.width / 2)
      for (const area of [header, { ...header, width: end }, { ...header, x: band.x + band.width - end, width: end }]) {
        this.charge(this.baseRight, this.baseDown, area, headerCost)
      }
    }
    for (const box of workloads) {
      const [left, end] = this.span('x', box, MARGIN)
      const [top, bottom] = this.span('y', box, MARGIN)
      for (let row = top; row < bottom; row++) this.blocked.fill(1, row * width + left, row * width + end)
    }
  }

  // The lines that run less than `margin` away from the box, or through it.
  private span(axis: Axis, box: Rect, margin: number): [first: number, end: number] {
    const lines = axis === 'x' ? this.xs : this.ys
    return [
      lowerBound(lines, box[axis] - margin + 0.01),
      lowerBound(lines, box[axis] + sizeOf(box, axis) + margin - 0.01),
    ]
  }

  // Makes every step dearer by `perUnit` for the part of it inside `area`.
  private charge(right: Float64Array, down: Float64Array, area: Rect, perUnit: number) {
    const width = this.xs.length
    const [left, endCol] = this.span('x', area, 0)
    const [top, endRow] = this.span('y', area, 0)
    const inside = (lines: number[], i: number, axis: Axis) =>
      Math.max(0, Math.min(lines[i + 1], area[axis] + sizeOf(area, axis)) - Math.max(lines[i], area[axis]))
    for (let col = Math.max(0, left - 1); col < endCol && col + 1 < width; col++) {
      const extra = inside(this.xs, col, 'x') * perUnit
      for (let row = top; row < endRow; row++) right[row * width + col] += extra
    }
    for (let row = Math.max(0, top - 1); row < endRow && row + 1 < this.ys.length; row++) {
      const extra = inside(this.ys, row, 'y') * perUnit
      for (let col = left; col < endCol; col++) down[row * width + col] += extra
    }
  }

  // Every line that meets a side of the box is a place to leave it. The
  // middle of a side is preferred.
  private ports(box: Rect): Port[] {
    const ports: Port[] = []
    const width = this.xs.length
    const add = (col: number, row: number, vertical: 0 | 1, at: Point, offCentre: number) => {
      const cell = row * width + col
      if (col < 0 || row < 0 || col >= width || row >= this.ys.length || this.blocked[cell]) return
      const reach = Math.abs(this.xs[col] - at.x) + Math.abs(this.ys[row] - at.y)
      ports.push({ cell, vertical, at, cost: reach + offCentre })
    }
    const [left, right] = this.span('x', box, MARGIN)
    const [top, bottom] = this.span('y', box, MARGIN)
    for (let row = lowerBound(this.ys, box.y + CORNER); this.ys[row] <= box.y + box.height - CORNER; row++) {
      const y = this.ys[row]
      const offCentre = Math.abs(y - box.y - box.height / 2) / 2
      add(left - 1, row, 0, { x: box.x, y }, offCentre)
      add(right, row, 0, { x: box.x + box.width, y }, offCentre)
    }
    for (let col = lowerBound(this.xs, box.x + CORNER); this.xs[col] <= box.x + box.width - CORNER; col++) {
      const x = this.xs[col]
      const offCentre = Math.abs(x - box.x - box.width / 2) / 4
      add(col, top - 1, 1, { x, y: box.y }, offCentre)
      add(col, bottom, 1, { x, y: box.y + box.height }, offCentre)
    }
    return ports
  }

  // The cheapest route from `hub` to each of `leaves`; null where there is
  // none. The hub's own band is free. A leaf's isn't, which only makes a
  // route enter it close to the leaf.
  flood(hub: Box, leaves: Box[]): (Point[] | null)[] {
    const { xs, ys, blocked, right, down, cost, from, seen, queue } = this
    const width = xs.length
    right.set(this.baseRight)
    down.set(this.baseDown)
    for (const band of this.bands) if (band.namespace !== hub.namespace) this.charge(right, down, band, BAND_COST)
    seen.fill(0)
    queue.size = 0

    const startAt = new Map<number, Point>()
    for (const port of this.ports(hub)) {
      const state = port.cell * 2 + port.vertical
      if (seen[state] && cost[state] <= port.cost) continue
      seen[state] = 1
      cost[state] = port.cost
      from[state] = -1
      startAt.set(state, port.at)
      queue.push(port.cost, state)
    }
    const goals = new Map<number, (Port & { leaf: number })[]>()
    const best = leaves.map(() => ({ cost: Infinity, state: -1, at: { x: 0, y: 0 } }))
    leaves.forEach((box, leaf) => {
      for (const port of this.ports(box)) {
        const here = goals.get(port.cell)
        if (here) here.push({ ...port, leaf })
        else goals.set(port.cell, [{ ...port, leaf }])
      }
    })

    for (let steps = 1; queue.size > 0; steps++) {
      const state = queue.pop()
      if (seen[state] === 2) continue
      seen[state] = 2
      const spent = cost[state]
      const cell = state >> 1
      const vertical = state & 1
      for (const goal of goals.get(cell) ?? []) {
        const total = spent + goal.cost + (goal.vertical === vertical ? 0 : BEND_COST)
        if (total < best[goal.leaf].cost) best[goal.leaf] = { cost: total, state, at: goal.at }
      }
      // Nothing still queued can beat what every leaf already has. Checked
      // now and then: it isn't worth it on every step.
      if (steps % 256 === 0 && best.every((found) => found.cost <= spent)) break

      const visit = (next: number, nextVertical: 0 | 1, step: number) => {
        const nextState = next * 2 + nextVertical
        if (blocked[next] || seen[nextState] === 2) return
        const total = spent + step + (nextVertical === vertical ? 0 : BEND_COST)
        if (seen[nextState] === 1 && cost[nextState] <= total) return
        // Arriving the other way and turning here is no dearer.
        if (seen[nextState ^ 1] && cost[nextState ^ 1] + BEND_COST <= total) return
        seen[nextState] = 1
        cost[nextState] = total
        from[nextState] = state
        queue.push(total, nextState)
      }
      const col = cell % width
      if (col > 0) visit(cell - 1, 0, right[cell - 1])
      if (col < width - 1) visit(cell + 1, 0, right[cell])
      if (cell >= width) visit(cell - width, 1, down[cell - width])
      if (cell + width < blocked.length) visit(cell + width, 1, down[cell])
    }

    return best.map((found) => {
      if (found.state < 0) return null
      const points = [found.at]
      let state = found.state
      for (; ; state = from[state]) {
        points.push({ x: xs[(state >> 1) % width], y: ys[Math.floor((state >> 1) / width)] })
        if (from[state] === -1) break
      }
      points.push(startAt.get(state)!)
      return simplify(points.reverse())
    })
  }
}

type Edge = RouteRequest['edges'][number]

// Each edge under the busiest of its two ends, busiest first.
function groupByHub(edges: Edge[]): Map<string, Edge[]> {
  const left = new Set(edges)
  const groups = new Map<string, Edge[]>()
  while (left.size > 0) {
    const count = new Map<string, number>()
    for (const { source, target } of left) for (const id of [source, target]) count.set(id, (count.get(id) ?? 0) + 1)
    const [hub] = [...count].reduce((a, b) => (b[1] > a[1] || (b[1] === a[1] && b[0] < a[0]) ? b : a))
    const own = [...left].filter(({ source, target }) => source === hub || target === hub)
    groups.set(hub, own)
    for (const edge of own) left.delete(edge)
  }
  return groups
}

// The straight pieces already placed, found by how far along the other axis
// they lie.
class Placed {
  private readonly rows = { x: new Map<number, [at: number, lo: number, hi: number][]>(), y: new Map<number, [number, number, number][]>() }

  add(points: Point[]) {
    for (let i = 1; i < points.length; i++) {
      const along: Axis = points[i].y === points[i - 1].y ? 'x' : 'y'
      const at = points[i][across(along)]
      const [lo, hi] = [points[i - 1][along], points[i][along]].sort((a, b) => a - b)
      const key = Math.floor(at / EDGE_GAP)
      const row = this.rows[along].get(key)
      if (row) row.push([at, lo, hi])
      else this.rows[along].set(key, [[at, lo, hi]])
    }
  }

  // How much of a line would run right next to others: the length of each
  // stretch, less the further apart the two are.
  crowding(along: Axis, at: number, lo: number, hi: number): number {
    let sum = 0
    const key = Math.floor(at / EDGE_GAP)
    for (let k = key - 1; k <= key + 1; k++) {
      for (const [otherAt, otherLo, otherHi] of this.rows[along].get(k) ?? []) {
        const distance = Math.abs(otherAt - at)
        const shared = Math.min(hi, otherHi) - Math.max(lo, otherLo)
        if (shared > 0 && distance < EDGE_GAP) sum += shared * (1 - distance / EDGE_GAP)
      }
    }
    return sum
  }
}

const OFFSETS = Array.from({ length: (SPREAD / EDGE_GAP) * 4 + 1 }, (_, i) => (i % 2 ? 1 : -1) * Math.ceil(i / 2) * (EDGE_GAP / 2))

// Moves each straight piece of a route sideways to where the fewest other
// lines run, staying clear of boxes, and out of bands and headers it wasn't
// in already.
function spread(points: Point[], source: Box, target: Box, keepOff: Rect[], placed: Placed): Point[] {
  const moved = points.map((p) => ({ ...p }))
  for (let i = 1; i < moved.length; i++) {
    const [a, b] = [moved[i - 1], moved[i]]
    const along: Axis = a.y === b.y ? 'x' : 'y'
    const side = across(along)
    const at = a[side]
    const [lo, hi] = [a[along], b[along]].sort((p, q) => p - q)
    const ends = [...(i === 1 ? [source] : []), ...(i === moved.length - 1 ? [target] : [])]
    let min = -Infinity
    let max = Infinity
    for (const box of keepOff) {
      if (ends.includes(box as Box) || box[along] >= hi + MARGIN || box[along] + sizeOf(box, along) <= lo - MARGIN) continue
      const [near, far] = [box[side], box[side] + sizeOf(box, side)]
      if (far <= at) min = Math.max(min, far + MARGIN)
      else if (near >= at) max = Math.min(max, near - MARGIN)
    }
    // The end of an edge stays on its box.
    for (const box of ends) {
      min = Math.max(min, box[side] + CORNER)
      max = Math.min(max, box[side] + sizeOf(box, side) - CORNER)
    }
    let best = { crowding: Infinity, offset: 0 }
    for (const offset of OFFSETS) {
      if (offset !== 0 && (at + offset < min || at + offset > max)) continue
      const crowding = placed.crowding(along, at + offset, lo, hi)
      if (crowding < best.crowding) best = { crowding, offset }
      if (crowding === 0) break
    }
    a[side] += best.offset
    b[side] += best.offset
  }
  return simplify(moved)
}

// Routes by edge id, from source to target. An edge with no clear way isn't
// in the result. The same request gives the same routes, whatever the order
// of its lists.
export function routeEdges(request: RouteRequest): Map<string, Point[]> {
  const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : 1)
  const boxes = new Map(request.workloads.map((box) => [box.id, box]))
  const edges = request.edges
    .filter(({ source, target }) => source !== target && boxes.has(source) && boxes.has(target))
    .sort(byId)
  const grid = new Grid(request)

  const found = new Map<string, Point[]>()
  for (const [hub, group] of groupByHub(edges)) {
    const leaves = [...new Set(group.map(({ source, target }) => (source === hub ? target : source)))]
    const routes = grid.flood(boxes.get(hub)!, leaves.map((id) => boxes.get(id)!))
    for (const { id, source, target } of group) {
      const points = routes[leaves.indexOf(source === hub ? target : source)]
      if (points) found.set(id, source === hub ? points : points.toReversed())
    }
  }

  const keepOff: Rect[] = [
    ...request.workloads,
    ...request.bands,
    ...request.bands.flatMap((band) => {
      const header = { ...band, height: request.headerHeight }
      const end = Math.min(HEADER_END, band.width / 2)
      // Its buttons on their own too, for a line that crosses beside them.
      return [header, { ...header, x: band.x + band.width - end, width: end }]
    }),
  ]
  const placed = new Placed()
  for (const points of request.drawn) placed.add(points)
  const result = new Map<string, Point[]>()
  for (const { id, source, target } of edges) {
    const direct = found.get(id)
    if (!direct) continue
    // Moving one piece stretches its neighbours, so the outcome is checked,
    // against the edge's own boxes too. Boxes that touch can leave a single
    // point, which draws nothing.
    const apart = spread(direct, boxes.get(source)!, boxes.get(target)!, keepOff, placed)
    const points = [apart, direct].find(
      (candidate) => candidate.length > 1 && !routeCrossesAny(candidate, request.workloads),
    )
    if (!points) continue
    placed.add(points)
    result.set(id, points)
  }
  return result
}
