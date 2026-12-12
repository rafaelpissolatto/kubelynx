import { describe, expect, it } from 'vitest'
import { DEFAULT_ERROR_THRESHOLDS } from './flowErrors'
import { collapseGraph } from './namespaceCollapse'
import { flowId, type Flow, type Graph } from './topology'
import {
  isErroringFlow,
  isPlaintextFlow,
  issuesSummary,
  isProblemsViewKey,
  matchesProblemFilter,
  problemFlowIds,
} from './flowProblems'

const T = DEFAULT_ERROR_THRESHOLDS

const flow = (source: string, target: string, extra: Partial<Flow> = {}): Flow => ({
  source,
  target,
  protocol: 'http',
  port: '8080',
  rate: 100,
  metric: 'requests',
  query: 'q',
  ...extra,
})

const healthy = (s: string, t: string) =>
  flow(s, t, { security: 'mutual_tls', errorRate: 0, outcomes: { '2xx': 100 } })
const warning = (s: string, t: string) =>
  flow(s, t, { security: 'mutual_tls', errorRate: 2, outcomes: { '2xx': 98, '5xx': 2 } })
const critical = (s: string, t: string) =>
  flow(s, t, { security: 'mutual_tls', errorRate: 10, outcomes: { '2xx': 90, no_response: 10 } })
const plaintext = (s: string, t: string) => flow(s, t, { security: 'none', errorRate: 0, outcomes: { '2xx': 100 } })
const mixed = (s: string, t: string) => flow(s, t, { security: 'mixed', mtlsRatio: 0.5 })
const beyla = (s: string, t: string) => flow(s, t, { protocol: 'tcp', metric: 'bytes' })

describe('isErroringFlow', () => {
  it('is true at warning and critical severity only', () => {
    expect(isErroringFlow(warning('a/x', 'a/y'), T)).toBe(true)
    expect(isErroringFlow(critical('a/x', 'a/y'), T)).toBe(true)
    expect(isErroringFlow(healthy('a/x', 'a/y'), T)).toBe(false)
  })

  it('is false for flows without outcomes (TCP, Beyla)', () => {
    expect(isErroringFlow(beyla('a/x', 'a/y'), T)).toBe(false)
  })

  it('follows the configured thresholds', () => {
    expect(isErroringFlow(warning('a/x', 'a/y'), { warnPercent: 5, criticalPercent: 10 })).toBe(false)
  })
})

describe('isPlaintextFlow', () => {
  it('is true for plaintext and mixed flows while the highlight is on', () => {
    expect(isPlaintextFlow(plaintext('a/x', 'a/y'), true)).toBe(true)
    expect(isPlaintextFlow(mixed('a/x', 'a/y'), true)).toBe(true)
  })

  it('is false for mTLS, unknown and Beyla flows', () => {
    expect(isPlaintextFlow(healthy('a/x', 'a/y'), true)).toBe(false)
    expect(isPlaintextFlow(flow('a/x', 'a/y', { security: 'unknown' }), true)).toBe(false)
    expect(isPlaintextFlow(beyla('a/x', 'a/y'), true)).toBe(false)
  })

  it('is false while Display → Highlight plaintext edges is off, matching the canvas', () => {
    expect(isPlaintextFlow(plaintext('a/x', 'a/y'), false)).toBe(false)
    expect(isPlaintextFlow(mixed('a/x', 'a/y'), false)).toBe(false)
  })
})

describe('issuesSummary', () => {
  const istio = [
    healthy('a/x', 'a/y'),
    warning('a/x', 'a/z'),
    critical('a/y', 'a/z'),
    plaintext('a/z', 'a/w'),
    mixed('a/w', 'a/x'),
  ]

  it('counts erroring and plaintext flows for Istio', () => {
    expect(issuesSummary(istio, 'istio', T, true)).toEqual({ erroring: 2, plaintext: 2, worstSeverity: 'critical' })
  })

  it('counts a flow that is both erroring and plaintext in each count', () => {
    const both = flow('a/x', 'a/y', { security: 'none', errorRate: 10, outcomes: { '5xx': 10, '2xx': 90 } })
    expect(issuesSummary([both], 'istio', T, true)).toEqual({ erroring: 1, plaintext: 1, worstSeverity: 'critical' })
  })

  it('reports zero counts (not absent) for a healthy Istio graph', () => {
    expect(issuesSummary([healthy('a/x', 'a/y')], 'istio', T, true)).toEqual({ erroring: 0, plaintext: 0, worstSeverity: null })
  })

  it('omits both counts for Beyla, which observes neither errors nor mTLS', () => {
    expect(issuesSummary([beyla('a/x', 'a/y')], 'beyla', T, true)).toEqual({ erroring: null, plaintext: null, worstSeverity: null })
  })

  it('reports warning as the worst severity when nothing is critical', () => {
    expect(issuesSummary([warning('a/x', 'a/y')], 'istio', T, true).worstSeverity).toBe('warning')
  })

  it('drops the plaintext count to zero while the highlight is off', () => {
    expect(issuesSummary(istio, 'istio', T, false)).toEqual({ erroring: 2, plaintext: 0, worstSeverity: 'critical' })
  })
})

