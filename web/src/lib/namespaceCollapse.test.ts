import { describe, expect, it } from 'vitest'
import { flowId, type Flow, type Graph, type Workload } from './topology'
import { finishLayout, planLayout, workloadPorts } from './layout'
import {
  carryHiddenMembers,
  collapseGraph,
  collapsedNodeId,
  focusNamespace,
  isCollapsedNodeId,
  isFocusedNamespace,
  isMergedFlow,
  mergedFlowFor,
  renderedFlowId,
  renderedNodeId,
  retainHiddenPositions,
  seedCollapsedPositions,
  toggleCollapsed,
  type MergedFlow,
} from './namespaceCollapse'

function workload(id: string): Workload {
  const [namespace, name] = id.split('/')
  return { id, name, namespace, ownerKind: 'Deployment' }
}

function flow(source: string, target: string, rate: number, extra: Partial<Flow> = {}): Flow {
  return { source, target, rate, metric: 'bytes', protocol: 'TCP', port: '80', query: `q(${source},${target})`, ...extra }
}

const graph: Graph = {
  nodes: ['shop/cart', 'shop/checkout', 'shop/ads', 'web/frontend', 'db/postgres'].map(workload),
  edges: [
    flow('web/frontend', 'shop/cart', 100, { port: '8080' }),
    flow('web/frontend', 'shop/checkout', 50, { port: '9090' }),
    flow('web/frontend', 'shop/cart', 3, { metric: 'requests', protocol: 'HTTP', port: '8080' }),
    flow('shop/cart', 'shop/checkout', 999),
    flow('shop/checkout', 'db/postgres', 20, { port: '5432' }),
    flow('shop/ads', 'db/postgres', 5, { port: '5432' }),
  ],
}

function edgeBetween(edges: Flow[], source: string, target: string, metric = 'bytes'): Flow | undefined {
  return edges.find((e) => e.source === source && e.target === target && e.metric === metric)
}

describe('collapseGraph', () => {
  it('returns the graph unchanged when nothing is collapsed', () => {
    const view = collapseGraph(graph, new Set())
    expect(view.graph).toBe(graph)
    expect(view.collapsed.size).toBe(0)
  })

  it('replaces a collapsed namespace with one namespace node carrying its workload count', () => {
    const view = collapseGraph(graph, new Set(['shop']))
    const ids = view.graph.nodes.map((n) => n.id)
    expect(ids).toEqual([collapsedNodeId('shop'), 'web/frontend', 'db/postgres'])
    const node = view.graph.nodes[0]
    expect(node.namespace).toBe('shop')
    expect(node.name).toBe('shop')
    expect(node.ownerKind).not.toMatch(/service/i)
    expect(view.collapsed.get('shop')).toBe(3)
    expect(isCollapsedNodeId(node.id)).toBe(true)
    expect(isCollapsedNodeId('shop/cart')).toBe(false)
  })

  it('hides edges internal to a collapsed namespace', () => {
    const view = collapseGraph(graph, new Set(['shop']))
    const self = collapsedNodeId('shop')
    expect(view.graph.edges.some((e) => e.source === self && e.target === self)).toBe(false)
  })

  it('merges re-pointed edges per peer and metric, summing rates only within a metric', () => {
    const view = collapseGraph(graph, new Set(['shop']))
    const shop = collapsedNodeId('shop')
    const bytesIn = edgeBetween(view.graph.edges, 'web/frontend', shop, 'bytes')!
    const requestsIn = edgeBetween(view.graph.edges, 'web/frontend', shop, 'requests')!
    const out = edgeBetween(view.graph.edges, shop, 'db/postgres')!
    expect(bytesIn.rate).toBe(150)
    expect(requestsIn.rate).toBe(3)
    expect(out.rate).toBe(25)
    expect(view.graph.edges).toHaveLength(3)
    expect(isMergedFlow(bytesIn) && bytesIn.underlying.map((f) => f.rate)).toEqual([100, 50])
    expect(flowId(bytesIn)).not.toBe(flowId(requestsIn))
  })

  it('keeps protocol and port on a merged edge only when every underlying flow agrees', () => {
    const view = collapseGraph(graph, new Set(['shop']))
    const shop = collapsedNodeId('shop')
    const bytesIn = edgeBetween(view.graph.edges, 'web/frontend', shop)!
    const out = edgeBetween(view.graph.edges, shop, 'db/postgres')!
    expect(bytesIn.protocol).toBe('TCP')
    expect(bytesIn.port).toBeUndefined()
    expect(out.port).toBe('5432')
  })

  it('leaves edges between expanded workloads as they are', () => {
    const view = collapseGraph(graph, new Set(['db']))
    const kept = view.graph.edges.find((e) => e.source === 'web/frontend' && e.target === 'shop/cart' && e.metric === 'bytes')
    expect(kept).toBe(graph.edges[0])
    expect(isMergedFlow(kept!)).toBe(false)
  })

  it('merges edges between two collapsed namespaces into one per metric', () => {
    const view = collapseGraph(graph, new Set(['shop', 'db']))
    const merged = edgeBetween(view.graph.edges, collapsedNodeId('shop'), collapsedNodeId('db'))!
    expect(merged.rate).toBe(25)
  })

  it('ignores collapsed namespaces that are not in the graph, and single-namespace graphs', () => {
    expect(collapseGraph(graph, new Set(['gone'])).graph).toBe(graph)
    const single: Graph = { nodes: [workload('shop/cart'), workload('shop/ads')], edges: [flow('shop/ads', 'shop/cart', 1)] }
    expect(collapseGraph(single, new Set(['shop'])).graph).toBe(single)
  })

  it('maps hidden workloads and flows to what is drawn in their place', () => {
    const view = collapseGraph(graph, new Set(['shop']))
    const shop = collapsedNodeId('shop')
    expect(renderedNodeId(view, 'shop/cart')).toBe(shop)
    expect(renderedNodeId(view, 'web/frontend')).toBe('web/frontend')
    expect(renderedNodeId(view, null)).toBeNull()
    const merged = edgeBetween(view.graph.edges, 'web/frontend', shop)!
    expect(renderedFlowId(view, flowId(graph.edges[0]))).toBe(flowId(merged))
    expect(renderedFlowId(view, flowId(merged))).toBe(flowId(merged))
    expect(mergedFlowFor(view, flowId(graph.edges[1]))).toBe(merged)
    expect(mergedFlowFor(view, flowId(merged))).toBe(merged)
    expect(mergedFlowFor(view, flowId(graph.edges[3]))).toBeNull()
  })
})

