import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
// Loaded up front: FakeWorker imports it on first use, which is slow enough
// to time out the first test's wait for a graph.
import 'elkjs/lib/elk-worker.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import type { Graph } from './lib/topology'
import { loadDisplayOptions, saveDisplayOptions, DEFAULT_DISPLAY_OPTIONS } from './lib/displayOptions'
import { loadFocusDepth, saveFocusDepth } from './lib/focusDepth'
import { positionScopeKey, saveNodePositions } from './lib/nodePositions'
import { CULL_ABOVE_NODES } from './lib/largeGraph'
import { pathVertices } from './lib/edgeRoute'
import { routeEdges, type RouteRequest } from './lib/edgeRouter'
import { FakeRouterWorker, FakeWorker } from './test/fakeWorker'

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
let sources: () => Reply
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
  sources = () => ok({ sources: ['beyla', 'istio'], default: 'beyla' })
  fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input)
    if (url === '/api/config') return Promise.resolve(ok({ refreshIntervalMs: REFRESH_MS, namespaceWarnThreshold: 0 }))
    if (url === '/api/namespaces') return Promise.resolve(namespaces())
    if (url === '/api/protocols') return Promise.resolve(ok({ protocols: ['all'] }))
    if (url === '/api/sources') return Promise.resolve(sources())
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
  // Unmount while the stubs exist: a graph drawn just now still has effects to run.
  cleanup()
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
    expect(refreshRegion()).toHaveTextContent('Refresh failing')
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

