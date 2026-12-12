import { useEffect, useRef, useState } from 'react'
import { formatWindowLabel } from '../lib/chart'
import { fetchTimeseries, type SourceFilter, type TimeseriesResponse } from '../lib/topology'
import { useDocumentVisible } from '../lib/useDocumentVisible'
import { TimeseriesChart } from './TimeseriesChart'

interface TrafficChartsProps {
  source: SourceFilter
  refreshIntervalMs: number
  paused: boolean
}

// The backend accepts 5m..1h; 15m keeps the charts a glance, not a report.
const CHART_RANGE = '15m'

type TrafficState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: TimeseriesResponse }

// Polls /api/timeseries only while the Overview tab is mounted (App unmounts
// this component on the Graph tab), and only while the browser tab is
// visible. Polling reuses the graph's refresh interval and Pause control.
// A failed background poll keeps the last chart rather than blanking it; a
// first load failure shows the error with a retry.
export function TrafficCharts({ source, refreshIntervalMs, paused }: TrafficChartsProps) {
  const visible = useDocumentVisible()
  const [state, setState] = useState<TrafficState>({ status: 'loading' })
  const [retryToken, setRetryToken] = useState(0)
  const hasData = useRef(false)
  const loadedSource = useRef<SourceFilter | null>(null)

  useEffect(() => {
    if (!visible) return
    if (loadedSource.current !== source) {
      loadedSource.current = source
      hasData.current = false
    }

    let cancelled = false
    const background = hasData.current
    if (!background) setState({ status: 'loading' })

    async function load() {
      try {
        const data = await fetchTimeseries(source, CHART_RANGE)
        if (cancelled) return
        hasData.current = true
        setState({ status: 'ready', data })
      } catch (err: unknown) {
        if (cancelled) return
        if (background) {
          console.error('background traffic history refresh failed', err)
          return
        }
        setState({ status: 'error', message: err instanceof Error ? err.message : 'Failed to load traffic history' })
      }
    }

    load()
    if (paused) {
      return () => {
        cancelled = true
      }
    }

    const id = setInterval(load, refreshIntervalMs)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [source, refreshIntervalMs, paused, visible, retryToken])

  function retry() {
    hasData.current = false
    setRetryToken((token) => token + 1)
  }

  if (state.status === 'loading') {
    return (
      <section className="traffic-charts" aria-labelledby="traffic-charts-title">
        <TrafficHeading />
        <p className="traffic-charts__status" role="status">
          <span className="app__spinner" aria-hidden="true" />
          Loading traffic history…
        </p>
      </section>
    )
  }

  if (state.status === 'error') {
    return (
      <section className="traffic-charts" aria-labelledby="traffic-charts-title">
        <TrafficHeading />
        <div className="traffic-charts__status traffic-charts__status--error" role="alert">
          <span>Couldn&apos;t load traffic history. {state.message}</span>
          <button type="button" className="header-control" onClick={retry}>
            Try again
          </button>
        </div>
      </section>
    )
  }

  const { data } = state
  const windowLabel = formatWindowLabel(data.start, data.end)

  return (
    <section className="traffic-charts" aria-labelledby="traffic-charts-title">
      <TrafficHeading windowLabel={windowLabel} />
      {data.series.length === 0 ? (
        <p className="traffic-charts__status">No traffic history for this source.</p>
      ) : (
        <div className="traffic-charts__grid">
          {data.series.map((series) => (
            <TimeseriesChart key={series.id} series={series} windowLabel={windowLabel} />
          ))}
        </div>
      )}
    </section>
  )
}

function TrafficHeading({ windowLabel }: { windowLabel?: string }) {
  return (
    <div className="traffic-charts__heading">
      <h3 id="traffic-charts-title">Traffic over time</h3>
      {windowLabel && <span className="traffic-charts__window">Last {windowLabel}</span>}
    </div>
  )
}
