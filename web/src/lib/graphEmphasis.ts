import { flowId, type Graph } from './topology'
import { DEFAULT_FOCUS_DEPTH, focusReach, type FocusDepth, type FocusReach } from './reachability'

// Which nodes and edges stay at full strength (issue #77). The single source
// of dimming for the graph: search, focus mode (#77), a selected flow (#75)
// and Display ▾ → Show only problems all feed in here, and App turns the
// answer into one CSS class (.is-dimmed, opacity only) — never a relayout,
// never a position or route write, so nothing here can disturb
// lib/nodePositions.ts or lib/edgeRoute.ts.
//
// A null set means "nothing of that kind is dimmed".
export interface GraphEmphasis {
  litNodes: Set<string> | null
  litEdges: Set<string> | null
  // Workload IDs matching the search query, in graph order; empty when the
  // query is empty or nothing matches.
  matches: string[]
  // The focus walk around the selected workload whenever focus mode is on,
  // even while search outranks it, so the panel's counts stay put.
  focus: FocusReach | null
}

// Case-insensitive substring match on the workload ID, which is
// "namespace/name" (internal/topology) — so "shop/" finds a namespace and
// "/cart" a name.
export function searchMatches(graph: Graph, query: string): string[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  return graph.nodes.filter((workload) => !workload.masked && workload.id.toLowerCase().includes(needle)).map((w) => w.id)
}

// Precedence, highest first:
//  - nodes: an active search (its matches, plus the selected workload so its
//    ring is never greyed out), else focus mode around the selected workload
//    (its callers and dependencies to the chosen depth), else the problems
//    view (the endpoints of problem flows, plus the selected workload and the
//    selected flow's endpoints), else nothing dimmed.
//  - edges: a selected flow (only it), else an active search (edges between
//    two lit workloads), else focus mode (edges on the walked paths), else the
//    problems view (the problem flows), else nothing dimmed.
// Search wins over focus so Enter can step through matches — selecting each
// one — without the neighborhood swallowing the other matches; clearing the
// search (Escape) then reveals the focus view of whatever was landed on.
// The problems view is a standing mode rather than a deliberate step, so
// everything narrower overrides it while active and it returns once they
// clear. problemFlowIds is null while the view is off; an empty set (no
// problems right now) dims nothing rather than the whole graph.
export function graphEmphasis(
  graph: Graph,
  query: string,
  selectedWorkloadId: string | null,
  selectedFlowId: string | null,
  focusMode: boolean,
  problemFlowIds: ReadonlySet<string> | null = null,
  focusDepth: FocusDepth = DEFAULT_FOCUS_DEPTH,
): GraphEmphasis {
  const matches = searchMatches(graph, query)
  const searching = query.trim() !== ''
  const showingProblems = problemFlowIds !== null && problemFlowIds.size > 0
  const focus = focusMode && selectedWorkloadId ? focusReach(graph.edges, selectedWorkloadId, focusDepth) : null

  let litNodes: Set<string> | null = null
  if (searching) {
    litNodes = new Set(matches)
    if (selectedWorkloadId) litNodes.add(selectedWorkloadId)
  } else if (focus) {
    litNodes = focus.nodes
  } else if (showingProblems) {
    litNodes = new Set()
    for (const flow of graph.edges) {
      const id = flowId(flow)
      if (problemFlowIds.has(id) || id === selectedFlowId) {
        litNodes.add(flow.source)
        litNodes.add(flow.target)
      }
    }
    if (selectedWorkloadId) litNodes.add(selectedWorkloadId)
  }

  let litEdges: Set<string> | null = null
  if (selectedFlowId) {
    litEdges = new Set([selectedFlowId])
  } else if (searching && litNodes) {
    const lit = litNodes
    litEdges = new Set(
      graph.edges.filter((flow) => lit.has(flow.source) && lit.has(flow.target)).map(flowId),
    )
  } else if (focus) {
    litEdges = focus.edges
  } else if (showingProblems) {
    litEdges = new Set(problemFlowIds)
  }

  return { litNodes, litEdges, matches, focus }
}

const FOCUS_MODE_STORAGE_KEY = 'kubelynx.focusMode'

// Defaults on: selecting a workload isolates its neighborhood unless the
// user has turned that off. Storage failures fall back to the default, as
// in lib/theme.ts.
export function loadFocusMode(): boolean {
  try {
    return localStorage.getItem(FOCUS_MODE_STORAGE_KEY) !== 'off'
  } catch {
    return true
  }
}

export function saveFocusMode(on: boolean): void {
  try {
    localStorage.setItem(FOCUS_MODE_STORAGE_KEY, on ? 'on' : 'off')
  } catch {
    // Persistence is a nice-to-have.
  }
}
