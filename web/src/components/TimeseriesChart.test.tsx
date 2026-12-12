import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { TimeseriesSeries } from '../lib/topology'
import { TimeseriesChart } from './TimeseriesChart'

const series: TimeseriesSeries = {
  id: 'bytes',
  label: 'Bytes',
  unit: 'bytes_per_second',
  points: [
    { time: 1700000000, value: 1024 },
    { time: 1700000015, value: 4096 },
  ],
}

describe('TimeseriesChart', () => {
  it('names the chart, summarizes it in text and lists the samples in a table', () => {
    render(<TimeseriesChart series={series} windowLabel="15 min" />)
    expect(screen.getByText('Bytes', { selector: '.chart__title' })).toBeInTheDocument()
    expect(screen.getByText('bytes/s')).toBeInTheDocument()

    const chart = screen.getByRole('img', { name: /Bytes: 4\.0 KB\/s latest, peak 4\.0 KB\/s over the last 15 min/ })
    expect(chart).toBeInTheDocument()

    expect(screen.getByRole('table', { name: 'Bytes samples' })).toBeInTheDocument()
    expect(screen.getAllByRole('row')).toHaveLength(3)
  })

  it('says when the window has no samples instead of drawing an empty line', () => {
    render(<TimeseriesChart series={{ ...series, points: [] }} windowLabel="15 min" />)
    expect(screen.getByText('No samples in the last 15 min.')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
})
