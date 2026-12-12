import { formatBytesPerSecond, formatRequestsPerSecond } from './format'
import type { TimeseriesUnit } from './topology'

// Pure helpers for the hand-rolled SVG traffic charts: bucket a series down
// to a drawable number of points, map it into a viewBox, and format values.
// No chart dependency, and no DOM access, so all of this is unit-tested.

// One sample per pixel-ish column is plenty at the chart's rendered size;
// the backend already returns about 60 points for a 15m window.
export const MAX_CHART_POINTS = 90

export interface ChartPoint {
  time: number
  value: number
}

export interface ChartGeometry {
  // SVG path commands, or '' for an empty series.
  path: string
  area: string
  // Largest value in the series, used for the y-axis label.
  max: number
  minTime: number
  maxTime: number
}

// sampleSeries keeps at most max points by taking every stride-th sample and
// always the last one, so the line still ends at "now". It never averages:
// chart peaks should stay visible.
export function sampleSeries(points: readonly ChartPoint[], max = MAX_CHART_POINTS): ChartPoint[] {
  if (points.length <= max) return points.slice()
  const stride = Math.ceil(points.length / max)
  const sampled: ChartPoint[] = []
  for (let i = 0; i < points.length; i += stride) sampled.push(points[i])
  const last = points[points.length - 1]
  if (sampled[sampled.length - 1] !== last) sampled.push(last)
  return sampled
}

export function seriesMax(points: readonly ChartPoint[]): number {
  let max = 0
  for (const point of points) {
    if (Number.isFinite(point.value) && point.value > max) max = point.value
  }
  return max
}

const round = (value: number) => Math.round(value * 100) / 100

// chartGeometry maps points into a width x height viewBox with padding,
// with 0 at the bottom and the series' own max at the top. A flat or
// single-point series draws at the baseline, so it still renders.
export function chartGeometry(
  points: readonly ChartPoint[],
  width: number,
  height: number,
  padding = 6,
): ChartGeometry {
  if (points.length === 0 || width <= 0 || height <= 0) {
    return { path: '', area: '', max: 0, minTime: 0, maxTime: 0 }
  }

  const minTime = points[0].time
  const maxTime = points[points.length - 1].time
  const max = seriesMax(points)
  const timeSpan = maxTime - minTime
  const valueSpan = max > 0 ? max : 1
  const innerWidth = Math.max(0, width - padding * 2)
  const innerHeight = Math.max(0, height - padding * 2)
  const baseline = height - padding

  const x = (time: number) =>
    timeSpan > 0 ? padding + ((time - minTime) / timeSpan) * innerWidth : padding + innerWidth / 2
  const y = (value: number) => baseline - (Math.max(0, value) / valueSpan) * innerHeight

  const commands = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${round(x(point.time))} ${round(y(point.value))}`)
  const path = commands.join(' ')
  // A lone sample draws no line; repeat it so a round linecap makes a dot.
  const line = points.length === 1 ? `${path} L${round(x(points[0].time))} ${round(y(points[0].value))}` : path
  const area = `${line} L${round(x(maxTime))} ${baseline} L${round(x(minTime))} ${baseline} Z`

  return { path: line, area, max, minTime, maxTime }
}

// formatChartValue renders one sample in the unit the backend reported.
export function formatChartValue(value: number, unit: TimeseriesUnit): string {
  if (!Number.isFinite(value)) return '—'
  switch (unit) {
    case 'bytes_per_second':
      return formatBytesPerSecond(value)
    case 'requests_per_second':
      return formatRequestsPerSecond(value)
    case 'milliseconds':
      return `${value.toFixed(value < 10 ? 1 : 0)} ms`
    default:
      return value.toFixed(1)
  }
}

// unitLabel is the short unit shown beside a chart title and legend.
export function unitLabel(unit: TimeseriesUnit): string {
  switch (unit) {
    case 'bytes_per_second':
      return 'bytes/s'
    case 'requests_per_second':
      return 'requests/s'
    case 'milliseconds':
      return 'ms'
    default:
      return ''
  }
}

export function formatClockTime(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

// formatWindowLabel turns a range query's start/end into "15 min" / "1 h".
export function formatWindowLabel(start: number, end: number): string {
  const minutes = Math.round((end - start) / 60)
  if (!Number.isFinite(minutes) || minutes <= 0) return 'selected window'
  if (minutes < 60) return `${minutes} min`
  const hours = minutes / 60
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} h`
}
