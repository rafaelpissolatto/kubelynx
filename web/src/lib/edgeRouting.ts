import type { Edge, Node } from '@xyflow/react'
import { chooseRoute, elkRouteOf, type EdgeRoute, type Point, type Rect } from './edgeRoute'
import type { RouteRequest } from './edgeRouter'
import { BAND_HEADER_HEIGHT, nodeRect, type NamespaceBandData, type WorkloadNodeData } from './layout'

// A laid-out graph as it is on screen.
export type RoutedLayout = { nodes: Node[]; edges: Edge[] }

type Ends = Pick<Edge, 'source' | 'target'>
type RunRouter = (request: RouteRequest) => Promise<Map<string, Point[]> | null>

const routeOf = (edge: Edge) => edge.data?.route as EdgeRoute | undefined

// A layout that ran meanwhile only puts another route of ELK's on an edge if
// it fits, so that one stays.
const mayReplace = (current: EdgeRoute | undefined, route: EdgeRoute) =>
  !current || !!current.byRouter || current === route.elk

export function withRoutes(edges: Edge[], routes: ReadonlyMap<string, EdgeRoute>): Edge[] {
  return edges.map((edge) => {
    const route = routes.get(edge.id)
    return route && mayReplace(routeOf(edge), route) ? { ...edge, data: { ...edge.data, route } } : edge
  })
}

// The same for the routes the next layout starts from.
export function mergeRoutes(known: ReadonlyMap<string, EdgeRoute>, routes: ReadonlyMap<string, EdgeRoute>) {
  return new Map([...known, ...[...routes].filter(([id, route]) => mayReplace(known.get(id), route))])
}

// How long after the last arrow key press a moved Workload counts as dropped.
// About the delay before a held key starts to repeat.
export const KEY_PAUSE_MS = 500

const workloadBoxes = ({ nodes }: RoutedLayout) =>
  new Map(nodes.filter((node) => node.type === 'workload').map((node) => [node.id, nodeRect(node)]))

// A band's delta, added to each Workload's position, leaves float noise.
function sameBoxes(a: ReadonlyMap<string, Rect>, b: ReadonlyMap<string, Rect>): boolean {
  const near = (p: number, q: number) => Math.abs(p - q) < 0.01
  return (
    a.size === b.size &&
    [...a].every(([id, box]) => {
      const other = b.get(id)
      return (
        !!other &&
        near(box.x, other.x) &&
        near(box.y, other.y) &&
        near(box.width, other.width) &&
        near(box.height, other.height)
      )
    })
  )
}

// Decides when edges need a route from our own router (issue #46), and hands
// the routes to `apply` when they are ready. The graph is on screen by then,
// with elbows.
//
// One rule covers a new view, a refresh, a Rearrange and a drop: every edge
// whose route doesn't fit the boxes is asked for, and one without a clear way
// not again until a box moves, comes, goes or changes size. So routes that
// fit never move, ELK's included, and a refresh that only changes rates
// routes nothing. An edge whose own route from ELK fits again gets that one
// back instead. Nothing is asked for during a drag.
export function createEdgeRouting(route: RunRouter, apply: (routes: Map<string, EdgeRoute>) => void) {
  let latest: RoutedLayout | null = null
  let seen: Edge[] | null = null
  // What `noWay` and the current run are true for.
  let boxes: ReadonlyMap<string, Rect> = new Map()
  let noWay = new Set<string>()
  // Compared by identity: a run that was replaced has nothing left to say.
  let running: object | null = null
  let dragging = false
  let keyPause: ReturnType<typeof setTimeout> | undefined

  // The line `known` gives this edge, or null if it doesn't fit the boxes.
  function placed({ source, target }: Ends, known: EdgeRoute | undefined): Point[] | null {
    const [from, to] = [boxes.get(source), boxes.get(target)]
    return (known && from && to && chooseRoute([known], from, to, boxes)?.points) || null
  }

  function show(routes: Map<string, EdgeRoute>) {
    latest = { ...latest!, edges: withRoutes(latest!.edges, routes) }
    apply(routes)
  }

  async function routeMissing() {
    if (!latest || running || dragging) return
    const wanted: RouteRequest['edges'] = []
    const replaced = new Map<string, EdgeRoute | undefined>()
    const restored = new Map<string, EdgeRoute>()
    const drawn: Point[][] = []
    for (const edge of latest.edges) {
      const { id, source, target } = edge
      const elk = elkRouteOf(routeOf(edge))
      let points = placed(edge, routeOf(edge))
      if (!points && (points = placed(edge, elk))) restored.set(id, elk!)
      if (points) drawn.push(points)
      else if (!noWay.has(id) && boxes.has(source) && boxes.has(target)) {
        wanted.push({ id, source, target })
        replaced.set(id, elk)
      }
    }
    const run = {}
    // Before `show`, which can lead straight back here.
    if (wanted.length > 0) running = run
    if (restored.size > 0) show(restored)
    if (running !== run) return

    let found: Map<string, Point[]> | null = null
    try {
      found = await route({
        workloads: latest.nodes
          .filter((node) => node.type === 'workload')
          .map((node) => ({
            id: node.id,
            namespace: (node.data as WorkloadNodeData).workload.namespace,
            ...boxes.get(node.id)!,
          })),
        bands: latest.nodes
          .filter((node) => node.type === 'namespaceBand')
          .map((node) => ({ namespace: (node.data as NamespaceBandData).namespace, ...nodeRect(node) })),
        headerHeight: BAND_HEADER_HEIGHT,
        edges: wanted,
        drawn,
      })
    } catch (err) {
      // Elbows are a fine graph, so this isn't a failed refresh.
      console.error('edge routing failed', err)
    }
    if (running !== run) return
    running = null
    const routes = new Map<string, EdgeRoute>()
    for (const edge of wanted) {
      const points = found?.get(edge.id)
      // Its ends are where they were when this was asked. If one is being
      // dragged again by now, the edge is drawn as an elbow all the same.
      const result: EdgeRoute | undefined = points && {
        points,
        source: boxes.get(edge.source)!,
        target: boxes.get(edge.target)!,
        byRouter: true,
        elk: replaced.get(edge.id),
      }
      if (placed(edge, result)) routes.set(edge.id, result!)
      else noWay.add(edge.id)
    }
    if (routes.size > 0) show(routes)
    // Edges that appeared meanwhile.
    void routeMissing()
  }

  return {
    // Call whenever what's on screen changes; null while there is no graph.
    update(layout: RoutedLayout | null) {
      if (layout?.nodes.some((node) => node.dragging)) {
        dragging = true
        return
      }
      const dropped = dragging
      dragging = false
      const next = layout ? workloadBoxes(layout) : new Map<string, Rect>()
      const moved = !sameBoxes(boxes, next)
      const sameEdges = layout?.edges === seen
      if (sameEdges && !moved && !dropped) return
      latest = layout
      seen = layout?.edges ?? null
      if (moved) {
        boxes = next
        noWay = new Set()
        running = null
      }
      clearTimeout(keyPause)
      // Only the arrow keys move a Workload without a drag or a new layout.
      if (sameEdges && !dropped) keyPause = setTimeout(routeMissing, KEY_PAUSE_MS)
      else void routeMissing()
    },
    // Call when another graph is about to replace this one, before `update`
    // can tell: routes on their way are for the old one, and every edge gets a
    // new try. A refresh doesn't call it.
    reset() {
      latest = null
      boxes = new Map()
      running = null
    },
  }
}