// Issue #124: the URL carries the view.
describe('App deep links', () => {
  const A_TO_B = 'flow=default/a,default/b'
  const at = (search: string) => window.history.replaceState(null, '', `/${search}`)
  const url = () => window.location.search
  const notice = () => screen.queryByText(/^Linked .* not found in this graph$/)
  const openWorkload = (name: string) => screen.findByRole('heading', { level: 2, name })
  const flowDetail = () => document.querySelector('.flow-detail')
  const flowRow = () => screen.getByRole('row', { name: /default\/a/ })

  // jsdom applies Back and Forward asynchronously, like a browser.
  async function go(delta: number) {
    await act(async () => {
      const done = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }))
      window.history.go(delta)
      await done
    })
  }

  beforeEach(() => {
    namespaces = () => ok({ namespaces: ['default', 'shop'], all: ALL })
  })

  it('restores the whole view from a link, without saving it as preferences', async () => {
    const link = `?source=istio&workload=default/a&${A_TO_B}&focus=2,all&problems=1&issues=erroring`
    at(link)
    render(<App />)

    await openWorkload('a')
    expect(screen.getByRole('button', { name: 'Istio' })).toHaveAttribute('aria-pressed', 'true')
    const depth = (name: string) => within(screen.getByRole('group', { name })).getByRole('button', { pressed: true })
    expect(depth('Caller depth')).toHaveTextContent('2 hops')
    expect(depth('Dependency depth')).toHaveTextContent('All')
    expect(flowDetail()).toHaveTextContent('default/a → default/b')
    expect(url()).toBe(link)
    expect(notice()).toBeNull()
    expect(loadFocusDepth()).toEqual({ upstream: 1, downstream: 1 })
    expect(loadDisplayOptions().problemsOnly).toBe(false)
  })

  it("restores a selection when the source comes from the backend's default", async () => {
    at('?workload=default/a')
    let answer = (_reply: Response) => {}
    sources = () => new Promise((resolve) => (answer = resolve))
    render(<App />)

    await act(async () => answer(ok({ sources: ['beyla', 'istio'], default: 'beyla' })))
    await openWorkload('a')
    expect(graphCalls().map((params) => params.get('source'))).toEqual(['beyla'])
    expect(url()).toBe('?workload=default/a')
  })

  it("shows a link's defaults rather than the viewer's saved preferences", async () => {
    saveFocusDepth({ upstream: 'all', downstream: 'all' })
    saveDisplayOptions({ ...DEFAULT_DISPLAY_OPTIONS, problemsOnly: true })
    at('?workload=default/a')
    render(<App />)

    await openWorkload('a')
    expect(url()).toBe('?workload=default/a')
  })

  it('applies saved preferences when the URL describes no view', async () => {
    saveDisplayOptions({ ...DEFAULT_DISPLAY_OPTIONS, problemsOnly: true })
    at('?fixture=small')
    await renderLoadedGraph()
    expect(url()).toBe('?fixture=small&problems=1')
  })

  it('reproduces the view on reload even when saved preferences differ from it', async () => {
    saveDisplayOptions({ ...DEFAULT_DISPLAY_OPTIONS, problemsOnly: true })
    at('?namespace=default')
    await renderLoadedGraph()
    expect(url()).toBe('?namespace=default')

    cleanup()
    await renderLoadedGraph()
    expect(url()).toBe('?namespace=default')
  })

  it('reproduces the view on reload after deselecting what a link selected', async () => {
    saveDisplayOptions({ ...DEFAULT_DISPLAY_OPTIONS, problemsOnly: true })
    at('?fixture=small&workload=default/a')
    const user = userEvent.setup({ delay: null })
    render(<App />)
    await openWorkload('a')
    await user.click(screen.getByRole('button', { name: '← All flows' }))
    expect(url()).toBe('?fixture=small&namespace=default')

    cleanup()
    await renderLoadedGraph()
    expect(url()).toBe('?fixture=small&namespace=default')
  })

  it("keeps a link's problems view out of the preferences when another option changes", async () => {
    at('?problems=1')
    const user = await renderLoadedGraph()
    await user.click(screen.getByRole('button', { name: 'Display' }))
    await user.click(within(screen.getByRole('group', { name: 'Minimap' })).getByRole('button', { name: 'Show' }))
    expect(loadDisplayOptions()).toMatchObject({ minimap: true, problemsOnly: false })
  })

  it('tracks namespace, source and tab in place, keeping ?fixture=', async () => {
    at('?fixture=istio-problems&refreshInterval=15000')
    const user = await renderLoadedGraph()
    const entries = window.history.length

    await user.click(screen.getByLabelText('Namespaces: default'))
    await user.click(screen.getByRole('checkbox', { name: 'shop' }))
    await until(() => expect(url()).toBe('?fixture=istio-problems&refreshInterval=15000&namespace=default,shop'))
    await user.click(screen.getByRole('button', { name: 'Istio' }))
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    expect(url()).toBe(
      '?fixture=istio-problems&refreshInterval=15000&namespace=default,shop&source=istio&tab=overview',
    )
    expect(window.history.length).toBe(entries)
  })

  it('walks selections with Back and Forward without refetching', async () => {
    const user = await renderLoadedGraph()
    const entries = window.history.length
    await user.click(flowRow())
    expect(url()).toBe(`?${A_TO_B}`)
    expect(window.history.length).toBe(entries + 1)
    const calls = graphCalls().length

    await go(-1)
    expect(url()).toBe('')
    expect(screen.getByText(/Select a flow to see/)).toBeInTheDocument()
    await go(1)
    expect(url()).toBe(`?${A_TO_B}`)
    expect(flowDetail()).toHaveTextContent('default/a → default/b')
    expect(window.history.length).toBe(entries + 1)
    expect(graphCalls()).toHaveLength(calls)
  })

  it('restores the scope and the selection when Back crosses a change of source', async () => {
    const user = await renderLoadedGraph()
    await user.click(flowRow())
    await user.click(flowRow())
    const entries = window.history.length
    await user.click(screen.getByRole('button', { name: 'Istio' }))
    await until(() => expect(url()).toBe('?source=istio'))
    await screen.findByText('2 workloads · 1 flows')

    await go(-1)
    await waitFor(() => expect(flowDetail()).toHaveTextContent('default/a → default/b'))
    expect(url()).toBe(`?${A_TO_B}`)
    expect(graphCalls().at(-1)?.get('source')).toBe('beyla')
    expect(window.history.length).toBe(entries)

    await go(1)
    await until(() => expect(graphCalls().at(-1)?.get('source')).toBe('istio'))
    await screen.findByText(/Select a flow to see/)
    expect(url()).toBe('?source=istio')
  })

  it('drops an unknown selection with a notice and no history entry', async () => {
    at('?workload=default/gone&flow=default/a,default/gone,tcp,80')
    const entries = window.history.length
    await renderLoadedGraph()

    await waitFor(() => expect(notice()).toHaveTextContent('Linked workload and flow not found in this graph'))
    expect(notice()?.closest('[role="status"]')).not.toBeNull()
    expect(url()).toBe('')
    expect(window.history.length).toBe(entries)
  })

  it('drops a selection that has gone stale by the time Back returns to it', async () => {
    const user = await renderLoadedGraph()
    await user.click(flowRow())
    await user.click(flowRow())
    await user.click(flowRow())
    const entries = window.history.length
    topology = () => ok({ ...graph, edges: [] })
    tick()
    await screen.findByText('2 workloads · 0 flows')

    // Two back: a pushed entry would drop the ones after it.
    await go(-2)
    expect(notice()).toHaveTextContent('Linked flow not found in this graph')
    expect(url()).toBe('')
    expect(window.history.length).toBe(entries)
  })

  it("doesn't call a selection stale when the first load failed, and restores it on recovery", async () => {
    at('?source=istio&workload=default/a')
    topology = () => fail(502, 'prometheus down')
    render(<App />)
    await screen.findByText(/prometheus down/)
    expect(notice()).toBeNull()
    expect(url()).toBe('?source=istio&workload=default/a')

    topology = () => ok(graph)
    tick()
    await openWorkload('a')
    expect(notice()).toBeNull()
  })

  it("doesn't carry a waiting selection into another scope the user picks", async () => {
    at('?source=istio&workload=default/gone')
    topology = () => fail(502, 'prometheus down')
    const user = userEvent.setup({ delay: null })
    render(<App />)
    await screen.findByText(/prometheus down/)

    topology = () => ok(graph)
    await user.click(screen.getByRole('button', { name: 'Beyla' }))
    await screen.findByText('2 workloads · 1 flows')
    expect(notice()).toBeNull()
    expect(url()).toBe('')
  })

  it('copies a link that names the view even when it is all defaults', async () => {
    at('?fixture=small')
    const user = await renderLoadedGraph()
    await user.click(screen.getByRole('button', { name: 'Copy link' }))
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/?fixture=small&namespace=default`)
  })

  it('copies the current selection', async () => {
    const user = await renderLoadedGraph()
    await user.click(flowRow())
    await user.click(screen.getByRole('button', { name: 'Copy link' }))
    expect(await navigator.clipboard.readText()).toBe(window.location.href)
    expect(window.location.search).toBe(`?${A_TO_B}`)
  })
})

describe('App bringing a linked selection into view (issue #148)', () => {
  const CANVAS = { width: 1000, height: 800 }
  const at = (search: string) => window.history.replaceState(null, '', `/${search}`)
  const view = () => {
    const transform = document.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform
    const [x, y, zoom] = transform.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number)
    return { x, y, zoom }
  }
  const inView = ({ x, y }: { x: number; y: number }) => {
    const { x: panX, y: panY, zoom } = view()
    const left = x * zoom + panX
    const top = y * zoom + panY
    return left >= 0 && left <= CANVAS.width && top >= 0 && top <= CANVAS.height
  }
  const canvas = () => screen.getByRole('main', { name: 'Topology graph' })
  // Gives any move that shouldn't happen the time to happen.
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)))

  // Too far apart for the default fit to show either.
  const A = { x: 0, y: 0 }
  const B = { x: 12000, y: 6000 }
  const farApart = () => saveNodePositions(positionScopeKey('default', 'auto'), { 'default/a': A, 'default/b': B })

  async function back() {
    await act(async () => {
      const done = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }))
      window.history.back()
      await done
    })
  }

  beforeEach(() => {
    // Moves are immediate under reduced motion.
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query.includes('reduced-motion'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    )
    // jsdom runs frames on setInterval, which is faked; fits wait for one.
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => setTimeout(() => run(performance.now()), 0))
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
    // jsdom has no layout: only the canvas gets a size.
    const size = (length: number) =>
      function (this: HTMLElement) {
        return this.classList.contains('react-flow') || this.classList.contains('react-flow__renderer') ? length : 0
      }
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(size(CANVAS.width))
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(size(CANVAS.height))
  })

  // Drops the entries Back left ahead, which the next test would count.
  afterEach(() => window.history.pushState(null, '', '/'))

  it('centres on a linked workload the default fit leaves out', async () => {
    farApart()
    at('?source=beyla&workload=default/b')
    await renderLoadedGraph()
    await until(() => expect(inView(B)).toBe(true))
    expect(view().zoom).toBe(1)
    expect(inView(A)).toBe(false)
  })

  it('fits both ends of a linked flow', async () => {
    farApart()
    at('?source=beyla&flow=default/a,default/b')
    await renderLoadedGraph()
    await until(() => expect([inView(A), inView(B)]).toEqual([true, true]))
  })

  it('keeps the default fit when the linked selection is in it', async () => {
    await renderLoadedGraph()
    await settle()
    const defaultFit = view()

    cleanup()
    at('?source=beyla&workload=default/b&flow=default/a,default/b')
    await renderLoadedGraph()
    await settle()
    expect(view()).toEqual(defaultFit)
  })

  it('leaves the view to the user from then on, refreshes included', async () => {
    farApart()
    at('?source=beyla&workload=default/b')
    const user = await renderLoadedGraph()
    await until(() => expect(inView(B)).toBe(true))

    act(() => canvas().focus())
    await user.keyboard('{ArrowRight>20/}')
    const panned = view()
    expect(inView(B)).toBe(false)
    topology = () => ok({ ...graph, edges: [] })
    tick()
    await screen.findByText('2 workloads · 0 flows')
    await settle()
    expect(view()).toEqual(panned)
  })

  it('Back moves only when the selection it restores is out of view', async () => {
    farApart()
    at('?source=beyla&workload=default/b')
    const user = await renderLoadedGraph()
    await until(() => expect(inView(B)).toBe(true))
    act(() => canvas().focus())

    await user.keyboard('{Escape}{ArrowRight}')
    const nudged = view()
    await back()
    await settle()
    expect(view()).toEqual(nudged)

    await user.keyboard('{Escape}{ArrowRight>20/}')
    expect(inView(B)).toBe(false)
    await back()
    await until(() => expect(inView(B)).toBe(true))
  })

  it('finds a workload that is not in the DOM', async () => {
    const nodes = Array.from({ length: CULL_ABOVE_NODES + 1 }, (_, i) => ({
      id: `default/w${i}`,
      name: `w${i}`,
      namespace: 'default',
    }))
    topology = () => ok({ nodes, edges: [] })
    const positions = Object.fromEntries(nodes.map(({ id }, i) => [id, { x: i * 400, y: 0 }]))
    saveNodePositions(positionScopeKey('default', 'auto'), positions)
    const last = nodes.at(-1)!
    const drawn = () => document.querySelector(`.react-flow__node[data-id="${last.id}"]`)

    render(<App />)
    await screen.findByText(`${nodes.length} workloads · 0 flows`)
    await settle()
    expect(drawn()).toBeNull()

    cleanup()
    at(`?source=beyla&workload=${last.id}`)
    render(<App />)
    await until(() => expect(drawn()).not.toBeNull())
    expect(inView(positions[last.id])).toBe(true)
  })
})

describe('App flow selection by keyboard (issue #146)', () => {
  const flowDetail = () => document.querySelector('.flow-detail')
  const selectedFlow = () => new URLSearchParams(window.location.search).get('flow')

  async function focusEdge() {
    const user = await renderLoadedGraph()
    const edge = await screen.findByLabelText('Edge from default/a to default/b')
    act(() => edge.focus())
    return { user, edge, entries: window.history.length }
  }

  it.each([
    ['Enter', '{Enter}'],
    ['Space', ' '],
  ])('%s on a focused edge selects its flow, then deselects it, one history entry each', async (_name, key) => {
    const { user, entries } = await focusEdge()
    await user.keyboard(key)
    expect(flowDetail()).toHaveTextContent('default/a → default/b')
    expect(selectedFlow()).toBe('default/a,default/b')
    expect(window.history.length).toBe(entries + 1)

    await user.keyboard(key)
    expect(flowDetail()).toHaveTextContent('Select a flow to see')
    expect(selectedFlow()).toBeNull()
    expect(window.history.length).toBe(entries + 2)
  })

  it('selects once while the key is held down', async () => {
    const { user, entries } = await focusEdge()
    await user.keyboard('{Enter>5/}')
    expect(selectedFlow()).toBe('default/a,default/b')
    expect(window.history.length).toBe(entries + 1)
  })

  it('leaves chords to the browser', async () => {
    const { user } = await focusEdge()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(selectedFlow()).toBeNull()
  })

  it('Escape clears the selection', async () => {
    const { user } = await focusEdge()
    await user.keyboard('{Enter}{Escape}')
    expect(flowDetail()).toHaveTextContent('Select a flow to see')
    expect(selectedFlow()).toBeNull()
  })

  it('still selects with one click', async () => {
    const { user, edge, entries } = await focusEdge()
    await user.click(edge)
    expect(selectedFlow()).toBe('default/a,default/b')
    expect(window.history.length).toBe(entries + 1)
  })

  it('announces what the keys do', async () => {
    const { edge } = await focusEdge()
    expect(edge).toHaveAccessibleDescription(/^Press enter or space to select this flow .*deselect it\. Press escape to clear/)
  })
})

describe('App graph is read-only', () => {
  it.each(['Backspace', 'Delete'])('%s leaves a selected workload on the graph', async (key) => {
    const user = await renderLoadedGraph()
    const nodes = () => [...document.querySelectorAll('.react-flow__node-workload')].map((node) => node.getAttribute('data-id'))
    const before = nodes()
    act(() => document.querySelector<HTMLElement>('.react-flow__node-workload')!.focus())
    await user.keyboard('{Enter}')
    expect(document.querySelector('.react-flow__node-workload.selected')).not.toBeNull()

    await user.keyboard(`{${key}}`)
    expect(nodes()).toEqual(before)
    expect(document.querySelector('.react-flow__node-workload.selected')).not.toBeNull()
  })
})

// Issue #126: layout runs in a worker, so other clicks land while it does.
describe('App layout in flight', () => {
  type Request = { id: number; graph: { id: string; children: { id: string }[] } }
  // While held, layouts wait for release(); each lines its boxes up in a row
  // starting at `x`, so a test can tell which layout is on screen.
  function holdLayouts() {
    const held: { request: Request; answer: (x?: number) => void }[] = []
    vi.spyOn(FakeWorker.prototype, 'postMessage').mockImplementation(function (this: FakeWorker, message) {
      const request = message as Request
      held.push({
        request,
        answer: (x = 0) => {
          const children = request.graph.children.map((child, i) => ({ ...child, x: x + i * 400, y: 0 }))
          this.onmessage?.({ data: { id: request.id, data: { ...request.graph, children } } })
        },
      })
    })
    // Answers held layouts, and the ones they lead to, until none is left.
    const release = async (x?: number) => {
      while (held.length > 0) {
        await act(async () => {
          held.splice(0).forEach(({ answer }) => answer(x))
          await new Promise((resolve) => setTimeout(resolve, 20))
        })
      }
    }
    return { held, release }
  }

  const twoNamespaces = (rate: number): Graph => ({
    nodes: [
      { id: 'data/c', name: 'c', namespace: 'data' },
      { id: 'data/d', name: 'd', namespace: 'data' },
      { id: 'shop/a', name: 'a', namespace: 'shop' },
    ],
    edges: [{ source: 'shop/a', target: 'data/c', rate, metric: 'bytes', query: '' }],
  })
  const rate = () => screen.getAllByRole('row').at(-1)?.textContent
  const boxAt = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)?.style.transform
  const savedPositions = () =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith('kubelynx.nodePositions.'))
      .map((key) => localStorage.getItem(key))

  it('recovers from a failed first load, and Rearrange works on the recovered graph', async () => {
    topology = () => fail(502, 'prometheus down')
    const user = userEvent.setup({ delay: null })
    render(<App />)
    await screen.findByText(/prometheus down/)

    topology = () => ok(twoNamespaces(100))
    tick()
    await screen.findByText('3 workloads · 1 flows')

    const { held, release } = holdLayouts()
    const before = boxAt('data/d')
    await user.click(screen.getByRole('button', { name: 'Rearrange' }))
    await waitFor(() => expect(held.length).toBeGreaterThan(0))
    await release(1000)
    expect(boxAt('data/d')).not.toBe(before)
  })

  // By label: jsdom measures nothing, so React Flow may keep nodes invisible,
  // and roles skip those.
  const collapse = (user: ReturnType<typeof userEvent.setup>, namespace: string) =>
    user.click(screen.getByLabelText(`Collapse namespace ${namespace}`))

  async function renderTwoNamespaces() {
    topology = () => ok(twoNamespaces(1024))
    const user = userEvent.setup({ delay: null })
    render(<App />)
    await screen.findByText('3 workloads · 1 flows')
    expect(rate()).toContain('1.0 KB/s')
    return user
  }

  it('drops a Rearrange that finishes after the scope changed', async () => {
    const user = await renderLoadedGraph()
    const saved = savedPositions()
    const { held, release } = holdLayouts()
    await user.click(screen.getByRole('button', { name: 'Rearrange' }))
    await until(() => expect(held).toHaveLength(1))

    topology = never
    await user.click(screen.getByRole('button', { name: 'Istio' }))
    await screen.findByText('Loading topology…')
    await release()

    expect(screen.getByText('Loading topology…')).toBeInTheDocument()
    expect(savedPositions()).toEqual(saved)
  })

  it('keeps the saved positions when a Rearrange fails', async () => {
    const user = await renderLoadedGraph()
    const saved = savedPositions()
    expect(saved).toHaveLength(1)
    vi.spyOn(FakeWorker.prototype, 'postMessage').mockImplementation(function (this: FakeWorker, message) {
      this.onmessage?.({ data: { id: (message as Request).id, error: new Error('no layout') } })
    })
    await user.click(screen.getByRole('button', { name: 'Rearrange' }))
    await until(() => expect(console.error).toHaveBeenCalledWith('layout failed', expect.anything()))
    expect(savedPositions()).toEqual(saved)
  })

  it('keeps both the newer data and the Rearrange when a refresh lands during it', async () => {
    const user = await renderTwoNamespaces()
    const before = boxAt('shop/a')
    const { held, release } = holdLayouts()
    await user.click(screen.getByRole('button', { name: 'Rearrange' }))
    await until(() => expect(held).toHaveLength(1))
    const rearrange = held.splice(0)

    topology = () => ok(twoNamespaces(4096))
    tick()
    await until(() => expect(held).toHaveLength(1))
    await release()
    expect(rate()).toContain('4.0 KB/s')
    expect(boxAt('shop/a')).toBe(before)

    held.push(...rearrange)
    await release(5000)
    expect(rate()).toContain('4.0 KB/s')
    expect(boxAt('shop/a')).toContain('translate(5')
  })

  it('keeps both the newer data and a collapse when a refresh lands during it', async () => {
    const user = await renderTwoNamespaces()
    const { held, release } = holdLayouts()
    await collapse(user, 'data')
    await until(() => expect(held).toHaveLength(1))
    const pending = held.splice(0)

    topology = () => ok(twoNamespaces(4096))
    tick()
    await until(() => expect(held).toHaveLength(1))
    await release()
    expect(rate()).toContain('4.0 KB/s')

    held.push(...pending)
    await release()
    expect(rate()).toContain('4.0 KB/s')
    expect(boxAt('data/*')).toBeDefined()
    expect(boxAt('data/c')).toBeUndefined()
  })

  it('ends on the last collapse when an earlier one finishes after it', async () => {
    const user = await renderTwoNamespaces()
    const { held, release } = holdLayouts()
    await collapse(user, 'data')
    await until(() => expect(held).toHaveLength(1))
    const first = held.splice(0)
    await collapse(user, 'shop')
    await until(() => expect(held).toHaveLength(1))
    await release()
    held.push(...first)
    await release()
    expect(boxAt('data/*')).toBeDefined()
    expect(boxAt('shop/*')).toBeDefined()
  })

  it("doesn't let a refresh from before a Rearrange or collapse undo it", async () => {
    const user = await renderTwoNamespaces()
    const { held, release } = holdLayouts()
    tick()
    await until(() => expect(held).toHaveLength(1))
    const refresh = held.splice(0)
    await user.click(screen.getByRole('button', { name: 'Rearrange' }))
    await until(() => expect(held).toHaveLength(1))
    await release(5000)
    const rearranged = boxAt('shop/a')
    expect(rearranged).toContain('translate(5')

    held.push(...refresh)
    await release()
    expect(boxAt('shop/a')).toBe(rearranged)

    tick()
    await until(() => expect(held).toHaveLength(1))
    const second = held.splice(0)
    await collapse(user, 'data')
    await until(() => expect(held).toHaveLength(1))
    await release()
    held.push(...second)
    await release()
    expect(boxAt('data/*')).toBeDefined()
    expect(boxAt('data/c')).toBeUndefined()
  })

  // jsdom has no layout, so the canvas is the window's size: resizing it
  // makes Rearrange pick another band shape.
  it("doesn't let a refresh planned before a Rearrange bring back the old band shape", async () => {
    const user = await renderTwoNamespaces()
    const shape = () => localStorage.getItem('kubelynx.bandShape.default')
    const before = shape()
    const { held, release } = holdLayouts()
    tick()
    await until(() => expect(held).toHaveLength(1))
    const refresh = held.splice(0)

    const [width, height] = [window.innerWidth, window.innerHeight]
    try {
      Object.assign(window, { innerWidth: 3000, innerHeight: 200 })
      await user.click(screen.getByRole('button', { name: 'Rearrange' }))
      await until(() => expect(held).toHaveLength(1))
      await release()
      const after = shape()
      expect(after).not.toBe(before)

      Object.assign(window, { innerWidth: width, innerHeight: height })
      held.push(...refresh)
      await release()
      expect(shape()).toBe(after)
    } finally {
      Object.assign(window, { innerWidth: width, innerHeight: height })
    }
  })
})

describe('App edges between namespaces (issue #46)', () => {
  const names = ['data/db', 'shop/cart', 'shop/web', 'shop/pay']
  const graphOf = (rate: number, extra: string[] = []): Graph => ({
    nodes: [...names, ...extra].map((id) => ({ id, name: id.split('/')[1], namespace: id.split('/')[0] })),
    edges: [
      { source: 'shop/cart', target: 'data/db', rate, metric: 'bytes', query: '' },
      { source: 'shop/web', target: 'shop/pay', rate, metric: 'bytes', query: '' },
      ...extra.map((id) => ({ source: 'shop/cart', target: id, rate, metric: 'bytes' as const, query: '' })),
    ],
  })
  const CROSS = 'shop/cart->data/db||'
  const pathOf = (id: string) =>
    document.querySelector(`.react-flow__edge[data-id="${id}"] .flow-edge__line`)?.getAttribute('d')
  const OriginalWorker = globalThis.Worker
  let requests: RouteRequest[]
  let answer: (() => Promise<void>) | null

  // The router's worker answers when the test calls answer().
  beforeEach(() => {
    requests = []
    answer = null
    vi.spyOn(FakeRouterWorker.prototype, 'postMessage').mockImplementation(function (this: FakeRouterWorker, message) {
      const request = message as RouteRequest
      requests.push(request)
      answer = () => act(async () => this.onmessage?.({ data: routeEdges(request) }))
    })
    topology = () => ok(graphOf(1))
    // Room to drag in: React Flow pans while the pointer is near the edge.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 800))
  })
  afterEach(() => {
    Object.assign(globalThis, { Worker: OriginalWorker })
    // After a drop, d3-drag swallows clicks until a timeout of 0 ms.
    if (vi.isFakeTimers()) vi.advanceTimersByTime(0)
    vi.useRealTimers()
  })
  const refresh = () => act(() => vi.advanceTimersByTimeAsync(REFRESH_MS))

  async function openGraph() {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(<App />)
    await waitFor(() => expect(requests).toHaveLength(1))
  }

  it('shows the graph with an elbow at once, and the route when it is ready', async () => {
    await openGraph()
    const elbow = pathOf(CROSS)
    const inside = pathOf('shop/web->shop/pay||')
    expect(elbow).toBeTruthy()
    await answer!()
    expect(pathOf(CROSS)).toBeTruthy()
    expect(pathOf(CROSS)).not.toBe(elbow)
    expect(pathOf('shop/web->shop/pay||')).toBe(inside)
  })

  // Chromium leaves dots that have only just appeared on their old path.
  it('gives an edge new traffic dots when its route replaces the elbow', async () => {
    const dotOf = (id: string) => document.querySelector(`.react-flow__edge[data-id="${id}"] .flow-edge__traffic-dot`)
    await openGraph()
    const [routed, inside] = [dotOf(CROSS), dotOf('shop/web->shop/pay||')]
    expect(routed).toBeInTheDocument()
    await answer!()
    expect(dotOf(CROSS)).toBeInTheDocument()
    expect(routed).not.toBeInTheDocument()
    expect(dotOf('shop/web->shop/pay||')).toBe(inside)
  })

  it('moves no line and routes nothing when a refresh only changes rates', async () => {
    await openGraph()
    await answer!()
    const route = pathOf(CROSS)
    topology = () => ok(graphOf(5000))
    await refresh()
    await waitFor(() => expect(screen.getAllByRole('row').at(-1)).toHaveTextContent('4.9 KB/s'))
    expect(pathOf(CROSS)).toBe(route)
    expect(requests).toHaveLength(1)
  })

  it('keeps a known route when a Workload appears, and asks only for the new edge', async () => {
    await openGraph()
    await answer!()
    const route = pathOf(CROSS)
    topology = () => ok(graphOf(1, ['new/one']))
    await refresh()
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1].edges.map(({ id }) => id)).toEqual(['shop/cart->new/one||'])
    await answer!()
    expect(pathOf(CROSS)).toBe(route)
  })

  // jsdom has no layout, so this checks the layering that lets a band's
  // buttons win over an edge's click area (issue #147).
  it("draws a band's buttons in the layer above the edges, and leaves their keys alone", async () => {
    await openGraph()
    const button = screen.getByRole('button', { name: 'Focus namespace shop' })
    expect(button.closest('.react-flow__edgelabel-renderer')).not.toBeNull()
    const viewport = document.querySelector<HTMLElement>('.react-flow__viewport')!
    const before = viewport.style.transform
    expect(fireEvent.keyDown(button, { key: 'ArrowRight' })).toBe(true)
    expect(viewport.style.transform).toBe(before)
  })

  it('routes again after a Rearrange, a collapse and a reload', async () => {
    await openGraph()
    await answer!()
    const user = userEvent.setup({ delay: null })
    await user.click(screen.getByRole('button', { name: 'Rearrange' }))
    await waitFor(() => expect(requests).toHaveLength(2))
    await answer!()
    const route = pathOf(CROSS)

    await user.click(screen.getByRole('button', { name: 'Collapse namespace shop' }))
    await waitFor(() => expect(requests).toHaveLength(3))
    await answer!()
    await user.click(screen.getByRole('button', { name: 'Expand namespace shop' }))
    // Its route was kept meanwhile.
    await waitFor(() => expect(pathOf(CROSS)).toBe(route))

    cleanup()
    render(<App />)
    await waitFor(() => expect(requests).toHaveLength(4))
    expect(pathOf(CROSS)).not.toBe(route)
    await answer!()
    expect(pathOf(CROSS)).toBe(route)
  })

  const INSIDE = 'shop/web->shop/pay||'
  const nodeOf = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!
  const boxAt = (id: string) => nodeOf(id).style.transform
  // d3-drag listens on the event's view, which jsdom takes no value for.
  const mouse = (type: 'mouseDown' | 'mouseMove' | 'mouseUp', on: Element | Document, clientY = 0, clientX = 500) => {
    const event = createEvent[type](on, { clientX, clientY })
    Object.defineProperty(event, 'view', { value: window })
    fireEvent(on, event)
  }
  // A drag starts once the pointer has moved a little, and counts from there.
  function drag(id: string, dy: number, dx = 0) {
    mouse('mouseDown', nodeOf(id), 95)
    for (const y of [100, 110]) mouse('mouseMove', document, y)
    mouse('mouseMove', document, 100 + dy, 500 + dx)
  }
  const drop = () => mouse('mouseUp', document)

  it('draws elbows during a drag and routes on drop, inside a namespace too', async () => {
    await openGraph()
    await answer!()
    const [cross, inside] = [pathOf(CROSS), pathOf(INSIDE)]
    const start = boxAt('shop/web')
    drag('shop/web', 600)
    expect(boxAt('shop/web')).not.toBe(start)
    const elbow = pathOf(INSIDE)
    expect(elbow).not.toBe(inside)
    // A refresh in the middle of it.
    await refresh()
    expect(requests).toHaveLength(1)

    const dragged = boxAt('shop/web')
    drop()
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1].edges.map(({ id }) => id)).toEqual([INSIDE])
    await answer!()
    const route = pathOf(INSIDE)
    expect(route).not.toBe(elbow)
    expect(pathOf(CROSS)).toBe(cross)

    topology = () => ok(graphOf(5000))
    await refresh()
    await waitFor(() => expect(screen.getAllByRole('row').at(-1)).toHaveTextContent('4.9 KB/s'))
    expect(boxAt('shop/web')).toBe(dragged)
    expect(pathOf(INSIDE)).toBe(route)
    expect(requests).toHaveLength(2)

    cleanup()
    render(<App />)
    await waitFor(() => expect(requests).toHaveLength(3))
    expect(boxAt('shop/web')).toBe(dragged)
    expect(requests[2].edges.map(({ id }) => id).sort()).toEqual([CROSS, INSIDE].sort())
    await answer!()
    expect(pathOf(INSIDE)).toBeTruthy()

    const user = userEvent.setup({ delay: null })
    await user.click(screen.getByRole('button', { name: 'Rearrange' }))
    await waitFor(() => expect(pathOf(INSIDE)).toBe(inside))
    await waitFor(() => expect(requests).toHaveLength(4))
    expect(requests[3].edges.map(({ id }) => id)).toEqual([CROSS])
  })

  it('routes nothing for a click or a drag that ends where it began', async () => {
    await openGraph()
    await answer!()
    const start = boxAt('shop/web')
    drag('shop/web', 0)
    drop()
    fireEvent.click(nodeOf('shop/web'))
    await refresh()
    expect(boxAt('shop/web')).toBe(start)
    expect(requests).toHaveLength(1)
  })

  it('routes once arrow keys have moved a Workload, and a refresh keeps it there', async () => {
    await openGraph()
    await answer!()
    fireEvent.click(nodeOf('shop/web'))
    const start = boxAt('shop/web')
    for (let press = 0; press < 5; press++) fireEvent.keyDown(nodeOf('shop/web'), { key: 'ArrowDown', shiftKey: true })
    const moved = boxAt('shop/web')
    expect(moved).not.toBe(start)
    expect(requests).toHaveLength(1)
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1].edges.map(({ id }) => id)).toEqual([INSIDE])
    await answer!()
    await refresh()
    expect(boxAt('shop/web')).toBe(moved)
    expect(requests).toHaveLength(2)
  })

  const saved = () => {
    const key = Object.keys(localStorage).find((name) => name.startsWith('kubelynx.nodePositions.'))!
    return JSON.parse(localStorage.getItem(key)!) as Record<string, { x: number; y: number }>
  }

  const zoom = () => Number(/scale\((.+?)\)/.exec(document.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform)![1])
  // The middle and length of each straight piece of an edge.
  const straights = (id: string) => {
    const points = pathVertices(pathOf(id)!)
    return points.slice(1).map((b, i) => {
      const a = points[i]
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, length: Math.hypot(b.x - a.x, b.y - a.y) }
    })
  }

  // The worker can answer after Rearrange has replaced the graph, but before
  // the effect that tells the routing about it.
  it('ignores the answer to a drop when it arrives as Rearrange shows its graph', async () => {
    await openGraph()
    await answer!()
    const before = [pathOf(CROSS), pathOf(INSIDE)]
    // Onto the other edge, whose own Workloads stay where they are: its
    // detour would still fit after the Rearrange.
    const at = saved()['shop/web']
    const [longest] = straights(CROSS).sort((a, b) => b.length - a.length)
    drag('shop/web', (longest.y - at.y - 31) * zoom(), (longest.x - at.x - 110) * zoom())
    drop()
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1].edges.map(({ id }) => id).sort()).toEqual([CROSS, INSIDE].sort())
    const late = answer!
    const dropped = saved()['shop/web']
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Rearrange' }))
      while (saved()['shop/web'].y === dropped.y) await new Promise((resolve) => setTimeout(resolve, 1))
      await late()
    })
    await waitFor(() => expect(requests).toHaveLength(3))
    expect(pathOf(INSIDE)).toBe(before[1])
    await answer!()
    expect([pathOf(CROSS), pathOf(INSIDE)]).toEqual(before)
    await refresh()
    expect([pathOf(CROSS), pathOf(INSIDE)]).toEqual(before)
  })

  it("gives edges ELK's routes back when arrow keys move a Workload away and back", async () => {
    await openGraph()
    await answer!()
    const before = pathOf(INSIDE)
    fireEvent.click(nodeOf('shop/web'))
    const press = (key: string) => {
      for (let i = 0; i < 4; i++) fireEvent.keyDown(nodeOf('shop/web'), { key, shiftKey: true })
    }
    press('ArrowDown')
    await waitFor(() => expect(requests).toHaveLength(2))
    await answer!()
    await refresh()
    expect(pathOf(INSIDE)).not.toBe(before)
    press('ArrowUp')
    await waitFor(() => expect(pathOf(INSIDE)).toBe(before))
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(requests).toHaveLength(2)
  })

  describe('saving positions (issue #43)', () => {
    const boxes = () =>
      Object.fromEntries(
        [...document.querySelectorAll<HTMLElement>('.react-flow__node-workload')].map((box) => [box.dataset.id, box.style.transform]),
      )
    // With the drop in the same batch as the last move, before it has rendered.
    const dragAndDrop = (id: string, dy: number, handle?: string) => {
      const target = handle ? nodeOf(id).querySelector(handle)! : nodeOf(id)
      mouse('mouseDown', target, 95)
      mouse('mouseMove', document, 100)
      mouse('mouseMove', document, 110)
      act(() => {
        mouse('mouseMove', document, 100 + dy)
        drop()
      })
    }
    async function reload() {
      const known = requests.length
      cleanup()
      render(<App />)
      await waitFor(() => expect(requests.length).toBeGreaterThan(known))
    }

    it('writes nothing during a drag, and the position on drop', async () => {
      await openGraph()
      const write = vi.spyOn(Storage.prototype, 'setItem')
      drag('shop/web', 200)
      mouse('mouseMove', document, 320)
      expect(write).not.toHaveBeenCalled()
      drop()
      expect(write).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['Workload', 'shop/web', undefined, ['shop/web']],
      ['band', 'namespace-band:shop', '.namespace-band__header', ['shop/cart', 'shop/pay', 'shop/web']],
    ])('keeps a dropped %s where it is on a reload before any refresh', async (_, id, handle, members) => {
      await openGraph()
      const start = boxes()
      dragAndDrop(id, 150, handle)
      const dropped = boxes()
      expect(Object.keys(dropped).filter((box) => dropped[box] !== start[box]).sort()).toEqual(members)
      await reload()
      expect(boxes()).toEqual(dropped)
    })

    it("carries a collapsed namespace's hidden Workloads along", async () => {
      await openGraph()
      fireEvent.click(screen.getByRole('button', { name: 'Collapse namespace shop' }))
      await waitFor(() => expect(nodeOf('shop/*')).toBeInTheDocument())
      const before = saved()
      dragAndDrop('shop/*', 150)
      const after = saved()
      const dy = after['shop/*'].y - before['shop/*'].y
      expect(dy).toBeGreaterThan(0)
      for (const id of ['shop/cart', 'shop/pay', 'shop/web']) {
        expect(after[id].x, id).toBeCloseTo(before[id].x)
        expect(after[id].y - before[id].y, id).toBeCloseTo(dy)
      }
      const dropped = boxes()
      await reload()
      expect(boxes()).toEqual(dropped)
    })

    it.each([
      ['Workload', 'shop/web', undefined],
      ['band', 'namespace-band:shop', '.namespace-band__header'],
    ])('saves nothing for a %s that disappeared during the drag', async (_, id, handle) => {
      await openGraph()
      mouse('mouseDown', handle ? nodeOf(id).querySelector(handle)! : nodeOf(id), 95)
      for (const y of [100, 110, 200]) mouse('mouseMove', document, y)
      const { nodes, edges } = graphOf(1)
      const gone = (workload: string) => (handle ? workload.startsWith('shop/') : workload === id)
      topology = () =>
        ok({ nodes: nodes.filter((node) => !gone(node.id)), edges: edges.filter((edge) => !gone(edge.source) && !gone(edge.target)) })
      await refresh()
      await waitFor(() => expect(nodeOf(id)).not.toBeInTheDocument())
      const before = { ...localStorage }
      drop()
      expect({ ...localStorage }).toEqual(before)
    })
  })

  it('stores no route of its own, so dragged positions keep their room', async () => {
    await openGraph()
    await answer!()
    await refresh()
    const saved = Object.keys(localStorage).filter((key) => key.startsWith('kubelynx.edgeRoutes.'))
    expect(saved).toHaveLength(1)
    expect(localStorage.getItem(saved[0])).toContain('shop/web->shop/pay')
    expect(localStorage.getItem(saved[0])).not.toContain('shop/cart->data/db')
  })

  it('keeps the elbows, and no refresh warning, when the worker dies and cannot be started again', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(FakeRouterWorker.prototype.postMessage).mockImplementation(function (this: FakeRouterWorker) {
      setTimeout(() => this.onerror?.({ message: 'out of memory' }))
    })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(<App />)
    await waitFor(() => expect(log).toHaveBeenCalledWith('edge routing failed', new Error('out of memory')))
    const elbow = pathOf(CROSS)
    expect(elbow).toBeTruthy()

    Object.assign(globalThis, {
      Worker: function (url: string | URL) {
        if (String(url).includes('edgeRouter')) throw new Error('blocked by policy')
        return new FakeWorker()
      },
    })
    topology = () => ok(graphOf(1, ['new/one']))
    await refresh()
    await waitFor(() => expect(log).toHaveBeenCalledWith('edge routing failed', new Error('blocked by policy')))
    await refresh()
    expect(graphCalls().length).toBeGreaterThanOrEqual(3)
    expect(log).toHaveBeenCalledTimes(2)
    expect(pathOf(CROSS)).toBe(elbow)
    expect(pathOf('shop/cart->new/one||')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })
})

describe('App on a cluster with only Istio (issue #145)', () => {
  const at = (search: string) => window.history.replaceState(null, '', `/${search}`)
  const url = () => window.location.search
  const istioOnly = () => ok({ sources: ['istio'], default: 'istio' })
  const empty = () => ok({ nodes: [], edges: [] })
  const sourcesAsked = () => new Set(topologyCalls().map((params) => params.get('source')))

  beforeEach(() => {
    at('')
    sources = istioOnly
    namespaces = () => ok({ namespaces: ['mesh'], all: ALL })
    // As the backend: without Beyla, any other source has no flows.
    topology = (params) => (params.get('source') === 'istio' ? ok(graph) : empty())
  })

  it('opens on Istio, and says so in the URL', async () => {
    await renderLoadedGraph()
    expect(sourcesAsked()).toEqual(new Set(['istio']))
    await until(() => expect(url()).toBe('?source=istio'))
  })

  it('shows loading, not an empty state, until the source is known', async () => {
    let answer = (_reply: Response) => {}
    sources = () => new Promise((resolve) => (answer = resolve))
    const user = userEvent.setup({ delay: null })
    render(<App />)
    await screen.findByLabelText('Namespaces: default')
    tick()
    await user.click(screen.getByRole('button', { name: 'Pause' }))
    await user.click(screen.getByRole('button', { name: 'Resume' }))

    expect(screen.getByText('Loading topology…')).toBeInTheDocument()
    expect(topologyCalls()).toHaveLength(0)

    await act(async () => answer(istioOnly()))
    await screen.findByText('2 workloads · 1 flows')
    expect(sourcesAsked()).toEqual(new Set(['istio']))
  })

  it("doesn't override an explicit source", async () => {
    at('?source=beyla')
    render(<App />)
    await screen.findByText('No workload traffic observed in "default" yet.')
    expect(sourcesAsked()).toEqual(new Set(['beyla']))
    expect(url()).toBe('?source=beyla')
  })

  it('offers its namespaces when the default one is empty', async () => {
    topology = (params) => (params.get('namespace')?.split(',').includes('mesh') ? ok(graph) : empty())
    const user = userEvent.setup({ delay: null })
    render(<App />)
    await screen.findByText('No workload traffic observed in "default" yet.')
    expect(screen.queryByText(/No traffic data found/)).not.toBeInTheDocument()

    await user.click(screen.getByLabelText('Namespaces: default'))
    await user.click(screen.getByRole('checkbox', { name: 'mesh' }))
    await screen.findByText('2 workloads · 1 flows')
  })

  it('names both sources when no namespace is known', async () => {
    namespaces = () => ok({ namespaces: [], all: ALL })
    topology = empty
    render(<App />)
    const message = (await screen.findByText('No traffic data found.')).parentElement
    expect(message).toHaveTextContent('Beyla (beyla_network_flow_bytes_total) or Istio (istio_requests_total')
  })

  it("still loads the graph, on the backend's own default, when the sources can't be listed", async () => {
    sources = () => fail(502, '')
    topology = () => ok(graph)
    await renderLoadedGraph()
    expect(sourcesAsked()).toEqual(new Set(['']))
  })

  it("treats an answer without a usable default as one that couldn't be read", async () => {
    sources = () => ok({ sources: ['istio'] })
    topology = () => ok(graph)
    await renderLoadedGraph()
    expect(sourcesAsked()).toEqual(new Set(['']))
    expect(url()).toBe('')
  })

  it('offers the way back from a source without data', async () => {
    at('?source=beyla')
    const user = userEvent.setup({ delay: null })
    render(<App />)
    await screen.findByText('No workload traffic observed in "default" yet.')
    expect(screen.getByRole('button', { name: 'Beyla (no data)' })).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: 'Istio' }))
    await screen.findByText('2 workloads · 1 flows')
    expect(url()).toBe('?source=istio')
    expect(screen.queryByRole('group', { name: 'Metrics source' })).not.toBeInTheDocument()
  })

  describe('while /api/sources hangs', () => {
    let answer: (reply: Response) => void
    let stopWaiting: () => void

    beforeEach(() => {
      sources = () => new Promise((resolve) => (answer = resolve))
      topology = () => ok(graph)
      // Only the app's wait is held back, for the test to end.
      const realSetTimeout = window.setTimeout
      vi.spyOn(window, 'setTimeout').mockImplementation(((run: () => void, ms?: number, ...args: unknown[]) => {
        if (ms !== 5000) return realSetTimeout(run, ms, ...args)
        stopWaiting = () => act(run)
        return 0
      }) as typeof setTimeout)
    })

    async function renderWithoutSources() {
      const user = userEvent.setup({ delay: null })
      render(<App />)
      await screen.findByLabelText('Namespaces: default')
      expect(topologyCalls()).toHaveLength(0)
      stopWaiting()
      await screen.findByText('2 workloads · 1 flows')
      expect(sourcesAsked()).toEqual(new Set(['']))
      return user
    }

    it("loads on the backend's own default, and moves to the right source on a late answer", async () => {
      await renderWithoutSources()
      await act(async () => answer(istioOnly()))
      await until(() => expect(url()).toBe('?source=istio'))
      await screen.findByText('2 workloads · 1 flows')
      expect(topologyCalls().at(-1)?.get('source')).toBe('istio')
    })

    it("keeps a link's selection for the late answer", async () => {
      at('?workload=default/a')
      topology = (params) => (params.get('source') === 'istio' ? ok(graph) : empty())
      render(<App />)
      await screen.findByLabelText('Namespaces: default')
      stopWaiting()
      await screen.findByText('No workload traffic observed in "default" yet.')
      expect(url()).toBe('?workload=default/a')

      await act(async () => answer(istioOnly()))
      await screen.findByRole('heading', { level: 2, name: 'a' })
      expect(screen.queryByText(/not found in this graph/)).not.toBeInTheDocument()
    })

    it("doesn't let a late answer override a source chosen meanwhile", async () => {
      await renderWithoutSources()
      // The switch isn't there without sources; Back and Forward are.
      at('?source=beyla')
      act(() => {
        window.dispatchEvent(new PopStateEvent('popstate'))
      })
      await until(() => expect(topologyCalls().at(-1)?.get('source')).toBe('beyla'))

      await act(async () => answer(istioOnly()))
      await screen.findByRole('button', { name: 'Beyla (no data)' })
      expect(topologyCalls().at(-1)?.get('source')).toBe('beyla')
      expect(url()).toBe('?source=beyla')
    })

    it('applies a late answer to a scope chosen meanwhile', async () => {
      const user = await renderWithoutSources()
      await user.click(screen.getByLabelText('Namespaces: default'))
      await user.click(screen.getByRole('checkbox', { name: 'mesh' }))
      await until(() => expect(topologyCalls().at(-1)?.get('namespace')).toBe('default,mesh'))

      await act(async () => answer(istioOnly()))
      await until(() => expect(topologyCalls().at(-1)?.get('source')).toBe('istio'))
      expect(topologyCalls().at(-1)?.get('namespace')).toBe('default,mesh')
      await until(() => expect(url()).toBe('?namespace=default,mesh&source=istio'))
    })
  })

  it('keeps the graph refreshing while Overview retries the sources', async () => {
    sources = () => fail(502, '')
    topology = () => ok(graph)
    const user = await renderLoadedGraph()
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    sources = never
    await user.click(await screen.findByRole('button', { name: 'Try again' }))
    await user.click(screen.getByRole('tab', { name: 'Graph' }))
    const calls = topologyCalls().length
    tick()
    await until(() => expect(topologyCalls().length).toBeGreaterThan(calls))
  })
})