describe('collapseGraph flow security', () => {
  function securityGraph(...flows: Flow[]): MergedFlow {
    const g: Graph = { nodes: ['a/x', 'a/y', 'b/z'].map(workload), edges: flows }
    const view = collapseGraph(g, new Set(['a']))
    return view.graph.edges[0] as MergedFlow
  }

  it('keeps a security value every underlying flow shares', () => {
    const merged = securityGraph(flow('a/x', 'b/z', 1, { security: 'mutual_tls' }), flow('a/y', 'b/z', 1, { security: 'mutual_tls' }))
    expect(merged.security).toBe('mutual_tls')
    expect(merged.mtlsRatio).toBeUndefined()
  })

  it('reports mTLS and plaintext together as mixed, weighted by rate', () => {
    const merged = securityGraph(
      flow('a/x', 'b/z', 30, { security: 'mutual_tls' }),
      flow('a/y', 'b/z', 10, { security: 'none' }),
    )
    expect(merged.security).toBe('mixed')
    expect(merged.mtlsRatio).toBeCloseTo(0.75)
  })

  it('folds mixed flows into the weighted ratio', () => {
    const merged = securityGraph(
      flow('a/x', 'b/z', 10, { security: 'mixed', mtlsRatio: 0.5 }),
      flow('a/y', 'b/z', 10, { security: 'mutual_tls' }),
    )
    expect(merged.security).toBe('mixed')
    expect(merged.mtlsRatio).toBeCloseTo(0.75)
  })

  it('is unknown when any underlying flow is unknown and they disagree', () => {
    const merged = securityGraph(flow('a/x', 'b/z', 1, { security: 'unknown' }), flow('a/y', 'b/z', 1, { security: 'none' }))
    expect(merged.security).toBe('unknown')
  })

  it('has no security value for Beyla flows', () => {
    const merged = securityGraph(flow('a/x', 'b/z', 1), flow('a/y', 'b/z', 1))
    expect('security' in merged).toBe(false)
  })
})

describe('collapseGraph flow errors', () => {
  function merge(...flows: Flow[]): MergedFlow[] {
    const g: Graph = { nodes: ['a/x', 'a/y', 'b/z'].map(workload), edges: flows }
    return collapseGraph(g, new Set(['a'])).graph.edges as MergedFlow[]
  }
  const http = (source: string, rate: number, errorRate: number, outcomes: Record<string, number>) =>
    flow(source, 'b/z', rate, { metric: 'requests', protocol: 'HTTP', errorRate, outcomes })

  it('sums error rates and outcomes of the merged request flows', () => {
    const [merged] = merge(http('a/x', 10, 1, { '2xx': 9, '5xx': 1 }), http('a/y', 20, 2, { '2xx': 17, '4xx': 1, no_response: 2 }))
    expect(merged.rate).toBe(30)
    expect(merged.errorRate).toBe(3)
    expect(merged.outcomes).toEqual({ '2xx': 26, '4xx': 1, '5xx': 1, no_response: 2 })
  })

  it('never mixes errors across metrics', () => {
    const edges = merge(http('a/x', 10, 1, { '2xx': 9, '5xx': 1 }), flow('a/y', 'b/z', 500))
    const requests = edges.find((e) => e.metric === 'requests')!
    const bytes = edges.find((e) => e.metric === 'bytes')!
    expect(requests.errorRate).toBe(1)
    expect('outcomes' in bytes).toBe(false)
    expect('errorRate' in bytes).toBe(false)
  })

  it('omits errors when an underlying flow has no outcomes, rather than understating them', () => {
    const [merged] = merge(
      http('a/x', 10, 1, { '2xx': 9, '5xx': 1 }),
      flow('a/y', 'b/z', 20, { metric: 'requests', protocol: 'HTTP' }),
    )
    expect('outcomes' in merged).toBe(false)
    expect('errorRate' in merged).toBe(false)
  })
})

