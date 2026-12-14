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

// Testing Library's waitFor polls on setInterval, which these tests fake, so
// it only re-checks on DOM changes. Conditions that never touch the DOM
// (fetch counts, logged failures) poll on the real setTimeout instead.
async function until(check: () => void, timeout = 2000) {
  const deadline = Date.now() + timeout
  for (;;) {
    try {
      check()
      return
    } catch (err) {
      if (Date.now() > deadline) throw err
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  }
}

// Issue #123: a stale view must not read as live.
describe('App background refresh failures', () => {
  const failing = () => screen.queryByText(/Refresh failing · showing data from \d{1,2}:\d{2}/)
  // Every failed background refresh logs once; waiting on that (not on the
  // fetch call, which is synchronous) means the failure has been handled
  // before a "no warning" assertion runs.
  const refreshFailuresLogged = () =>
    vi.mocked(console.error).mock.calls.filter(([message]) => /^background .* refresh failed$/.test(String(message)))
      .length
  const failedRefreshes = (n: number) => until(() => expect(refreshFailuresLogged()).toBe(n))
  const refreshRegion = () => screen.getByRole('status', { name: 'Refresh status' })
  const retryButton = () => screen.getByRole('button', { name: 'Retry' })

  it('warns after two consecutive failed graph refreshes, not after one', async () => {
    await renderLoadedGraph()
    topology = () => fail(502, 'prometheus unreachable')

    tick()
    await failedRefreshes(1)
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
    await until(() => expect(graphCalls()).toHaveLength(before + 1))
    await waitFor(() => expect(failing()).toBeNull())
  })

  it('keeps warning when the retry fails too', async () => {
    const user = await renderFailingGraph()
    const before = graphCalls().length

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await until(() => expect(graphCalls()).toHaveLength(before + 1))
    await failedRefreshes(3)
    expect(failing()).toBeInTheDocument()
  })

  it('warns on Overview after two failed refreshes and retries from there', async () => {
    const user = await renderLoadedGraph()
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await screen.findByText('Namespaces')
    topology = () => fail(502, 'prometheus unreachable')

    tick()
    await failedRefreshes(1)
    expect(failing()).toBeNull()
    tick()
    await waitFor(() => expect(failing()).toBeInTheDocument())

    topology = () => ok(graph)
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await until(() => expect(overviewCalls()).toHaveLength(4))
    await waitFor(() => expect(failing()).toBeNull())
    expect(screen.getByText('Namespaces')).toBeInTheDocument()
  })

  it('starts counting again for a new scope', async () => {
    const user = await renderLoadedGraph()
    topology = () => fail(502, 'prometheus unreachable')
    tick()
    await failedRefreshes(1)

    topology = () => ok(graph)
    await user.click(screen.getByRole('button', { name: 'Istio' }))
    await screen.findByText('2 workloads · 1 flows')
    await until(() => expect(graphCalls().at(-1)?.get('source')).toBe('istio'))

    topology = () => fail(502, 'prometheus unreachable')
    tick()
    await failedRefreshes(2)
    expect(failing()).toBeNull()
    tick()
    await waitFor(() => expect(failing()).toBeInTheDocument())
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
    await until(() => expect(graphCalls().at(-1)?.get('source')).toBe('beyla'))

    await user.click(screen.getByRole('button', { name: 'Istio' }))
    await until(() => expect(graphCalls().at(-1)?.get('source')).toBe('istio'))
    await screen.findByText('2 workloads · 1 flows')
    act(() => failStale())
    await failedRefreshes(1)

    topology = () => fail(502, 'prometheus unreachable')
    tick()
    await failedRefreshes(2)
    expect(failing()).toBeNull()
    tick()
    await waitFor(() => expect(failing()).toBeInTheDocument())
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
    await failedRefreshes(1)

    await user.click(screen.getByRole('button', { name: 'Pause' }))
    await screen.findByRole('button', { name: 'Resume' })
    expect(overviewCalls()).toHaveLength(2)

    // The count held at one: the failure on Resume is the second.
    await user.click(screen.getByRole('button', { name: 'Resume' }))
    await failedRefreshes(2)
    await waitFor(() => expect(failing()).toBeInTheDocument())
  })

  it('keeps the warning while paused, says so, and clears it when resume succeeds', async () => {
    const user = await renderFailingGraph()

    await user.click(screen.getByRole('button', { name: 'Pause' }))
    // Shown, but hidden from the live region so Pause doesn't re-announce it.
    expect(screen.getByText('· paused')).toHaveAttribute('aria-hidden', 'true')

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
    await until(() => expect(overviewCalls()).toHaveLength(1))
    await waitFor(() => expect(screen.getByText(/Updated/)).toBeInTheDocument())
    expect(failing()).toBeNull()
  })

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

    await user.click(retryButton())
    // Held but still focusable, so keyboard focus isn't dropped.
    expect(retryButton()).toHaveAttribute('aria-disabled', 'true')
    expect(retryButton()).toHaveFocus()
    await user.click(retryButton())
    expect(graphCalls()).toHaveLength(before + 1)

    act(() => settle())
    await waitFor(() => expect(retryButton()).not.toHaveAttribute('aria-disabled', 'true'))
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
    await until(() => expect(overviewCalls()).toHaveLength(before + 1))
    expect(retryButton()).toHaveAttribute('aria-disabled', 'true')
    await user.click(retryButton())
    expect(overviewCalls()).toHaveLength(before + 1)

    act(() => settle())
    await waitFor(() => expect(retryButton()).not.toHaveAttribute('aria-disabled', 'true'))
  })

  it("doesn't announce a recovery when switching away from a failing tab", async () => {
    const user = await renderOverview()
    topology = (params) => (params.get('namespace') === ALL ? fail(502, 'prometheus unreachable') : ok(graph))
    tick()
    tick()
    await waitFor(() => expect(failing()).toBeInTheDocument())

    await user.click(screen.getByRole('tab', { name: 'Graph' }))
    await waitFor(() => expect(failing()).toBeNull())
    expect(refreshRegion()).not.toHaveTextContent('Refresh recovered')
  })

  it("doesn't announce a recovery when a new scope resets the count", async () => {
    const user = await renderFailingGraph()
    topology = () => ok(graph)

    await user.click(screen.getByRole('button', { name: 'Istio' }))
    await until(() => expect(graphCalls().at(-1)?.get('source')).toBe('istio'))
    await screen.findByText('2 workloads · 1 flows')
    expect(failing()).toBeNull()
    expect(refreshRegion()).not.toHaveTextContent('Refresh recovered')
  })

  async function renderFailingOverview() {
    const user = await renderOverview()
    topology = () => fail(502, 'prometheus unreachable')
    tick()
    tick()
    await waitFor(() => expect(failing()).toBeInTheDocument())
    return user
  }

  it('frees Retry when pausing cancels an Overview retry in flight', async () => {
    const user = await renderFailingOverview()
    const before = overviewCalls().length
    topology = never

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await until(() => expect(overviewCalls()).toHaveLength(before + 1))
    await user.click(screen.getByRole('button', { name: 'Pause' }))

    await waitFor(() => expect(retryButton()).not.toHaveAttribute('aria-disabled', 'true'))
    expect(failing()).toBeInTheDocument()
  })

  it("doesn't refetch a paused Overview when the browser tab is shown again", async () => {
    const user = await renderOverview()
    await user.click(screen.getByRole('button', { name: 'Pause' }))
    const before = overviewCalls().length

    setVisibility('hidden')
    setVisibility('visible')
    await screen.findByRole('button', { name: 'Resume' })
    expect(overviewCalls()).toHaveLength(before)
  })

  it("doesn't refetch a loaded tab when returning to it while paused", async () => {
    const user = await renderOverview()
    await user.click(screen.getByRole('tab', { name: 'Graph' }))
    await until(() => expect(graphCalls()).toHaveLength(2))
    await user.click(screen.getByRole('button', { name: 'Pause' }))
    const graphBefore = graphCalls().length
    const overviewBefore = overviewCalls().length

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await screen.findByText('Namespaces')
    await user.click(screen.getByRole('tab', { name: 'Graph' }))
    await screen.findByText('2 workloads · 1 flows')
    expect(overviewCalls()).toHaveLength(overviewBefore)
    expect(graphCalls()).toHaveLength(graphBefore)
  })

  it('hands focus to Pause when a successful Retry removes the button', async () => {
    const user = await renderFailingGraph()
    topology = () => ok(graph)

    await user.click(retryButton())
    await waitFor(() => expect(failing()).toBeNull())
    expect(screen.getByRole('button', { name: 'Pause' })).toHaveFocus()
  })

  it("leaves focus alone on recovery when the user had moved off Retry", async () => {
    const user = await renderFailingGraph()

    await user.click(retryButton())
    await failedRefreshes(3)
    expect(retryButton()).toHaveFocus()
    await user.click(document.body)
    expect(retryButton()).not.toHaveFocus()

    topology = () => ok(graph)
    tick()
    await waitFor(() => expect(failing()).toBeNull())
    await until(() => expect(refreshRegion()).toHaveTextContent('Refresh recovered'))
    expect(screen.getByRole('button', { name: 'Pause' })).not.toHaveFocus()
  })
})
