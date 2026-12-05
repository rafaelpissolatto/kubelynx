import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Flow } from '../lib/topology'
import { collapseGraph } from '../lib/namespaceCollapse'
import { FlowsTable } from './FlowsTable'
import { FlowDetailPanel } from './FlowDetailPanel'

const flow = (target: string, rate: number, extra: Partial<Flow> = {}): Flow => ({
  source: 'mesh-backend/backend',
  target: `mesh-backend/${target}`,
  protocol: 'http',
  port: '8080',
  rate,
  metric: 'requests',
  query: 'q',
  ...extra,
})

const istioFlows: Flow[] = [
  flow('db', 40, { security: 'mutual_tls' }),
  flow('cache', 30, { security: 'none' }),
  flow('queue', 20, { security: 'mixed', mtlsRatio: 0.8 }),
  flow('legacy', 10, { security: 'unknown' }),
]
const beylaFlows: Flow[] = [flow('db', 40, { metric: 'bytes' })]

function renderTable(flows: Flow[], source: string) {
  render(<FlowsTable flows={flows} selectedId={null} onSelect={vi.fn()} source={source} />)
}

const mtlsCells = () => screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[3]?.textContent)

describe('FlowsTable mTLS column', () => {
  it('shows an mTLS column for the Istio source, rows sorted by rate', () => {
    renderTable(istioFlows, 'istio')
    expect(screen.getByRole('columnheader', { name: 'mTLS' })).toBeInTheDocument()
    expect(mtlsCells()).toEqual(['yes', 'no', 'mixed (80 %)', 'unknown'])
  })

  it('has no mTLS column at all for the Beyla source', () => {
    renderTable(beylaFlows, 'beyla')
    expect(screen.queryByRole('columnheader', { name: 'mTLS' })).not.toBeInTheDocument()
    expect(within(screen.getAllByRole('row')[1]).getAllByRole('cell')).toHaveLength(3)
  })

  it('keeps the column while filtering', async () => {
    const user = userEvent.setup({ delay: null })
    renderTable(istioFlows, 'istio')
    await user.type(screen.getByRole('textbox', { name: 'Filter flows' }), 'queue')
    expect(mtlsCells()).toEqual(['mixed (80 %)'])
  })
})

describe('FlowDetailPanel mTLS row', () => {
  it('shows the mTLS status for an Istio flow', () => {
    render(<FlowDetailPanel flow={istioFlows[2]} />)
    expect(screen.getByText('mTLS: mixed (80 %)')).toBeInTheDocument()
  })

  it('shows nothing about mTLS for a Beyla flow', () => {
    render(<FlowDetailPanel flow={beylaFlows[0]} />)
    expect(screen.queryByText(/mTLS/)).not.toBeInTheDocument()
  })
})

const errorFlows: Flow[] = [
  flow('db', 4096, { protocol: 'tcp', metric: 'bytes', security: 'mutual_tls' }),
  flow('healthy', 50, { security: 'mutual_tls', errorRate: 0, outcomes: { '2xx': 50 } }),
  flow('flaky', 10, { security: 'mutual_tls', errorRate: 0.2, outcomes: { '2xx': 9.8, '5xx': 0.2 } }),
  flow('broken', 4, { security: 'mutual_tls', errorRate: 1, outcomes: { '2xx': 3, grpc_error: 1 } }),
]

const column = (header: string) => {
  const headers = screen.getAllByRole('columnheader').map((th) => th.textContent)
  const index = headers.indexOf(header)
  return screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[index]?.textContent)
}
const targets = () => column('Flow').map((text) => text?.split('/').pop())

