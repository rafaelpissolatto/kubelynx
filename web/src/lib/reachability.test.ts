import { describe, expect, it } from 'vitest'
import { flowId, MASKED_NODE_ID, type Flow } from './topology'
import { focusReach, type FocusDepth } from './reachability'
import { touchesWorkload, workloadNeighborhood } from './workloadSelection'

const flow = (source: string, target: string, port = '80'): Flow => ({
  source,
  target,
  protocol: 'http',
  port,
  rate: 1,
  metric: 'requests',
  query: '',
})

// y → x → a → b → c → d → b (b, c, d form a cycle), c → e.
const edges: Flow[] = [
  flow('y', 'x'),
  flow('x', 'a'),
  flow('a', 'b'),
  flow('b', 'c'),
  flow('c', 'd'),
  flow('d', 'b'),
  flow('c', 'e'),
]

const sorted = (ids: Iterable<string>) => [...ids].sort()
const id = (source: string, target: string) => flowId(flow(source, target))
const depth = (upstream: FocusDepth['upstream'], downstream: FocusDepth['downstream']): FocusDepth => ({
  upstream,
  downstream,
})

describe('focusReach', () => {
  it('lights the one-hop neighborhood at depth 1/1, exactly like the original focus mode', () => {
    for (const workload of ['y', 'a', 'b', 'c', 'e']) {
      const reach = focusReach(edges, workload, depth(1, 1))
      expect(sorted(reach.nodes)).toEqual(sorted(workloadNeighborhood(edges, workload)))
      expect(sorted(reach.edges)).toEqual(sorted(edges.filter((f) => touchesWorkload(f, workload)).map(flowId)))
    }
  })

  it('follows edge direction downstream, two hops and all of them, through the cycle', () => {
    expect(sorted(focusReach(edges, 'b', depth(1, 1)).dependencies)).toEqual(['c'])

    const two = focusReach(edges, 'b', depth(1, 2))
    expect(sorted(two.dependencies)).toEqual(['c', 'd', 'e'])
    expect(two.edges).toContain(id('c', 'd'))
    expect(two.edges).toContain(id('c', 'e'))
    expect(two.edges).not.toContain(id('x', 'a'))

    const all = focusReach(edges, 'b', depth(1, 'all'))
    expect(sorted(all.dependencies)).toEqual(['c', 'd', 'e'])
    // The cycle's closing edge is lit; the workload never counts as its own dependency.
    expect(all.edges).toContain(id('d', 'b'))
  })

  it('follows edge direction upstream, two hops and all of them, through the cycle', () => {
    expect(sorted(focusReach(edges, 'b', depth(1, 1)).callers)).toEqual(['a', 'd'])

    const two = focusReach(edges, 'b', depth(2, 1))
    expect(sorted(two.callers)).toEqual(['a', 'c', 'd', 'x'])
    expect(two.edges).toContain(id('x', 'a'))
    expect(two.edges).toContain(id('c', 'd'))
    expect(two.edges).not.toContain(id('y', 'x'))

    const all = focusReach(edges, 'b', depth('all', 1))
    expect(sorted(all.callers)).toEqual(['a', 'c', 'd', 'x', 'y'])
    expect(all.edges).toContain(id('y', 'x'))
    expect(all.callers).not.toContain('b')
  })

  it('treats the two directions independently', () => {
    const reach = focusReach(edges, 'a', depth('all', 1))
    expect(sorted(reach.callers)).toEqual(['x', 'y'])
    expect(sorted(reach.dependencies)).toEqual(['b'])
    expect(sorted(reach.nodes)).toEqual(['a', 'b', 'x', 'y'])
    expect(reach.edges).not.toContain(id('b', 'c'))
  })

  it('lights every workload and flow of a strongly connected graph at All/All', () => {
    const ring = [flow('p', 'q'), flow('q', 'r'), flow('r', 'p')]
    const reach = focusReach(ring, 'p', depth('all', 'all'))
    expect(sorted(reach.nodes)).toEqual(['p', 'q', 'r'])
    expect(sorted(reach.edges)).toEqual(sorted(ring.map(flowId)))
    expect(sorted(reach.callers)).toEqual(['q', 'r'])
    expect(sorted(reach.dependencies)).toEqual(['q', 'r'])
  })

  it('lights every parallel flow between two lit workloads', () => {
    const parallel = [flow('a', 'b', '80'), flow('a', 'b', '9090')]
    expect(focusReach(parallel, 'a', depth(1, 1)).edges.size).toBe(2)
  })

  it('returns only the workload itself when it has no flows', () => {
    const reach = focusReach(edges, 'gone', depth('all', 'all'))
    expect(sorted(reach.nodes)).toEqual(['gone'])
    expect(reach.edges.size).toBe(0)
    expect(reach.callers.size).toBe(0)
    expect(reach.dependencies.size).toBe(0)
  })

  it('is deterministic: the same graph gives the same sets in the same order', () => {
    const first = focusReach(edges, 'b', depth('all', 'all'))
    const second = focusReach(edges, 'b', depth('all', 'all'))
    expect([...first.nodes]).toEqual([...second.nodes])
    expect([...first.edges]).toEqual([...second.edges])
  })

  it("doesn't walk through the \"Other namespaces\" node: it stands for many workloads", () => {
    const masked = [flow('a', MASKED_NODE_ID), flow(MASKED_NODE_ID, 'b')]
    const reach = focusReach(masked, 'a', depth('all', 'all'))
    expect(sorted(reach.nodes)).toEqual(['a', MASKED_NODE_ID])
  })
})
