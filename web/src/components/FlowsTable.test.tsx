import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flowId, type Flow } from '../lib/topology'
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

describe('FlowsTable keyboard', () => {
  const flowButton = (target: string) => screen.getByRole('button', { name: new RegExp(`/${target}$`) })

  it('is one Tab stop, and arrow keys, Home and End move between rows', async () => {
    const user = userEvent.setup({ delay: null })
    renderTable(istioFlows, 'beyla')
    await user.click(screen.getByRole('textbox', { name: 'Filter flows' }))
    await user.tab()
    expect(flowButton('db')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(flowButton('db')).toHaveFocus()
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(flowButton('queue')).toHaveFocus()
    await user.keyboard('{End}')
    expect(flowButton('legacy')).toHaveFocus()
    await user.keyboard('{Home}')
    expect(flowButton('db')).toHaveFocus()
    await user.tab()
    expect(document.body).toHaveFocus()
  })

  it.each(['{Enter}', ' '])('selects the focused flow once with %j', async (key) => {
    const user = userEvent.setup({ delay: null })
    const onSelect = vi.fn()
    render(<FlowsTable flows={istioFlows} selectedId={null} onSelect={onSelect} />)
    flowButton('cache').focus()
    await user.keyboard(key)
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(flowId(istioFlows[1]))
  })

  it('starts at the selected flow, and says it is pressed', async () => {
    const user = userEvent.setup({ delay: null })
    render(<FlowsTable flows={istioFlows} selectedId={flowId(istioFlows[2])} onSelect={vi.fn()} />)
    await user.tab()
    await user.tab()
    expect(flowButton('queue')).toHaveFocus()
    expect(flowButton('queue')).toHaveAttribute('aria-pressed', 'true')
  })
})

// jsdom has no layout: this gives the panel a 280px view of 28px rows.
describe('FlowsTable with many flows', () => {
  const ROW = 28
  const VIEW = 280
  let view = VIEW
  const many = Array.from({ length: 1000 }, (_, i) => flow(`svc-${String(i).padStart(4, '0')}`, 1000 - i))
  const idOf = (i: number) => flowId(many[i])
  const rows = () => screen.getAllByRole('row').slice(1)
  const shown = () => rows().map((row) => Number(row.getAttribute('aria-rowindex')) - 2)

  function renderPanel(selectedId: string | null = null) {
    const onSelect = vi.fn()
    const table = (selected: string | null) => (
      <div data-testid="panel" style={{ overflowY: 'auto' }}>
        <FlowsTable flows={many} selectedId={selected} onSelect={onSelect} />
      </div>
    )
    const panelOf = () => screen.getByTestId('panel')
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => view)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'panel' ? many.length * ROW : VIEW
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const row = Number(this.getAttribute('aria-rowindex') ?? 2) - 2
      const top = ['TBODY', 'TR'].includes(this.tagName) ? row * ROW - panelOf().scrollTop : 0
      return { top, bottom: top + (this.tagName === 'TR' ? ROW : 0) } as DOMRect
    })
    const { rerender } = render(table(selectedId))
    return { onSelect, panel: panelOf(), select: (id: string) => rerender(table(id)) }
  }

  function scrollTo(panel: HTMLElement, row: number) {
    panel.scrollTop = row * ROW
    fireEvent.scroll(panel)
  }

  afterEach(() => {
    view = VIEW
    vi.restoreAllMocks()
  })

  it('mounts only the rows near the view, and follows a scroll', () => {
    const { panel } = renderPanel()
    expect(rows().length).toBeLessThan(60)
    expect(shown()[0]).toBe(0)

    scrollTo(panel, 500)
    expect(rows().length).toBeLessThan(60)
    expect(shown()).toEqual(expect.arrayContaining([500, 505, 510]))
    expect(screen.getByText('mesh-backend/backend → mesh-backend/svc-0505')).toBeInTheDocument()
  })

  // Not fireEvent, which waits for React: the browser paints right after the
  // event, so the rows have to be there by the time it returns.
  it('has the new rows before the frame of a fast scroll is painted', () => {
    const { panel } = renderPanel()
    panel.scrollTop = 500 * ROW
    panel.dispatchEvent(new Event('scroll'))
    expect(shown()).toEqual(expect.arrayContaining([500, 505, 510]))
  })

  it('mounts more rows when the window grows', () => {
    const { panel } = renderPanel()
    scrollTo(panel, 500)
    expect(shown()).not.toContain(560)

    view = 60 * ROW
    fireEvent.resize(window)
    expect(shown()).toEqual(expect.arrayContaining([500, 530, 560]))
  })

  it('tells assistive tech the full size and each row’s place in it', () => {
    const { panel } = renderPanel()
    scrollTo(panel, 990)
    expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '1001')
    expect(rows().at(-1)).toHaveAttribute('aria-rowindex', '1001')
    expect(rows().at(-1)).toHaveTextContent('svc-0999')
  })

  it('filters across every flow, not just the mounted ones', async () => {
    const user = userEvent.setup({ delay: null })
    renderPanel()
    await user.type(screen.getByRole('textbox', { name: 'Filter flows' }), 'svc-0987')
    expect(rows()).toHaveLength(1)
    expect(screen.getByRole('table')).toHaveAttribute('aria-rowcount', '2')
  })

  it('moves keyboard focus to rows that were not mounted', async () => {
    const user = userEvent.setup({ delay: null })
    renderPanel()
    screen.getByRole('button', { name: /svc-0000/ }).focus()
    await user.keyboard('{End}')
    expect(screen.getByRole('button', { name: /svc-0999/ })).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('button', { name: /svc-0998/ })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(screen.getByRole('button', { name: /svc-0000/ })).toHaveFocus()
  })

  it('keeps a Tab stop when the focused row scrolls away', () => {
    const { panel } = renderPanel()
    screen.getByRole('button', { name: /svc-0000/ }).focus()
    scrollTo(panel, 500)
    const stops = screen.getAllByRole('button').filter((button) => button.tabIndex === 0)
    expect(stops).toHaveLength(1)
  })

  it('scrolls to a flow selected elsewhere, and leaves a visible one where it is', () => {
    const { panel, select } = renderPanel()
    select(idOf(3))
    expect(panel.scrollTop).toBe(0)

    select(idOf(700))
    expect(shown()).toContain(700)
    expect(screen.getByRole('row', { selected: true })).toHaveTextContent('svc-0700')
  })
})
