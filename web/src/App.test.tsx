import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import type { Graph } from './lib/topology'

const REFRESH_MS = 15000
const ALL = '__all__'

const graph: Graph = {
  nodes: [
    { id: 'default/a', name: 'a', namespace: 'default' },
    { id: 'default/b', name: 'b', namespace: 'default' },
  ],
  edges: [{ source: 'default/a', target: 'default/b', rate: 1024, metric: 'bytes', query: '' }],
}

type Reply = Response | Promise<Response>
type TopologyHandler = (params: URLSearchParams) => Reply

const never = () => new Promise<Response>(() => {})
const ok = (body: unknown) => ({ ok: true, json: async () => body }) as Response
const fail = (status: number, body: string) =>
  ({ ok: false, status, statusText: 'Bad Gateway', text: async () => body }) as Response

let topology: TopologyHandler
let namespaces: () => Reply
let fetchMock: ReturnType<typeof vi.fn>

function topologyCalls(filter: (params: URLSearchParams) => boolean = () => true) {
  return fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.startsWith('/api/topology?'))
    .map((url) => new URL(url, 'http://test').searchParams)
    .filter(filter)
}

const graphCalls = () => topologyCalls((params) => params.get('namespace') !== ALL)
const overviewCalls = () => topologyCalls((params) => params.get('namespace') === ALL)

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

