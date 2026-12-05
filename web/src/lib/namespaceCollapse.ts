import { flowId, type Flow, type FlowSecurity, type Graph, type Workload } from './topology'
import type { NodePositionMap } from './nodePositions'

// Can't clash with a workload ID: Kubernetes names never contain "*".
export function collapsedNodeId(namespace: string): string {
  return `${namespace}/*`
}

export function isCollapsedNodeId(id: string): boolean {
  return id.endsWith('/*')
}

// Gives the box a kind-badge row in layout; WorkloadNode draws the count there.
export const COLLAPSED_NODE_KIND = 'Namespace'

export interface MergedFlow extends Flow {
  underlying: Flow[]
}

export function isMergedFlow(flow: Flow): flow is MergedFlow {
  return 'underlying' in flow
}

export interface CollapsedView {
  graph: Graph
  collapsed: Map<string, number>
  nodeAlias: Map<string, string>
  flowAlias: Map<string, string>
  merged: Map<string, MergedFlow>
}

function unchanged(graph: Graph): CollapsedView {
  return { graph, collapsed: new Map(), nodeAlias: new Map(), flowAlias: new Map(), merged: new Map() }
}

// A single-namespace view has no band to expand a collapsed node from.
export function collapseGraph(graph: Graph, collapsedNamespaces: ReadonlySet<string>): CollapsedView {
  if (new Set(graph.nodes.map((n) => n.namespace)).size < 2) return unchanged(graph)
  const collapsed = new Map<string, number>()
  for (const node of graph.nodes) {
    if (collapsedNamespaces.has(node.namespace)) collapsed.set(node.namespace, (collapsed.get(node.namespace) ?? 0) + 1)
  }
  if (collapsed.size === 0) return unchanged(graph)

  const nodeAlias = new Map<string, string>()
  const nodes: Workload[] = []
  for (const node of graph.nodes) {
    if (!collapsed.has(node.namespace)) {
      nodes.push(node)
      continue
    }
    const id = collapsedNodeId(node.namespace)
    nodeAlias.set(node.id, id)
    if (!nodes.some((n) => n.id === id)) {
      nodes.push({ id, name: node.namespace, namespace: node.namespace, ownerKind: COLLAPSED_NODE_KIND })
    }
  }

  // Groups take their first flow's slot so ELK's input order stays stable.
  const slots: (Flow | Flow[])[] = []
  const groups = new Map<string, Flow[]>()
  for (const flow of graph.edges) {
    const source = nodeAlias.get(flow.source) ?? flow.source
    const target = nodeAlias.get(flow.target) ?? flow.target
    if (source === flow.source && target === flow.target) {
      slots.push(flow)
      continue
    }
    if (source === target) continue
    const key = `${source}->${target}|${flow.metric}`
    const group = groups.get(key)
    if (group) {
      group.push(flow)
    } else {
      const fresh = [flow]
      groups.set(key, fresh)
      slots.push(fresh)
    }
  }

  const flowAlias = new Map<string, string>()
  const merged = new Map<string, MergedFlow>()
  const edges = slots.map((slot) => {
    if (!Array.isArray(slot)) return slot
    const edge = mergeFlows(slot, nodeAlias)
    const id = flowId(edge)
    merged.set(id, edge)
    for (const flow of slot) flowAlias.set(flowId(flow), id)
    return edge
  })

  return { graph: { nodes, edges }, collapsed, nodeAlias, flowAlias, merged }
}

function single<T>(values: (T | undefined)[]): T | undefined {
  const first = values[0]
  return values.every((v) => v === first) ? first : undefined
}

function mergeFlows(flows: Flow[], nodeAlias: Map<string, string>): MergedFlow {
  const [first] = flows
  const merged: MergedFlow = {
    source: nodeAlias.get(first.source) ?? first.source,
    target: nodeAlias.get(first.target) ?? first.target,
    rate: flows.reduce((sum, f) => sum + f.rate, 0),
    metric: first.metric,
    query: '',
    underlying: flows,
  }
  const protocol = single(flows.map((f) => f.protocol))
  const port = single(flows.map((f) => f.port))
  if (protocol !== undefined) merged.protocol = protocol
  if (port !== undefined) merged.port = port
  Object.assign(merged, mergeSecurity(flows), mergeErrors(flows))
  return merged
}

// A partial sum would understate the merged error rate, so it's all or none.
function mergeErrors(flows: Flow[]): Pick<Flow, 'errorRate' | 'outcomes'> {
  if (!flows.every((f) => f.outcomes)) return {}
  const outcomes: Record<string, number> = {}
  for (const f of flows) {
    for (const [outcome, rate] of Object.entries(f.outcomes!)) outcomes[outcome] = (outcomes[outcome] ?? 0) + rate
  }
  return { errorRate: flows.reduce((sum, f) => sum + (f.errorRate ?? 0), 0), outcomes }
}

