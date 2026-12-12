import { describe, expect, it } from 'vitest'
import { graphEmphasis } from './graphEmphasis'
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