describe('collapse toggles', () => {
  it('toggles one namespace without touching the others', () => {
    expect([...toggleCollapsed(new Set(['a']), 'b')].sort()).toEqual(['a', 'b'])
    expect([...toggleCollapsed(new Set(['a', 'b']), 'a')]).toEqual(['b'])
  })

  it('focus collapses every other namespace, and again shows them all', () => {
    const namespaces = ['a', 'b', 'c']
    const focused = focusNamespace(namespaces, new Set(['a']), 'a')
    expect([...focused].sort()).toEqual(['b', 'c'])
    expect(isFocusedNamespace(namespaces, focused, 'a')).toBe(true)
    expect(isFocusedNamespace(namespaces, focused, 'b')).toBe(false)
    expect(focusNamespace(namespaces, focused, 'a').size).toBe(0)
  })
})

describe('positions across collapse and expand', () => {
  const shop = collapsedNodeId('shop')
  const known = {
    'shop/cart': { x: 300, y: 120 },
    'shop/checkout': { x: 260, y: 200 },
    'web/frontend': { x: 0, y: 0 },
  }

  it('seeds a newly collapsed node at the top-left of its members', () => {
    const view = collapseGraph(graph, new Set(['shop']))
    expect(seedCollapsedPositions(known, graph, view)[shop]).toEqual({ x: 260, y: 120 })
  })

  it('keeps a collapsed node where it already is', () => {
    const view = collapseGraph(graph, new Set(['shop']))
    const seeded = seedCollapsedPositions({ ...known, [shop]: { x: 1, y: 2 } }, graph, view)
    expect(seeded[shop]).toEqual({ x: 1, y: 2 })
  })

  it('retains hidden members so expanding restores them, and drops stale collapsed nodes', () => {
    const view = collapseGraph(graph, new Set(['shop']))
    const laidOut = { [shop]: { x: 260, y: 120 }, 'web/frontend': { x: 0, y: 0 }, 'db/postgres': { x: 600, y: 0 } }
    const kept = retainHiddenPositions(known, laidOut, graph, view)
    expect(kept['shop/cart']).toEqual({ x: 300, y: 120 })
    expect(kept['shop/checkout']).toEqual({ x: 260, y: 200 })
    expect(kept[shop]).toEqual({ x: 260, y: 120 })

    const expanded = collapseGraph(graph, new Set())
    const afterExpand = retainHiddenPositions(kept, { 'shop/cart': { x: 300, y: 120 } }, graph, expanded)
    expect(afterExpand[shop]).toBeUndefined()
  })

  it('carries hidden members along when a collapsed node is dragged', () => {
    const view = collapseGraph(graph, new Set(['shop']))
    const memory = { ...known, [shop]: { x: 260, y: 120 } }
    const updates = carryHiddenMembers(memory, { [shop]: { x: 300, y: 100 } }, graph, view)
    expect(updates[shop]).toEqual({ x: 300, y: 100 })
    expect(updates['shop/cart']).toEqual({ x: 340, y: 100 })
    expect(updates['shop/checkout']).toEqual({ x: 300, y: 180 })
    expect(updates['web/frontend']).toBeUndefined()
  })
})

describe('laying out a collapsed view', () => {
  it('nudges a new collapsed node clear of existing nodes using its own size (#73)', async () => {
    const g: Graph = { ...graph, nodes: [...graph.nodes, workload('misc/stray')] }
    const view = collapseGraph(g, new Set(['shop']))
    const plan = await planLayout(view.graph, 'vertical', { width: 1200, height: 800 }, null, workloadPorts(g))
    const shop = collapsedNodeId('shop')
    expect(plan.sizes.get(shop)).toBeDefined()

    const auto = finishLayout(plan).positions
    const known = {
      'web/frontend': auto.get('web/frontend')!,
      'db/postgres': auto.get('db/postgres')!,
      'misc/stray': auto.get(shop)!,
    }
    const { positions } = finishLayout(plan, known)

    const rect = (id: string) => ({ ...positions.get(id)!, ...plan.sizes.get(id)! })
    const [a, b] = [rect(shop), rect('misc/stray')]
    const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
    expect(overlap).toBe(false)
  })
})
