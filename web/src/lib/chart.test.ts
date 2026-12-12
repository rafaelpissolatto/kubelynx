import { describe, expect, it } from 'vitest'
import {
  MAX_CHART_POINTS,
  chartGeometry,
  formatChartValue,
  formatWindowLabel,
  sampleSeries,
  seriesMax,
  unitLabel,
} from './chart'

describe('sampleSeries', () => {
  it('keeps every sample when the series is already small', () => {
    const points = [
      { time: 1, value: 1 },
      { time: 2, value: 2 },
    ]
    expect(sampleSeries(points, 10)).toEqual(points)
  })

  it('downsamples to about max points and always keeps the latest', () => {
    const points = Array.from({ length: 250 }, (_, index) => ({ time: index, value: index }))
    const sampled = sampleSeries(points, MAX_CHART_POINTS)
    expect(sampled.length).toBeLessThanOrEqual(MAX_CHART_POINTS + 1)
    expect(sampled[0]).toEqual(points[0])
    expect(sampled[sampled.length - 1]).toEqual(points[points.length - 1])
  })
})

describe('seriesMax', () => {
  it('ignores non-finite values', () => {
    expect(seriesMax([{ time: 1, value: Number.NaN }, { time: 2, value: 4 }])).toBe(4)
  })
})

describe('chartGeometry', () => {
  it('draws a path from the samples, with 0 at the bottom', () => {
    const geometry = chartGeometry(
      [
        { time: 0, value: 0 },
        { time: 10, value: 10 },
      ],
      100,
      50,
      5,
    )
    expect(geometry.path).toMatch(/^M/)
    expect(geometry.path).toContain('L')
    expect(geometry.max).toBe(10)
    expect(geometry.minTime).toBe(0)
    expect(geometry.maxTime).toBe(10)
    // The peak sits on the top padding line, the trough on the baseline.
    expect(geometry.path).toBe('M5 45 L95 5')
    expect(geometry.area.endsWith('Z')).toBe(true)
  })

  it('draws a flat series on the baseline instead of dividing by zero', () => {
    const geometry = chartGeometry(
      [
        { time: 0, value: 0 },
        { time: 10, value: 0 },
      ],
      100,
      50,
      5,
    )
    expect(geometry.path).toBe('M5 45 L95 45')
    expect(geometry.max).toBe(0)
  })

  it('makes a lone sample drawable as a dot', () => {
    const geometry = chartGeometry([{ time: 4, value: 4 }], 100, 50, 5)
    expect(geometry.path).toBe('M50 5 L50 5')
  })

  it('returns an empty geometry for an empty series', () => {
    expect(chartGeometry([], 100, 50)).toEqual({ path: '', area: '', max: 0, minTime: 0, maxTime: 0 })
  })
})

describe('formatChartValue', () => {
  it('formats each unit the backend can report', () => {
    expect(formatChartValue(1536, 'bytes_per_second')).toMatch(/B/)
    expect(formatChartValue(12.5, 'requests_per_second')).toMatch(/req/)
    expect(formatChartValue(42.42, 'milliseconds')).toBe('42 ms')
    expect(formatChartValue(1.24, 'milliseconds')).toBe('1.2 ms')
  })

  it('shows a dash for a non-finite value', () => {
    expect(formatChartValue(Number.NaN, 'milliseconds')).toBe('—')
  })
})

describe('unitLabel', () => {
  it('labels each unit', () => {
    expect(unitLabel('bytes_per_second')).toBe('bytes/s')
    expect(unitLabel('requests_per_second')).toBe('requests/s')
    expect(unitLabel('milliseconds')).toBe('ms')
  })
})

describe('formatWindowLabel', () => {
  it('reads ranges as minutes or hours', () => {
    expect(formatWindowLabel(0, 900)).toBe('15 min')
    expect(formatWindowLabel(0, 3600)).toBe('1 h')
    expect(formatWindowLabel(0, 5400)).toBe('1.5 h')
    expect(formatWindowLabel(0, 0)).toBe('selected window')
  })
})
