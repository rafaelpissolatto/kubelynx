import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ERROR_THRESHOLDS } from '../lib/flowErrors'
import type { Graph } from '../lib/topology'
import { OverviewPage } from './OverviewPage'

const graph: Graph = {
  nodes: [
    { id: 'ns/a', name: 'a', namespace: 'ns' },
    { id: 'ns/b', name: 'b', namespace: 'ns' },
  ],
  edges: [
    {
      source: 'ns/a',
      target: 'ns/b',
      rate: 1024,
      metric: 'bytes',
      query: '',
      security: 'none',
      outcomes: { '200': 95, '500': 5 },
      errorRate: 5,
    },
  ],
}

function renderOverview(overrides: Partial<React.ComponentProps<typeof OverviewPage>> = {}) {
  return render(
    <OverviewPage
      state={{ status: 'ready', graph, fetchedAt: 1 }}
      source="istio"
      errorThresholds={DEFAULT_ERROR_THRESHOLDS}
      refreshIntervalMs={15000}
      paused={false}
      onRetry={vi.fn()}
      {...overrides}
    />,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('OverviewPage', () => {
  it('shows a loading state while the cluster-wide topology loads', () => {
    renderOverview({ state: { status: 'loading' } })
    expect(screen.getByRole('status')).toHaveTextContent('Loading cluster overview')
  })

  it('shows the error with a retry that calls back', async () => {
    const user = userEvent.setup({ delay: null })
    const onRetry = vi.fn()
    renderOverview({ state: { status: 'error', message: 'Prometheus unreachable' }, onRetry })
    expect(screen.getByRole('alert')).toHaveTextContent('Prometheus unreachable')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalled()
  })

  it('summarizes the cluster-wide counts and problem totals', () => {
    // Never resolves: the charts stay in their loading state, no timers leak.
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    renderOverview()
    expect(screen.getByText('Cluster overview')).toBeInTheDocument()
    expect(screen.getByText('Namespaces')).toBeInTheDocument()
    expect(screen.getByText('Workloads')).toBeInTheDocument()
    expect(screen.getByText('Flows')).toBeInTheDocument()
    expect(screen.getByText('Total bytes rate')).toBeInTheDocument()
    expect(screen.getByText('Flows with errors')).toBeInTheDocument()
    expect(screen.getByText('Plaintext or mixed mTLS')).toBeInTheDocument()
  })

  it('hides the counts a source cannot observe and says so', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    renderOverview({ source: 'beyla' })
    expect(screen.queryByText('Flows with errors')).not.toBeInTheDocument()
    expect(screen.queryByText('Plaintext or mixed mTLS')).not.toBeInTheDocument()
    expect(screen.getByText(/Beyla doesn't report errors or mTLS/)).toBeInTheDocument()
    expect(screen.getByText(/All namespaces · Beyla telemetry/)).toBeInTheDocument()
  })

  it('names the actual source in the hidden-counts note', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    renderOverview({ source: 'otel' })
    expect(screen.getByText(/otel doesn't report errors or mTLS/)).toBeInTheDocument()
  })

  it('says when nothing is flowing at all', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    renderOverview({
      source: 'beyla',
      state: { status: 'ready', graph: { nodes: [], edges: [] }, fetchedAt: 1 },
    })
    expect(screen.getByText('No flows observed cluster-wide right now.')).toBeInTheDocument()
  })
})
