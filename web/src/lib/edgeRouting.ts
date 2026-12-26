import type { Edge, Node } from '@xyflow/react'
import { chooseRoute, type EdgeRoute, type Point } from './edgeRoute'
import type { RouteRequest } from './edgeRouter'
import { BAND_HEADER_HEIGHT, nodeRect, type NamespaceBandData, type WorkloadNodeData } from './layout'

// A laid-out graph as it is on screen. `scope` is what its positions are
// saved under (positionScopeKey), so it changes with the arrangement.
export type RoutedLayout = { scope: string | null; nodes: Node[]; edges: Edge[] }

type RunRouter = (request: RouteRequest) => Promise<Map<string, Point[]> | null>

export function withRoutes(edges: Edge[], routes: ReadonlyMap<string, EdgeRoute>): Edge[] {
  return edges.map((edge) => {
    const route = routes.get(edge.id)
    return route ? { ...edge, data: { ...edge.data, route } } : edge
  })
}

const namespaceOf = (node: Node) => (node.data as WorkloadNodeData).workload.namespace

// The Workloads and their sizes, but not where they are: only a drag or a
// Rearrange moves them otherwise, and a drag must not route anything.
function shapeOf({ scope, nodes }: RoutedLayout): string {
  const boxes = nodes
    .filter((node) => node.type === 'workload')
    .map((node) => `${node.id} ${node.style?.width} ${node.style?.height}`)
  return [scope, ...boxes.sort()].join('\n')
}

// Decides when edges between namespaces need a route (issue #46), and hands
// the routes to `apply` when they are ready. The graph is on screen by then,
// with elbows.
//
// Each edge is asked for once per set of Workloads. So a refresh that only
// changes rates moves no line, an edge without a clear way isn't tried over
// and over, and a dragged Workload's edges stay elbows, until a Workload
// comes, goes or changes size.
export function createEdgeRouting(route: RunRouter, apply: (routes: Map<string, EdgeRoute>) => void) {
  let latest: RoutedLayout | null = null
  let seen: Edge[] | null = null
  let shape: string | null = null
  let asked = new Set<string>()
  // Compared by identity: a run that was replaced has nothing left to say.
  let running: object | null = null
  let fromScratch = false

  async function routeMissing() {
    if (!latest || running || latest.edges.every(({ id }) => asked.has(id))) return
    const workloads = new Map(latest.nodes.filter((node) => node.type === 'workload').map((node) => [node.id, node]))
    const boxes = new Map(Array.from(workloads, ([id, node]) => [id, nodeRect(node)]))
    const wanted: RouteRequest['edges'] = []
    const drawn: Point[][] = []
    for (const { id, source, target, data } of latest.edges) {
      const isNew = !asked.has(id)
      asked.add(id)
      const [from, to] = [boxes.get(source), boxes.get(target)]
      if (!from || !to) continue
      const known = data?.route as EdgeRoute | undefined
      // Not just any route: one that came back while a new graph was being
      // put on screen may not fit it.
      const fits = known && chooseRoute([known], from, to, boxes)
      if (fits) drawn.push(fits.points)
      if (namespaceOf(workloads.get(source)!) === namespaceOf(workloads.get(target)!)) continue
      if (!fits && isNew) wanted.push({ id, source, target })
    }
    if (wanted.length === 0) return

    const run = {}
    running = run
    let found: Map<string, Point[]> | null = null
    try {
      found = await route({
        workloads: Array.from(workloads.values(), (node) => ({ id: node.id, namespace: namespaceOf(node), ...boxes.get(node.id)! })),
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
    if (found && found.size > 0) {
      const routes = new Map<string, EdgeRoute>()
      for (const { id, source, target } of wanted) {
        const points = found.get(id)
        if (!points) continue
        // Where the boxes were when this was asked. If one has been dragged
        // since, the route no longer fits and the edge stays an elbow.
        routes.set(id, {
          points,
          source: workloads.get(source)!.position,
          target: workloads.get(target)!.position,
          byRouter: true,
        })
      }
      latest = { ...latest, edges: withRoutes(latest.edges, routes) }
      apply(routes)
    }
    // Edges that appeared meanwhile.
    void routeMissing()
  }

  return {
    // Call whenever what's on screen changes; null while there is no graph.
    update(layout: RoutedLayout | null) {
      // A drag moves Workloads on every frame, but only a layout makes new
      // edges.
      if (layout && layout.edges === seen) return
      latest = layout
      const next = layout && shapeOf(layout)
      if (next !== shape || fromScratch) {
        shape = next
        fromScratch = false
        asked = new Set()
        running = null
      }
      seen = layout?.edges ?? null
      void routeMissing()
    },
    // The next graph is laid out from scratch: every Workload may move.
    reset() {
      fromScratch = true
      running = null
    },
  }
}
