import { useMemo } from 'react'
import { formatBytesPerSecond, formatRequestsPerSecond } from '../lib/format'
import type { ErrorThresholds } from '../lib/flowErrors'
import { sourceReportsSecurity } from '../lib/flowSecurity'
import { overviewStats, sourceLabel, type OverviewState } from '../lib/overview'
import type { SourceFilter } from '../lib/topology'
import { ErrorIcon } from './ErrorGlyph'
import { SecurityIcon } from './SecurityGlyph'
import { TrafficCharts } from './TrafficCharts'

interface OverviewPageProps {
  state: OverviewState
  source: SourceFilter
  errorThresholds: ErrorThresholds
  refreshIntervalMs: number
  paused: boolean
  // Access rules leave some namespaces out of these numbers.
  limited?: boolean
  onRetry: () => void
}

interface Stat {
  key: string
  label: string
  value: string | number
  icon?: React.ReactNode
}

// The cluster-wide Overview tab: counts and problem totals from one
// /api/topology?namespace=<all> response, plus the traffic history charts.
// The Graph tab is untouched — this is a second view over the same data,
// not a second polling loop.
export function OverviewPage({ state, source, errorThresholds, refreshIntervalMs, paused, limited = false, onRetry }: OverviewPageProps) {
  const stats = useMemo(
    () => (state.status === 'ready' ? overviewStats(state.graph, source, errorThresholds) : null),
    [state, source, errorThresholds],
  )

  const cards: Stat[] = []
  if (stats) {
    cards.push({ key: 'namespaces', label: 'Namespaces', value: stats.namespaces })
    cards.push({ key: 'workloads', label: 'Workloads', value: stats.workloads })
    cards.push({ key: 'flows', label: 'Flows', value: stats.flows })
    if (stats.byteFlows > 0) {
      cards.push({ key: 'bytes', label: 'Total bytes rate', value: formatBytesPerSecond(stats.bytesPerSecond) })
    }
    if (stats.requestFlows > 0) {
      cards.push({ key: 'requests', label: 'Total request rate', value: formatRequestsPerSecond(stats.requestsPerSecond) })
    }
    if (stats.erroringFlows !== null) {
      cards.push({
        key: 'errors',
        label: 'Flows with errors',
        value: stats.erroringFlows,
        icon: <ErrorIcon severity={stats.worstSeverity ?? 'warning'} />,
      })
    }
    if (stats.plaintextFlows !== null) {
      cards.push({
        key: 'plaintext',
        label: 'Plaintext or mixed mTLS',
        value: stats.plaintextFlows,
        icon: <SecurityIcon variant="plaintext" />,
      })
    }
  }

  return (
    <div className="overview">
      <div className="overview__inner">
        <header className="overview__header">
          <h2 className="overview__title">Cluster overview</h2>
          <p className="overview__subtitle">
            {limited ? 'All my namespaces' : 'All namespaces'} · {sourceLabel(source)} telemetry
          </p>
          {limited && (
            <p className="overview__subtitle">
              These numbers cover only traffic to or from your namespaces, not the whole cluster.
            </p>
          )}
        </header>

        {state.status === 'loading' && (
          <div className="overview__status" role="status">
            <span className="app__spinner" aria-hidden="true" />
            Loading cluster overview…
          </div>
        )}

        {state.status === 'error' && (
          <div className="overview__status overview__status--error" role="alert">
            <span>Couldn&apos;t load the cluster overview. {state.message}</span>
            <button type="button" className="header-control" onClick={onRetry}>
              Try again
            </button>
          </div>
        )}

        {stats && (
          <>
            <dl className="overview__stats">
              {cards.map((card) => (
                <div className="overview__stat" key={card.key}>
                  <dt className="overview__stat-label">
                    {card.icon}
                    {card.label}
                  </dt>
                  <dd className="overview__stat-value">{card.value}</dd>
                </div>
              ))}
            </dl>

            {!sourceReportsSecurity(source) && (
              <p className="overview__note">
                {sourceLabel(source)} doesn&apos;t report errors or mTLS, so those counts are hidden.
              </p>
            )}
            {stats.flows === 0 && <p className="overview__note">No flows observed {limited ? 'in your namespaces' : 'cluster-wide'} right now.</p>}

            <TrafficCharts source={source} refreshIntervalMs={refreshIntervalMs} paused={paused} />
          </>
        )}
      </div>
    </div>
  )
}