const MTLS_SHARE: Partial<Record<FlowSecurity, number>> = { mutual_tls: 1, none: 0 }

// mTLS and plaintext together are `mixed`, weighted by rate; any `unknown`
// in a disagreeing set makes the merge unknown.
function mergeSecurity(flows: Flow[]): Pick<Flow, 'security' | 'mtlsRatio'> {
  if (flows.every((f) => f.security === undefined)) return {}
  const shared = single(flows.map((f) => f.security))
  if (shared && shared !== 'mixed') return { security: shared }
  if (flows.some((f) => f.security === undefined || f.security === 'unknown')) return { security: 'unknown' }
  const total = flows.reduce((sum, f) => sum + f.rate, 0)
  const mtls = flows.reduce((sum, f) => sum + f.rate * (MTLS_SHARE[f.security!] ?? f.mtlsRatio ?? NaN), 0)
  return total > 0 && Number.isFinite(mtls) ? { security: 'mixed', mtlsRatio: mtls / total } : { security: 'mixed' }
}

export function renderedNodeId(view: CollapsedView, id: string | null): string | null {
  return id === null ? null : (view.nodeAlias.get(id) ?? id)
}

export function renderedFlowId(view: CollapsedView, id: string | null): string | null {
  return id === null ? null : (view.flowAlias.get(id) ?? id)
}

// Also matches an underlying flow, so the panel keeps listing its siblings.
export function mergedFlowFor(view: CollapsedView, id: string | null): MergedFlow | null {
  const rendered = renderedFlowId(view, id)
  return (rendered && view.merged.get(rendered)) || null
}

export function toggleCollapsed(collapsed: ReadonlySet<string>, namespace: string): Set<string> {
  const next = new Set(collapsed)
  if (!next.delete(namespace)) next.add(namespace)
  return next
}

export function isFocusedNamespace(namespaces: string[], collapsed: ReadonlySet<string>, namespace: string): boolean {
  return (
    namespaces.length > 1 &&
    !collapsed.has(namespace) &&
    namespaces.every((ns) => ns === namespace || collapsed.has(ns))
  )
}

export function focusNamespace(namespaces: string[], collapsed: ReadonlySet<string>, namespace: string): Set<string> {
  if (isFocusedNamespace(namespaces, collapsed, namespace)) return new Set()
  return new Set(namespaces.filter((ns) => ns !== namespace))
}

function hiddenMembers(graph: Graph, view: CollapsedView, namespace?: string): Workload[] {
  return graph.nodes.filter((n) => view.collapsed.has(n.namespace) && (namespace === undefined || n.namespace === namespace))
}

// Otherwise reconciliation would anchor the new node somewhere unrelated.
export function seedCollapsedPositions(known: NodePositionMap, graph: Graph, view: CollapsedView): NodePositionMap {
  let seeded = known
  for (const namespace of view.collapsed.keys()) {
    const id = collapsedNodeId(namespace)
    if (known[id]) continue
    const members = hiddenMembers(graph, view, namespace).flatMap((n) => (known[n.id] ? [known[n.id]] : []))
    if (members.length === 0) continue
    seeded = { ...seeded, [id]: { x: Math.min(...members.map((p) => p.x)), y: Math.min(...members.map((p) => p.y)) } }
  }
  return seeded
}

// Layout only returns drawn nodes; keeping these lets expand restore them.
export function retainHiddenPositions(
  known: NodePositionMap,
  laidOut: NodePositionMap,
  graph: Graph,
  view: CollapsedView,
): NodePositionMap {
  const kept: NodePositionMap = {}
  for (const member of hiddenMembers(graph, view)) {
    if (known[member.id]) kept[member.id] = known[member.id]
  }
  return { ...kept, ...laidOut }
}

export function carryHiddenMembers(
  memory: NodePositionMap,
  updates: NodePositionMap,
  graph: Graph,
  view: CollapsedView,
): NodePositionMap {
  const carried = { ...updates }
  for (const namespace of view.collapsed.keys()) {
    const id = collapsedNodeId(namespace)
    const from = memory[id]
    const to = updates[id]
    if (!from || !to) continue
    for (const member of hiddenMembers(graph, view, namespace)) {
      const pos = memory[member.id]
      if (pos) carried[member.id] = { x: pos.x + to.x - from.x, y: pos.y + to.y - from.y }
    }
  }
  return carried
}
