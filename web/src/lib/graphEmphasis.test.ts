import { describe, expect, it } from 'vitest'
import { graphEmphasis } from './graphEmphasis'
import { collapseGraph, collapsedNodeId } from './namespaceCollapse'
import { flowId, type Flow, type Graph } from './topology'

const flow = (source: string, target: string): Flow => ({
  source,
  target,
  protocol: 'http',
  port: '80',
  rate: 1,
  metric: 'requests',
  query: 'q',
})

// a → b → c → d, plus e → a. The problem flow is c → d.
const edges = [flow('ns/a', 'ns/b'), flow('ns/b', 'ns/c'), flow('ns/c', 'ns/d'), flow('ns/e', 'ns/a')]
const graph: Graph = {
  nodes: ['a', 'b', 'c', 'd', 'e'].map((n) => ({ id: `ns/${n}`, name: n, namespace: 'ns' })),
  edges,
}
const problem = new Set([flowId(edges[2])])
const ids = (set: Set<string> | null) => (set ? [...set].sort() : null)

describe('graphEmphasis: show only problems', () => {
  it('lights problem flows and their two endpoints, nothing else', () => {
    const e = graphEmphasis(graph, '', null, null, true, problem)
    expect(ids(e.litNodes)).toEqual(['ns/c', 'ns/d'])
    expect(ids(e.litEdges)).toEqual([flowId(edges[2])])
  })

  it('dims nothing when there are no problem flows', () => {
    const e = graphEmphasis(graph, '', null, null, true, new Set())
    expect(e.litNodes).toBeNull()
    expect(e.litEdges).toBeNull()
  })

  it('dims nothing when the view is off', () => {
    const e = graphEmphasis(graph, '', null, null, true, null)
    expect(e.litNodes).toBeNull()
    expect(e.litEdges).toBeNull()
  })

  it('yields to an active search', () => {
    const e = graphEmphasis(graph, 'ns/a', null, null, true, problem)
    expect(ids(e.litNodes)).toEqual(['ns/a'])
    expect(ids(e.litEdges)).toEqual([])
  })

  it('yields to focus mode around a selected workload', () => {
    const e = graphEmphasis(graph, '', 'ns/a', null, true, problem)
    expect(ids(e.litNodes)).toEqual(['ns/a', 'ns/b', 'ns/e'])
    expect(ids(e.litEdges)).toEqual([flowId(edges[0]), flowId(edges[3])].sort())
  })

  it('keeps a selected workload lit when focus mode is off', () => {
    const e = graphEmphasis(graph, '', 'ns/a', null, false, problem)
    expect(ids(e.litNodes)).toEqual(['ns/a', 'ns/c', 'ns/d'])
    expect(ids(e.litEdges)).toEqual([flowId(edges[2])])
  })

  it('yields edges to a selected flow, lighting its endpoints beside the problem ones', () => {
    const e = graphEmphasis(graph, '', null, flowId(edges[0]), true, problem)
    expect(ids(e.litEdges)).toEqual([flowId(edges[0])])
    expect(ids(e.litNodes)).toEqual(['ns/a', 'ns/b', 'ns/c', 'ns/d'])
  })
})

describe('graphEmphasis: existing precedence is unchanged', () => {
  it('dims nothing with no search, selection or problems view', () => {
    const e = graphEmphasis(graph, '', null, null, true)
    expect(e.litNodes).toBeNull()
    expect(e.litEdges).toBeNull()
  })

  it('search wins over focus mode', () => {
    const e = graphEmphasis(graph, 'ns/d', 'ns/a', null, true)
    expect(ids(e.litNodes)).toEqual(['ns/a', 'ns/d'])
    expect(e.matches).toEqual(['ns/d'])
  })
})

// edge/gw → shop/web → shop/api → data/db → shop/api (a cycle), shop/api → data/cache.
const depthEdges = [
  flow('edge/gw', 'shop/web'),
  flow('shop/web', 'shop/api'),
  flow('shop/api', 'data/db'),
  flow('data/db', 'shop/api'),
  flow('shop/api', 'data/cache'),
]
const depthGraph: Graph = {
  nodes: ['edge/gw', 'shop/web', 'shop/api', 'data/db', 'data/cache'].map((id) => {
    const [namespace, name] = id.split('/')
    return { id, name, namespace }
  }),
  edges: depthEdges,
}

describe('graphEmphasis: focus depth', () => {
  it('defaults to the one-hop neighborhood and the flows touching the workload', () => {
    const e = graphEmphasis(depthGraph, '', 'shop/web', null, true)
    expect(ids(e.litNodes)).toEqual(['edge/gw', 'shop/api', 'shop/web'])
    expect(ids(e.litEdges)).toEqual([flowId(depthEdges[0]), flowId(depthEdges[1])].sort())
    expect(e.focus?.callers.size).toBe(1)
    expect(e.focus?.dependencies.size).toBe(1)
  })

  it('widens the focus set to the chosen depth in each direction', () => {
    const e = graphEmphasis(depthGraph, '', 'shop/web', null, true, null, { upstream: 1, downstream: 'all' })
    expect(ids(e.litNodes)).toEqual(['data/cache', 'data/db', 'edge/gw', 'shop/api', 'shop/web'])
    expect(ids(e.litEdges)).toEqual(depthEdges.map(flowId).sort())
    expect(e.focus?.dependencies.size).toBe(3)
  })

  it('keeps search ahead of focus, while still reporting the focus counts', () => {
    const e = graphEmphasis(depthGraph, 'cache', 'shop/web', null, true, null, { upstream: 'all', downstream: 'all' })
    expect(ids(e.litNodes)).toEqual(['data/cache', 'shop/web'])
    expect(e.litEdges?.size).toBe(0)
    expect(e.focus?.dependencies.size).toBe(3)
  })

  it('keeps a selected flow as the only lit edge over the wider focus set', () => {
    const selected = flowId(depthEdges[3])
    const e = graphEmphasis(depthGraph, '', 'shop/web', selected, true, null, { upstream: 2, downstream: 2 })
    expect(ids(e.litNodes)).toEqual(['data/cache', 'data/db', 'edge/gw', 'shop/api', 'shop/web'])
    expect(ids(e.litEdges)).toEqual([selected])
  })

  it('dims nothing and reports no focus with focus mode off', () => {
    const e = graphEmphasis(depthGraph, '', 'shop/web', null, false, null, { upstream: 'all', downstream: 'all' })
    expect(e.litNodes).toBeNull()
    expect(e.litEdges).toBeNull()
    expect(e.focus).toBeNull()
  })

  it('walks a collapsed namespace as one node', () => {
    const view = collapseGraph(depthGraph, new Set(['shop']))
    const e = graphEmphasis(view.graph, '', 'edge/gw', null, true, null, { upstream: 1, downstream: 'all' })
    expect(ids(e.litNodes)).toEqual(['data/cache', 'data/db', 'edge/gw', collapsedNodeId('shop')])
    expect(e.focus?.dependencies.size).toBe(3)
    expect(e.litEdges?.size).toBe(view.graph.edges.length)
  })

  it('takes precedence over the problems view at depth above one', () => {
    // The problem flow c → d sits two hops downstream of a.
    const e = graphEmphasis(graph, '', 'ns/a', null, true, problem, { upstream: 1, downstream: 2 })
    expect(ids(e.litNodes)).toEqual(['ns/a', 'ns/b', 'ns/c', 'ns/e'])
    expect(ids(e.litEdges)).toEqual([flowId(edges[0]), flowId(edges[1]), flowId(edges[3])].sort())
  })
})
