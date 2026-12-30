import { flowId, MASKED_NODE_ID, type Flow } from './topology'

export type HopDepth = 1 | 2 | 'all'

export const HOP_DEPTHS: readonly HopDepth[] = [1, 2, 'all']

// Upstream follows flows backwards to callers, downstream forwards to
// dependencies; the two are walked independently.
export interface FocusDepth {
  upstream: HopDepth
  downstream: HopDepth
}

export const DEFAULT_FOCUS_DEPTH: FocusDepth = { upstream: 1, downstream: 1 }

export interface FocusReach {
  // The workload itself plus every caller and dependency.
  nodes: Set<string>
  // Flow IDs on the walked paths.
  edges: Set<string>
  callers: Set<string>
  dependencies: Set<string>
}

type Endpoint = 'source' | 'target'

function index(edges: Flow[], by: Endpoint): Map<string, Flow[]> {
  const out = new Map<string, Flow[]>()
  for (const flow of edges) {
    const list = out.get(flow[by])
    if (list) list.push(flow)
    else out.set(flow[by], [flow])
  }
  return out
}

// Breadth-first, so each workload is reached at its shortest hop count. Every
// flow leaving a node within the depth is lit even if its far end was already
// reached, which is what lights a cycle's closing edge.
function walk(adjacency: Map<string, Flow[]>, far: Endpoint, start: string, depth: HopDepth, litEdges: Set<string>) {
  const reached = new Set([start])
  let frontier = [start]
  for (let hop = 0; frontier.length > 0 && (depth === 'all' || hop < depth); hop++) {
    const next: string[] = []
    for (const id of frontier) {
      for (const flow of adjacency.get(id) ?? []) {
        litEdges.add(flowId(flow))
        if (!reached.has(flow[far])) {
          reached.add(flow[far])
          // It stands for many Workloads: what one of them calls isn't
          // reached through another.
          if (flow[far] !== MASKED_NODE_ID) next.push(flow[far])
        }
      }
    }
    frontier = next
  }
  reached.delete(start)
  return reached
}

export function focusReach(edges: Flow[], workloadId: string, depth: FocusDepth): FocusReach {
  const litEdges = new Set<string>()
  const callers = walk(index(edges, 'target'), 'source', workloadId, depth.upstream, litEdges)
  const dependencies = walk(index(edges, 'source'), 'target', workloadId, depth.downstream, litEdges)
  return { nodes: new Set([workloadId, ...callers, ...dependencies]), edges: litEdges, callers, dependencies }
}
