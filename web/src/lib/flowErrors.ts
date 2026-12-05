import type { Flow } from './topology'

// Flows without outcomes (TCP, Beyla) get null / "n/a", never 0 %: their
// source can't observe errors.

export interface ErrorThresholds {
  warnPercent: number
  criticalPercent: number
}

// The backend's defaults, used until or unless /api/config sends them.
export const DEFAULT_ERROR_THRESHOLDS: ErrorThresholds = { warnPercent: 1, criticalPercent: 5 }

export type ErrorSeverity = 'warning' | 'critical'

// An idle flow (rate 0) is 0 %, not NaN.
export function errorPercent(flow: Flow): number | null {
  if (!flow.outcomes) return null
  const errors = flow.errorRate ?? 0
  if (!(flow.rate > 0)) return 0
  return Math.min(100, Math.max(0, (errors / flow.rate) * 100))
}

export function errorSeverity(flow: Flow | undefined, thresholds: ErrorThresholds): ErrorSeverity | null {
  const pct = flow ? errorPercent(flow) : null
  if (pct === null) return null
  if (pct >= thresholds.criticalPercent) return 'critical'
  if (pct >= thresholds.warnPercent) return 'warning'
  return null
}

export function formatErrorPercent(pct: number): string {
  if (pct === 0) return '0 %'
  if (pct < 0.1) return '<0.1 %'
  return `${pct.toFixed(1)} %`
}

export function errorPercentText(flow: Flow): string {
  const pct = errorPercent(flow)
  return pct === null ? 'n/a' : formatErrorPercent(pct)
}

export function errorRateText(flow: Flow): string {
  if (!flow.outcomes) return 'n/a'
  const rate = flow.errorRate ?? 0
  if (rate === 0) return '0'
  if (rate < 0.01) return '<0.01'
  return rate < 100 ? rate.toFixed(2) : rate.toFixed(0)
}

const OUTCOME_ORDER = ['1xx', '2xx', '3xx', '4xx', '5xx', 'grpc_error', 'no_response']
const OUTCOME_LABELS: Record<string, string> = { grpc_error: 'gRPC error', no_response: 'no response' }
const ERROR_OUTCOMES = new Set(['5xx', 'grpc_error', 'no_response'])

export interface OutcomeRow {
  outcome: string
  label: string
  rate: number
  error: boolean
}

export function outcomeRows(flow: Flow): OutcomeRow[] {
  const outcomes = flow.outcomes ?? {}
  const rank = (o: string) => {
    const i = OUTCOME_ORDER.indexOf(o)
    return i === -1 ? OUTCOME_ORDER.length : i
  }
  return Object.keys(outcomes)
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map((outcome) => ({
      outcome,
      label: OUTCOME_LABELS[outcome] ?? outcome,
      rate: outcomes[outcome],
      error: ERROR_OUTCOMES.has(outcome),
    }))
}

export function errorDescription(flow: Flow, thresholds: ErrorThresholds): string | null {
  const pct = errorPercent(flow)
  const severity = errorSeverity(flow, thresholds)
  if (pct === null || severity === null) return null
  const limit = severity === 'critical' ? thresholds.criticalPercent : thresholds.warnPercent
  return `${formatErrorPercent(pct)} errors (${severity}: ≥ ${limit} %)`
}

// Only severities actually drawn, so the legend matches the canvas (#105).
export function errorLegendSeverities(flows: readonly (Flow | undefined)[], thresholds: ErrorThresholds): ErrorSeverity[] {
  const present = new Set(flows.map((flow) => errorSeverity(flow, thresholds)))
  return (['warning', 'critical'] as const).filter((s) => present.has(s))
}

export type FlowSortKey = 'rate' | 'errorRate' | 'errorPercent'
export type SortDirection = 'asc' | 'desc'

function sortValue(flow: Flow, key: FlowSortKey): number | null {
  switch (key) {
    case 'errorPercent':
      return errorPercent(flow)
    case 'errorRate':
      return flow.outcomes ? (flow.errorRate ?? 0) : null
    default:
      return flow.rate
  }
}

// n/a flows go last in either direction, so TCP edges never sort among
// the healthy ones.
export function sortFlows(flows: readonly Flow[], key: FlowSortKey, direction: SortDirection): Flow[] {
  const sign = direction === 'asc' ? 1 : -1
  return [...flows].sort((a, b) => {
    const va = sortValue(a, key)
    const vb = sortValue(b, key)
    if (va === null || vb === null) return va === vb ? 0 : va === null ? 1 : -1
    return (va - vb) * sign
  })
}
