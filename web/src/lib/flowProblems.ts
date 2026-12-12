import { errorSeverity, type ErrorSeverity, type ErrorThresholds } from './flowErrors'
import { edgeSecurityVariant, sourceReportsSecurity } from './flowSecurity'
import { isMergedFlow } from './namespaceCollapse'
import { flowId, type Flow, type SourceFilter } from './topology'

// Problem flows: the ones the canvas already draws as a warning — an error
// severity, or a plaintext/mixed mTLS variant. Plaintext follows Display ▾ →
// Highlight plaintext edges, so turning that off quiets it here too and the
// counts keep matching what the canvas shows.

export type ProblemKind = 'erroring' | 'plaintext'

export function isErroringFlow(flow: Flow, thresholds: ErrorThresholds): boolean {
  return errorSeverity(flow, thresholds) !== null
}

export function isPlaintextFlow(flow: Flow, highlightPlaintext: boolean): boolean {
  const variant = edgeSecurityVariant(flow, highlightPlaintext)
  return variant === 'plaintext' || variant === 'mixed'
}

export function matchesProblemFilter(
  flow: Flow,
  kind: ProblemKind,
  thresholds: ErrorThresholds,
  highlightPlaintext: boolean,
): boolean {
  return kind === 'erroring' ? isErroringFlow(flow, thresholds) : isPlaintextFlow(flow, highlightPlaintext)
}

// null where the source can't observe it (Beyla), never 0 — the same
// "absent, not zero" rule as a flow's error % (CONTEXT.md).
export interface IssuesSummary {
  erroring: number | null
  plaintext: number | null
  // Picks the erroring count's glyph, as on the edges.
  worstSeverity: ErrorSeverity | null
}

export function issuesSummary(
  flows: readonly Flow[],
  source: SourceFilter,
  thresholds: ErrorThresholds,
  highlightPlaintext: boolean,
): IssuesSummary {
  if (!sourceReportsSecurity(source)) return { erroring: null, plaintext: null, worstSeverity: null }
  const severities = flows.map((flow) => errorSeverity(flow, thresholds))
  return {
    erroring: severities.filter((severity) => severity !== null).length,
    plaintext: flows.filter((flow) => isPlaintextFlow(flow, highlightPlaintext)).length,
    worstSeverity: severities.includes('critical') ? 'critical' : severities.includes('warning') ? 'warning' : null,
  }
}

function isProblemFlow(flow: Flow, thresholds: ErrorThresholds, highlightPlaintext: boolean): boolean {
  return isErroringFlow(flow, thresholds) || isPlaintextFlow(flow, highlightPlaintext)
}

// IDs of the drawn edges that are problems. A merged edge's own aggregate
// can hide one bad flow among healthy ones, so it's judged by its
// underlying flows instead.
export function problemFlowIds(
  edges: readonly Flow[],
  thresholds: ErrorThresholds,
  highlightPlaintext: boolean,
): Set<string> {
  const ids = new Set<string>()
  for (const edge of edges) {
    const flows = isMergedFlow(edge) ? edge.underlying : [edge]
    if (flows.some((flow) => isProblemFlow(flow, thresholds, highlightPlaintext))) ids.add(flowId(edge))
  }
  return ids
}

// The "Show only problems" toggle: a bare P, like the bare `/` for search.
export const PROBLEMS_VIEW_KEY = 'p'

export function isProblemsViewKey(event: {
  key: string
  shiftKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
}): boolean {
  return event.key === PROBLEMS_VIEW_KEY && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
}
