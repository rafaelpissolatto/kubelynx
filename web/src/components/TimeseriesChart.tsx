import { useMemo } from 'react'
import {
  chartGeometry,
  formatChartValue,
  formatClockTime,
  sampleSeries,
  unitLabel,
} from '../lib/chart'
import type { TimeseriesSeries } from '../lib/topology'

interface TimeseriesChartProps {
  series: TimeseriesSeries
  // e.g. "last 15 min", used in the text summary.
  windowLabel: string
}

const WIDTH = 320
const HEIGHT = 120
const PADDING = 6
const GRID_FRACTIONS = [0.25, 0.5, 0.75, 1]

// A small inline-SVG line chart for one /api/timeseries series. Every chart
// carries its title, unit and a text summary, and its samples are also in a
// table behind a disclosure — color is never the only cue.
export function TimeseriesChart({ series, windowLabel }: TimeseriesChartProps) {
  const sampled = useMemo(() => sampleSeries(series.points), [series.points])
  const geometry = useMemo(() => chartGeometry(sampled, WIDTH, HEIGHT, PADDING), [sampled])
  const titleId = `chart-${series.id}-title`

  if (sampled.length === 0) {
    return (
      <figure className="chart" aria-labelledby={titleId}>
        <figcaption className="chart__caption">
          <span className="chart__title" id={titleId}>
            {series.label}
          </span>
          <span className="chart__unit">{unitLabel(series.unit)}</span>
        </figcaption>
        <p className="chart__empty">No samples in the last {windowLabel}.</p>
      </figure>
    )
  }

  const last = sampled[sampled.length - 1].value
  const summary = `${series.label}: ${formatChartValue(last, series.unit)} latest, peak ${formatChartValue(
    geometry.max,
    series.unit,
  )} over the last ${windowLabel}.`

  return (
    <figure className="chart" aria-labelledby={titleId}>
      <figcaption className="chart__caption">
        <span className="chart__title" id={titleId}>
          {series.label}
        </span>
        {/* Not a color swatch: the unit and the summary are the legend. */}
        <span className="chart__unit">{unitLabel(series.unit)}</span>
      </figcaption>
      <div className="chart__plot">
        <span className="chart__max" aria-hidden="true">
          {formatChartValue(geometry.max, series.unit)}
        </span>
        <svg
          className="chart__svg"
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={summary}
          focusable="false"
        >
          <title>{summary}</title>
          {GRID_FRACTIONS.map((fraction) => (
            <line
              key={fraction}
              className="chart__grid"
              x1={PADDING}
              x2={WIDTH - PADDING}
              y1={HEIGHT - PADDING - (HEIGHT - PADDING * 2) * fraction}
              y2={HEIGHT - PADDING - (HEIGHT - PADDING * 2) * fraction}
            />
          ))}
          <path className="chart__area" d={geometry.area} />
          <path className="chart__line" d={geometry.path} />
        </svg>
      </div>
      <div className="chart__xaxis">
        <span>{formatClockTime(geometry.minTime)}</span>
        <span>{formatClockTime(geometry.maxTime)}</span>
      </div>
      <p className="chart__summary">{summary}</p>
      <details className="chart__data">
        <summary>View data</summary>
        <table>
          <caption>{series.label} samples</caption>
          <thead>
            <tr>
              <th scope="col">Time</th>
              <th scope="col">{series.label}</th>
            </tr>
          </thead>
          <tbody>
            {sampled.map((point, index) => (
              <tr key={`${point.time}-${index}`}>
                <td>{formatClockTime(point.time)}</td>
                <td>{formatChartValue(point.value, series.unit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}