describe('FlowsTable error columns', () => {
  it('shows Errors/s and Error % for the Istio source, n/a for TCP flows', () => {
    renderTable(errorFlows, 'istio')
    expect(column('Error %')).toEqual(['n/a', '0 %', '2.0 %', '25.0 %'])
    expect(column('Errors/s')).toEqual(['n/a', '0', '0.20', '1.00'])
  })

  it('has no error columns for the Beyla source', () => {
    renderTable(beylaFlows, 'beyla')
    expect(screen.queryByRole('columnheader', { name: /Error/ })).not.toBeInTheDocument()
  })

  it('sorts the worst error % to the top, then reverses on a second click', async () => {
    const user = userEvent.setup({ delay: null })
    renderTable(errorFlows, 'istio')
    expect(targets()).toEqual(['db', 'healthy', 'flaky', 'broken'])

    await user.click(screen.getByRole('button', { name: 'Error %' }))
    expect(targets()).toEqual(['broken', 'flaky', 'healthy', 'db'])
    expect(screen.getByRole('columnheader', { name: 'Error %' })).toHaveAttribute('aria-sort', 'descending')

    await user.click(screen.getByRole('button', { name: 'Error %' }))
    expect(targets()).toEqual(['healthy', 'flaky', 'broken', 'db'])
    expect(screen.getByRole('columnheader', { name: 'Error %' })).toHaveAttribute('aria-sort', 'ascending')
  })

  it('sorts by errors per second', async () => {
    const user = userEvent.setup({ delay: null })
    renderTable(errorFlows, 'istio')
    await user.click(screen.getByRole('button', { name: 'Errors/s' }))
    expect(targets()).toEqual(['broken', 'flaky', 'healthy', 'db'])
  })

  it('marks rows above the warning and critical thresholds with text, not only color', () => {
    render(
      <FlowsTable
        flows={errorFlows}
        selectedId={null}
        onSelect={vi.fn()}
        source="istio"
        errorThresholds={{ warnPercent: 1, criticalPercent: 5 }}
      />,
    )
    const percent = column('Error %')
    expect(percent).toEqual(['n/a', '0 %', '2.0 %', '25.0 %'])
    expect(screen.getByTitle('25.0 % errors (critical: ≥ 5 %)')).toBeInTheDocument()
    expect(screen.getByTitle('2.0 % errors (warning: ≥ 1 %)')).toBeInTheDocument()
  })
})

describe('FlowDetailPanel errors', () => {
  it('shows the error rate and a breakdown by outcome class for an Istio HTTP flow', () => {
    render(<FlowDetailPanel flow={errorFlows[3]} />)
    expect(screen.getByText('Errors: 1.00/s (25.0 %)')).toBeInTheDocument()
    const rows = within(screen.getByRole('list', { name: 'Responses by outcome' })).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual(['2xx3.0 req/s', 'gRPC error1.0 req/s'])
  })

  it('shows nothing about errors for a TCP or Beyla flow', () => {
    render(<FlowDetailPanel flow={errorFlows[0]} />)
    expect(screen.queryByText(/Errors/)).not.toBeInTheDocument()
  })
})

describe('FlowDetailPanel merged edge errors', () => {
  it('shows the summed error breakdown of a merged edge, with no single query', () => {
    const graph = {
      nodes: ['healthy', 'flaky', 'broken', 'backend'].map((name) => ({
        id: `mesh-backend/${name}`,
        name,
        namespace: 'mesh-backend',
        ownerKind: 'Deployment',
      })),
      edges: errorFlows.slice(1).map((f) => ({ ...f, source: 'web/frontend' })),
    }
    graph.nodes.push({ id: 'web/frontend', name: 'frontend', namespace: 'web', ownerKind: 'Deployment' })
    const [merged] = collapseGraph(graph, new Set(['mesh-backend'])).graph.edges
    render(<FlowDetailPanel flow={merged} />)
    expect(screen.getByText('Errors: 1.20/s (1.9 %)')).toBeInTheDocument()
    const rows = within(screen.getByRole('list', { name: 'Responses by outcome' })).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual(['2xx63 req/s', '5xx0.2 req/s', 'gRPC error1.0 req/s'])
    expect(screen.getByText(/Select one of its flows above/)).toBeInTheDocument()
  })
})