describe('matchesProblemFilter', () => {
  it('matches the flows each count stands for', () => {
    expect(matchesProblemFilter(warning('a/x', 'a/y'), 'erroring', T, true)).toBe(true)
    expect(matchesProblemFilter(plaintext('a/x', 'a/y'), 'erroring', T, true)).toBe(false)
    expect(matchesProblemFilter(plaintext('a/x', 'a/y'), 'plaintext', T, true)).toBe(true)
    expect(matchesProblemFilter(warning('a/x', 'a/y'), 'plaintext', T, true)).toBe(false)
  })
})

describe('problemFlowIds', () => {
  it('lists erroring and plaintext flows of the rendered graph', () => {
    const edges = [healthy('a/x', 'a/y'), critical('a/x', 'a/z'), mixed('a/y', 'a/z')]
    expect(problemFlowIds(edges, T, true)).toEqual(new Set([flowId(edges[1]), flowId(edges[2])]))
  })

  it('is empty for Beyla flows', () => {
    expect(problemFlowIds([beyla('a/x', 'a/y')], T, true).size).toBe(0)
  })

  it('counts a merged edge as a problem when any underlying flow is one', () => {
    const graph: Graph = {
      nodes: [
        { id: 'a/x', name: 'x', namespace: 'a' },
        { id: 'b/y', name: 'y', namespace: 'b' },
        { id: 'b/z', name: 'z', namespace: 'b' },
      ],
      // The merged edge's aggregate is 1 % (10 of 1000), under the 2 %
      // warning threshold; one underlying flow at 10 % still makes it one.
      edges: [
        flow('a/x', 'b/y', { security: 'mutual_tls', rate: 900, errorRate: 0, outcomes: { '2xx': 900 } }),
        critical('a/x', 'b/z'),
      ],
    }
    const view = collapseGraph(graph, new Set(['b']))
    expect(view.graph.edges).toHaveLength(1)
    expect(problemFlowIds(view.graph.edges, { warnPercent: 2, criticalPercent: 5 }, true)).toEqual(
      new Set([flowId(view.graph.edges[0])]),
    )
  })

  it('leaves a merged edge of healthy flows out', () => {
    const graph: Graph = {
      nodes: [
        { id: 'a/x', name: 'x', namespace: 'a' },
        { id: 'b/y', name: 'y', namespace: 'b' },
        { id: 'b/z', name: 'z', namespace: 'b' },
      ],
      edges: [healthy('a/x', 'b/y'), healthy('a/x', 'b/z')],
    }
    const view = collapseGraph(graph, new Set(['b']))
    expect(problemFlowIds(view.graph.edges, T, true).size).toBe(0)
  })
})

describe('isProblemsViewKey', () => {
  const key = (k: string, mods: Partial<Record<'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey', boolean>> = {}) => ({
    key: k,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...mods,
  })

  it('is a bare "p"', () => {
    expect(isProblemsViewKey(key('p'))).toBe(true)
  })

  it('ignores chords and other keys, so browser shortcuts like Ctrl+P pass through', () => {
    expect(isProblemsViewKey(key('p', { ctrlKey: true }))).toBe(false)
    expect(isProblemsViewKey(key('p', { metaKey: true }))).toBe(false)
    expect(isProblemsViewKey(key('p', { altKey: true }))).toBe(false)
    expect(isProblemsViewKey(key('P', { shiftKey: true }))).toBe(false)
    expect(isProblemsViewKey(key('/'))).toBe(false)
  })
})
