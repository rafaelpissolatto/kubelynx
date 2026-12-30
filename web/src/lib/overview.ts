import { errorSeverity, type ErrorSeverity, type ErrorThresholds } from './flowErrors'
import { isErroringFlow } from './flowProblems'
import { sourceReportsSecurity } from './flowSecurity'
import type { Graph, SourceFilter } from './topology'

// Cluster-wide numbers for the Overview tab. Everything here is derived from
// the same /api/topology response the graph uses (namespaces = the "all"
// sentinel), so the overview never needs its own summary endpoint or a
// second polling loop.

export interface OverviewStats {
  namespaces: number
  workloads: number
  flows: number
  byteFlows: number
  requestFlows: number
  bytesPerSecond: number
  requestsPerSecond: number
  // null where the active source can't observe it (Beyla has neither error
  // outcomes nor mTLS), never 0 — the same "absent, not zero" rule as the
  // graph's per-flow fields.
  erroringFlows: number | null
  plaintextFlows: number | null
  worstSeverity: ErrorSeverity | null
}

// A flow is plaintext here when Istio reports `none` (plaintext) or `mixed`;
// unlike the graph's highlight toggle, an overview count doesn't depend on a
// display preference. `unknown` is reportable-but-unproven, so it isn't
// counted as plaintext.
function isPlaintextOrMixed(flow: { security?: string }): boolean {
  return flow.security === 'none' || flow.security === 'mixed'
}

export function overviewStats(graph: Graph, source: SourceFilter, thresholds: ErrorThresholds): OverviewStats {
  const namespaces = new Set<string>()
  let bytesPerSecond = 0
  let requestsPerSecond = 0
  let byteFlows = 0
  let requestFlows = 0
  // The "Other namespaces" node is neither a Workload nor a namespace.
  const workloads = graph.nodes.filter((node) => !node.masked)
  for (const node of workloads) namespaces.add(node.namespace)
  for (const flow of graph.edges) {
    if (flow.metric === 'requests') {
      requestFlows++
      requestsPerSecond += flow.rate
    } else {
      byteFlows++
      bytesPerSecond += flow.rate
    }
  }

  if (!sourceReportsSecurity(source)) {
    return {
      namespaces: namespaces.size,
      workloads: workloads.length,
      flows: graph.edges.length,
      byteFlows,
      requestFlows,
      bytesPerSecond,
      requestsPerSecond,
      erroringFlows: null,
      plaintextFlows: null,
      worstSeverity: null,
    }
  }

  const severities = graph.edges.map((flow) => errorSeverity(flow, thresholds))
  return {
    namespaces: namespaces.size,
    workloads: workloads.length,
    flows: graph.edges.length,
    byteFlows,
    requestFlows,
    bytesPerSecond,
    requestsPerSecond,
    erroringFlows: graph.edges.filter((flow) => isErroringFlow(flow, thresholds)).length,
    plaintextFlows: graph.edges.filter(isPlaintextOrMixed).length,
    worstSeverity: severities.includes('critical') ? 'critical' : severities.includes('warning') ? 'warning' : null,
  }
}

const SOURCE_LABELS: Record<string, string> = { beyla: 'Beyla', istio: 'Istio' }

export function sourceLabel(source: SourceFilter): string {
  return SOURCE_LABELS[source] ?? source
}

// OverviewState is the Overview tab's view of the cluster-wide topology
// response. error carries only a message: the tab renders it as a plain
// failure state, unlike the graph's kind-specific screens.
export type OverviewState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; graph: Graph; fetchedAt: number }
