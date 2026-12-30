import { describe, expect, it } from 'vitest'
import { DEFAULT_ERROR_THRESHOLDS } from './flowErrors'
import { overviewStats, sourceLabel } from './overview'
import type { Flow, Graph } from './topology'

function flow(partial: Partial<Flow>): Flow {
  return {
    source: 'ns/a',
    target: 'ns/b',
    rate: 10,
    metric: 'bytes',
    query: '',
    ...partial,
  }
}

const graph: Graph = {
  nodes: [
    { id: 'ns/a', name: 'a', namespace: 'ns' },
    { id: 'ns/b', name: 'b', namespace: 'ns' },
    { id: 'other/c', name: 'c', namespace: 'other' },
  ],
  edges: [
    flow({ rate: 1024 }),
    flow({ rate: 2048, metric: 'requests' }),
    // 10% errors: critical at the default 5% threshold.
    flow({ metric: 'requests', outcomes: { '200': 9, '500': 1 }, errorRate: 1 }),
    // 2% errors: warning at the default 1% threshold.
    flow({ metric: 'requests', outcomes: { '200': 98, '500': 2 }, errorRate: 2 }),
    flow({ security: 'none' }),
    flow({ security: 'mixed', mtlsRatio: 0.5 }),
  ],
}

describe('overviewStats', () => {
  it('counts the "Other namespaces" node as neither a namespace nor a workload', () => {
    const masked = { id: 'other-namespaces', name: 'Other namespaces', namespace: '', masked: true }
    const stats = overviewStats({ ...graph, nodes: [...graph.nodes, masked] }, 'beyla', DEFAULT_ERROR_THRESHOLDS)
    expect(stats).toMatchObject({ namespaces: 2, workloads: 3 })
  })

  it('counts namespaces, workloads and flows from the graph', () => {
    const stats = overviewStats(graph, 'istio', DEFAULT_ERROR_THRESHOLDS)
    expect(stats.namespaces).toBe(2)
    expect(stats.workloads).toBe(3)
    expect(stats.flows).toBe(6)
  })

  it('sums byte and request rates separately, keeping the two metrics apart', () => {
    const stats = overviewStats(graph, 'beyla', DEFAULT_ERROR_THRESHOLDS)
    expect(stats.byteFlows).toBe(3)
    expect(stats.requestFlows).toBe(3)
    expect(stats.bytesPerSecond).toBe(1024 + 10 + 10)
    expect(stats.requestsPerSecond).toBe(2048 + 10 + 10)
  })

  it('counts erroring and plaintext flows for Istio, with the worst severity', () => {
    const stats = overviewStats(graph, 'istio', DEFAULT_ERROR_THRESHOLDS)
    expect(stats.erroringFlows).toBe(2)
    expect(stats.plaintextFlows).toBe(2)
    expect(stats.worstSeverity).toBe('critical')
  })

  it('reports null, not zero, for counts Beyla cannot observe', () => {
    const stats = overviewStats(graph, 'beyla', DEFAULT_ERROR_THRESHOLDS)
    expect(stats.erroringFlows).toBeNull()
    expect(stats.plaintextFlows).toBeNull()
    expect(stats.worstSeverity).toBeNull()
  })

  it('has no worst severity when no flow crosses a threshold', () => {
    const stats = overviewStats(
      { nodes: [], edges: [flow({ security: 'mutual_tls', outcomes: { '200': 100 } })] },
      'istio',
      DEFAULT_ERROR_THRESHOLDS,
    )
    expect(stats.erroringFlows).toBe(0)
    expect(stats.worstSeverity).toBeNull()
  })

  it('does not treat an unknown security policy as plaintext', () => {
    const stats = overviewStats({ nodes: [], edges: [flow({ security: 'unknown' })] }, 'istio', DEFAULT_ERROR_THRESHOLDS)
    expect(stats.plaintextFlows).toBe(0)
  })
})

describe('sourceLabel', () => {
  it('uses the display name for known sources and falls back to the raw value', () => {
    expect(sourceLabel('beyla')).toBe('Beyla')
    expect(sourceLabel('istio')).toBe('Istio')
    expect(sourceLabel('otel')).toBe('otel')
  })
})