beforeEach(() => {
  localStorage.clear()
  // A preset source, so the first graph load is the only one.
  window.history.replaceState(null, '', '/?source=beyla')
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  // Only the polling intervals are faked: layout (ELK) and React still run
  // on real timers and microtasks.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })

  topology = () => ok(graph)
  namespaces = () => ok({ namespaces: ['default'], all: ALL })
  fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    if (url === '/api/config') return Promise.resolve(ok({ refreshIntervalMs: REFRESH_MS, namespaceWarnThreshold: 0 }))
    if (url === '/api/namespaces') return Promise.resolve(namespaces())
    if (url === '/api/protocols') return Promise.resolve(ok({ protocols: ['all'] }))
    if (url === '/api/sources') return Promise.resolve(ok({ sources: ['beyla', 'istio'], default: 'beyla' }))
    if (url.startsWith('/api/timeseries?')) return never()
    if (url.startsWith('/api/topology?')) {
      return Promise.resolve(topology(new URL(url, 'http://test').searchParams))
    }
    return Promise.reject(new Error(`unexpected fetch ${url}`))
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function renderLoadedGraph() {
  const user = userEvent.setup({ delay: null })
  render(<App />)
  await screen.findByText('2 workloads · 1 flows')
  return user
}

function tick() {
  act(() => {
    vi.advanceTimersByTime(REFRESH_MS)
  })
}

describe('App tabs', () => {
  it('stops polling the graph while Overview is showing', async () => {
    const user = await renderLoadedGraph()
    tick()
    await waitFor(() => expect(graphCalls()).toHaveLength(2))

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await screen.findByText('Namespaces')
    const graphPolls = graphCalls().length
    tick()
    tick()

    await waitFor(() => expect(overviewCalls()).toHaveLength(3))
    expect(graphCalls()).toHaveLength(graphPolls)
  })

  it('fully reloads the graph when its scope changed while Overview was showing', async () => {
    const user = await renderLoadedGraph()
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await screen.findByText('Namespaces')

    topology = (params) => (params.get('namespace') === ALL ? ok(graph) : never())
    await user.click(screen.getByRole('button', { name: 'Istio' }))
    await user.click(screen.getByRole('tab', { name: 'Graph' }))

    expect(await screen.findByText('Loading topology…')).toBeInTheDocument()
    expect(graphCalls().at(-1)?.get('source')).toBe('istio')
  })

  it('fully reloads a scope it returns to while another scope is still loading', async () => {
    const user = await renderLoadedGraph()

    topology = () => never()
    await user.click(screen.getByRole('button', { name: 'Istio' }))
    await screen.findByText('Loading topology…')

    topology = () => fail(502, 'prometheus down')
    await user.click(screen.getByRole('button', { name: 'Beyla' }))

    expect(await screen.findByText(/prometheus down/)).toBeInTheDocument()
    expect(screen.queryByText('Loading topology…')).not.toBeInTheDocument()
  })

  it("doesn't keep another scope's error when returning to a loaded scope", async () => {
    const user = await renderLoadedGraph()

    topology = () => fail(502, 'istio exploded')
    await user.click(screen.getByRole('button', { name: 'Istio' }))
    await screen.findByText(/istio exploded/)

    topology = () => never()
    await user.click(screen.getByRole('button', { name: 'Beyla' }))

    expect(await screen.findByText('Loading topology…')).toBeInTheDocument()
    expect(screen.queryByText(/istio exploded/)).not.toBeInTheDocument()
  })

  it("doesn't keep another source's Overview error when returning to a loaded source", async () => {
    const user = await renderLoadedGraph()
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await screen.findByText('Namespaces')

    topology = () => fail(502, 'istio exploded')
    await user.click(screen.getByRole('button', { name: 'Istio' }))
    await screen.findByText(/istio exploded/)

    topology = () => never()
    await user.click(screen.getByRole('button', { name: 'Beyla' }))

    expect(await screen.findByText('Loading cluster overview…')).toBeInTheDocument()
    expect(screen.queryByText(/istio exploded/)).not.toBeInTheDocument()
  })

  it('shows a retryable error on Overview when the namespace list failed to load', async () => {
    namespaces = () => fail(502, '')
    const user = await renderLoadedGraph()
    await user.click(screen.getByRole('tab', { name: 'Overview' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('/api/namespaces')

    namespaces = () => ok({ namespaces: ['default'], all: ALL })
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Namespaces')).toBeInTheDocument()
    expect(overviewCalls()).toHaveLength(1)
  })

  it("doesn't refetch the Overview when the browser tab is hidden, and refreshes when it's shown", async () => {
    const user = await renderLoadedGraph()
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await screen.findByText('Namespaces')

    setVisibility('hidden')
    tick()
    expect(overviewCalls()).toHaveLength(1)

    setVisibility('visible')
    await waitFor(() => expect(overviewCalls()).toHaveLength(2))
  })

  it("pauses graph polling while the browser tab is hidden and refreshes when it's shown", async () => {
    await renderLoadedGraph()

    setVisibility('hidden')
    tick()
    tick()
    expect(graphCalls()).toHaveLength(1)

    setVisibility('visible')
    await waitFor(() => expect(graphCalls()).toHaveLength(2))
    tick()
    await waitFor(() => expect(graphCalls()).toHaveLength(3))
  })
})

// Issue #123: a stale view must not read as live.
describe('App background refresh failures', () => {
  const failing = () => screen.queryByText(/Refresh failing · showing data from \d{1,2}:\d{2}/)

  it('warns after two consecutive failed graph refreshes, not after one', async () => {
    await renderLoadedGraph()
    topology = () => fail(502, 'prometheus unreachable')

    tick()
    await waitFor(() => expect(graphCalls()).toHaveLength(2))
    expect(failing()).toBeNull()
    expect(screen.getByText(/Updated/)).toBeInTheDocument()

    tick()
    await waitFor(() => expect(failing()).toBeInTheDocument())
    expect(screen.queryByText(/Updated/)).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Refresh failing')
  })

  async function renderFailingGraph() {
    const user = await renderLoadedGraph()
    topology = () => fail(502, 'prometheus unreachable')
    tick()
    tick()
    await waitFor(() => expect(failing()).toBeInTheDocument())
    return user
  }

  it('clears the warning on the next successful refresh', async () => {
    await renderFailingGraph()
    topology = () => ok(graph)

    tick()
    await waitFor(() => expect(failing()).toBeNull())
    expect(screen.getByText(/Updated/)).toBeInTheDocument()
  })

  it('retries at once from the warning and clears it when the retry succeeds', async () => {
    const user = await renderFailingGraph()
    const before = graphCalls().length
    topology = () => ok(graph)

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(graphCalls()).toHaveLength(before + 1))
    await waitFor(() => expect(failing()).toBeNull())
  })

  it('keeps warning when the retry fails too', async () => {
    const user = await renderFailingGraph()
    const before = graphCalls().length

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(graphCalls()).toHaveLength(before + 1))
    expect(failing()).toBeInTheDocument()
  })

  it('warns on Overview after two failed refreshes and retries from there', async () => {
    const user = await renderLoadedGraph()
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await screen.findByText('Namespaces')
    topology = () => fail(502, 'prometheus unreachable')

    tick()
    await waitFor(() => expect(overviewCalls()).toHaveLength(2))
    expect(failing()).toBeNull()
    tick()
    await waitFor(() => expect(failing()).toBeInTheDocument())

    topology = () => ok(graph)
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(overviewCalls()).toHaveLength(4))
    await waitFor(() => expect(failing()).toBeNull())
    expect(screen.getByText('Namespaces')).toBeInTheDocument()
  })

  it('starts counting again for a new scope', async () => {
    const user = await renderLoadedGraph()
    topology = () => fail(502, 'prometheus unreachable')
    tick()
    await waitFor(() => expect(graphCalls()).toHaveLength(2))

    topology = () => ok(graph)
    await user.click(screen.getByRole('button', { name: 'Istio' }))
    await screen.findByText('2 workloads · 1 flows')
    await waitFor(() => expect(graphCalls().at(-1)?.get('source')).toBe('istio'))

    topology = () => fail(502, 'prometheus unreachable')
    const before = graphCalls().length
    tick()
    await waitFor(() => expect(graphCalls()).toHaveLength(before + 1))
    expect(failing()).toBeNull()
  })

  it("doesn't count a failure from a refresh that outlived its scope", async () => {
    const user = await renderLoadedGraph()
    let failStale: () => void = () => {}
    topology = (params) =>
      params.get('source') === 'beyla'
        ? new Promise((resolve) => (failStale = () => resolve(fail(502, 'prometheus unreachable'))))
        : ok(graph)
    // Resume refreshes at once, outside the polling loop's cancellation.
    await user.click(screen.getByRole('button', { name: 'Pause' }))
    await user.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(graphCalls().at(-1)?.get('source')).toBe('beyla'))

    await user.click(screen.getByRole('button', { name: 'Istio' }))
    await waitFor(() => expect(graphCalls().at(-1)?.get('source')).toBe('istio'))
    await screen.findByText('2 workloads · 1 flows')
    act(() => failStale())

    topology = () => fail(502, 'prometheus unreachable')
    const before = graphCalls().length
    tick()
    await waitFor(() => expect(graphCalls()).toHaveLength(before + 1))
    expect(failing()).toBeNull()
  })

  async function renderOverview() {
    const user = await renderLoadedGraph()
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await screen.findByText('Namespaces')
    return user
  }

  it("pausing Overview neither fetches nor moves the failure count", async () => {
    const user = await renderOverview()
    topology = () => fail(502, 'prometheus unreachable')
    tick()
    await waitFor(() => expect(overviewCalls()).toHaveLength(2))

    await user.click(screen.getByRole('button', { name: 'Pause' }))
    await screen.findByRole('button', { name: 'Resume' })
    expect(overviewCalls()).toHaveLength(2)
    expect(failing()).toBeNull()
  })

  it('keeps the warning while paused, says so, and clears it when resume succeeds', async () => {
    const user = await renderFailingGraph()

    await user.click(screen.getByRole('button', { name: 'Pause' }))
    expect(failing()).toHaveTextContent(/· paused$/)

    topology = () => ok(graph)
    await user.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(failing()).toBeNull())
    expect(screen.getByText(/Updated/)).toBeInTheDocument()
  })

  it("keeps each tab's failures to itself", async () => {
    const user = await renderLoadedGraph()
    topology = (params) => (params.get('namespace') === ALL ? ok(graph) : fail(502, 'prometheus unreachable'))
    tick()
    tick()
    await waitFor(() => expect(failing()).toBeInTheDocument())

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await screen.findByText('Namespaces')
    expect(failing()).toBeNull()
  })

  const refreshRegion = () => screen.getByRole('status', { name: 'Refresh status' })

  it('has the refresh live region in place before any data arrives', async () => {
    topology = never
    render(<App />)
    await screen.findByText('Loading topology…')
    expect(refreshRegion()).toBeEmptyDOMElement()
  })

  it('announces when a failing refresh recovers', async () => {
    await renderFailingGraph()
    topology = () => ok(graph)

    tick()
    await waitFor(() => expect(refreshRegion()).toHaveTextContent('Refresh recovered'))
  })

  it('holds Retry while a graph retry is in flight', async () => {
    const user = await renderFailingGraph()
    const before = graphCalls().length
    let settle: () => void = () => {}
    topology = () => new Promise((resolve) => (settle = () => resolve(fail(502, 'prometheus unreachable'))))

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(graphCalls()).toHaveLength(before + 1)

    act(() => settle())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled())
  })

  it('holds Retry while an Overview retry is in flight', async () => {
    const user = await renderOverview()
    topology = () => fail(502, 'prometheus unreachable')
    tick()
    tick()
    await waitFor(() => expect(failing()).toBeInTheDocument())
    const before = overviewCalls().length
    let settle: () => void = () => {}
    topology = () => new Promise((resolve) => (settle = () => resolve(fail(502, 'prometheus unreachable'))))

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(overviewCalls()).toHaveLength(before + 1))
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled()

    act(() => settle())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled())
  })
})
