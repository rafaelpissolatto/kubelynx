/// <reference types="node" />
import { act, cleanup, configure, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import 'elkjs/lib/elk-worker.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { createFixtureServer, type FixtureResponse } from '../fixtures/server'

// Drawing the first graph can take over the default second on a busy CI runner.
configure({ asyncUtilTimeout: 10_000 })

// The whole UI against the sign-in scenarios `npm run dev:fixtures` serves.
let calls: string[]
let request: (url: string, method?: string) => FixtureResponse

function open(query: string) {
  window.history.replaceState(null, '', `/${query}`)
  render(<App />)
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  calls = []
  const server = createFixtureServer()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  request = (url, method) => server.handle({ url, method, referer: window.location.href })!
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push(url)
    const res = request(url, init?.method)
    return new Response(res.body || null, { status: res.status, headers: { 'Content-Type': res.contentType, ...res.headers } })
  })
  // jsdom has no layout, and a selected flow's label measures itself.
  Object.assign(SVGElement.prototype, { getBBox: () => ({ x: 0, y: 0, width: 0, height: 0 }) })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const flows = () => screen.findAllByRole('button', { name: /→/ })
const tick = () => act(() => vi.advanceTimersByTime(15000))

describe('App with sign-in', () => {
  it('shows nothing about it while sign-in is off', async () => {
    open('?fixture=small&namespace=shop')
    await flows()

    expect(screen.queryByRole('button', { name: /Signed in as/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByLabelText(/^Namespaces:/))
    expect(screen.getByRole('checkbox', { name: 'All namespaces' })).toBeInTheDocument()
  })

  it('shows an admin who they are, with every namespace', async () => {
    open('?fixture=signed-in-admin&namespace=all')
    await flows()

    await userEvent.click(screen.getByRole('button', { name: 'Signed in as admin@example.com' }))
    expect(within(screen.getByRole('group', { name: 'Signed in as admin@example.com' })).getByText('All namespaces')).toBeVisible()
    expect(screen.getByLabelText('Namespaces: All namespaces')).toBeInTheDocument()
  })

  it("opens on a limited user's first namespace, without a notice", async () => {
    open('?fixture=signed-in-team')
    await flows()

    expect(screen.getByLabelText('Namespaces: payments')).toBeInTheDocument()
    expect(screen.queryByText(/available to you/)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Signed in as sam@example.com' }))
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(
      expect.arrayContaining(['checkout', 'payments']),
    )
  })

  it("drops a link's hidden namespaces, says so, and keeps its selection", async () => {
    open('?fixture=signed-in-team&namespace=shop,data&workload=shop/cart')

    expect(await screen.findByRole('heading', { name: 'cart' })).toBeInTheDocument()
    expect(screen.getByText("1 linked namespace isn't available to you")).toBeInTheDocument()
    expect(screen.getByLabelText('Namespaces: shop')).toBeInTheDocument()
    expect(window.location.search).toContain('namespace=shop&')
  })

  it('explains a masked flow instead of showing an empty query', async () => {
    open('?fixture=signed-in-team&namespace=payments')
    await userEvent.click(await screen.findByRole('button', { name: 'payments/fraud → Other namespaces' }))

    expect(screen.getByText(/No PromQL query here/)).toBeInTheDocument()
    expect(screen.getByText('Other namespaces (no access)')).toBeInTheDocument()
  })

  it('never selects the "Other namespaces" node, not even from a link', async () => {
    open('?fixture=signed-in-team&namespace=payments&workload=other-namespaces')

    expect(await screen.findByText('Linked workload not found in this graph')).toBeInTheDocument()
    expect(screen.getByText(/^4 workloads/)).toBeInTheDocument()
  })

  it('says the Overview covers only their namespaces', async () => {
    open('?fixture=signed-in-team&tab=overview')

    expect(await screen.findByText(/^All my namespaces/)).toBeInTheDocument()
    expect(screen.getByText(/not the whole cluster/)).toBeInTheDocument()
    expect((await screen.findByText('Namespaces')).nextSibling).toHaveTextContent('2')
  })

  it('tells a user with no namespaces so, and loads no graph', async () => {
    open('?fixture=signed-in-no-namespaces')

    expect(await screen.findByText(/no namespaces are assigned to you/)).toBeInTheDocument()
    expect(screen.queryByText(/No traffic data found/)).not.toBeInTheDocument()
    expect(calls.some((url) => url.startsWith('/api/topology'))).toBe(false)
  })

  it('explains being signed out, and leaves the link as it was', async () => {
    const link = '?fixture=signed-out&namespace=shop,data&workload=shop/cart'
    open(link)

    expect(await screen.findByRole('heading', { name: "You're not signed in" })).toBeInTheDocument()
    expect(window.location.search).toBe(link)
  })

  it('stops refreshing when the session ends, keeps the graph and offers to sign in again', async () => {
    open('?fixture=session-expired&namespace=shop')
    await flows()
    const loads = () => calls.filter((url) => url.startsWith('/api/topology')).length
    for (const expected of [2, 3, 4]) {
      tick()
      await waitFor(() => expect(loads()).toBe(expected))
    }

    expect(await screen.findByRole('alert')).toHaveTextContent('Your session has ended')
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pause' })).toBeDisabled()
    expect(await flows()).not.toHaveLength(0)
    tick()
    tick()
    expect(loads()).toBe(4)
  })
})

// jsdom can't navigate, so these stop where the browser would.
function watchNavigation() {
  const went = { assign: vi.fn(), replace: vi.fn(), reload: vi.fn() }
  const { origin, href, pathname, search, hash } = window.location
  vi.stubGlobal('location', { origin, href, pathname, search, hash, ...went })
  return went
}

describe("App with KubeLynx's own sign-in", () => {
  const link = '/?fixture=oidc&namespace=shop&workload=shop/cart'

  function openSignedOut() {
    window.history.replaceState(null, '', link)
    const went = watchNavigation()
    render(<App />)
    return went
  }

  async function openSignedIn() {
    window.history.replaceState(null, '', link)
    request('/auth/login')
    const went = watchNavigation()
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Signed in as sam@example.com' }))
    return went
  }

  it('goes to sign in, and back to the same view', async () => {
    const { assign } = openSignedOut()

    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/auth/login?return=${encodeURIComponent(link)}`))
    expect(screen.queryByRole('heading', { name: /signed/ })).not.toBeInTheDocument()
  })

  it("doesn't go round in circles when signing in doesn't last", async () => {
    const first = openSignedOut()
    await waitFor(() => expect(first.assign).toHaveBeenCalled())
    cleanup()
    const { assign } = openSignedOut()

    await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }))
    expect(screen.getByText(/didn't keep you signed in/)).toBeInTheDocument()
    expect(assign).toHaveBeenCalledTimes(1)
  })

  it('signs out, forgets the layouts, and waits to be asked to sign in again', async () => {
    const { replace } = await openSignedIn()
    localStorage.setItem('kubelynx.nodePositions.shop|auto', '{}')

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'))
    expect(calls).toContain('/auth/logout')
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/shop|sam@/)
    cleanup()
    const { assign } = openSignedOut()
    expect(await screen.findByRole('heading', { name: "You've signed out" })).toBeInTheDocument()
    expect(assign).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(assign).toHaveBeenCalledTimes(1)
  })

  it('forgets the layouts even when a graph arrives after signing out', async () => {
    const answer = globalThis.fetch
    let deliver = () => {}
    const held = new Promise<void>((resolve) => (deliver = resolve))
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const res = await answer(url, init)
      if (url.startsWith('/api/topology')) await held
      return res
    })
    const { replace } = await openSignedIn()
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'))

    deliver()

    // Drawn, so past the point where its layout would have been saved.
    await screen.findByRole('heading', { name: 'cart' })
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/shop|sam@/)
  })

  it('says so when signing out fails, and changes nothing', async () => {
    const { replace } = await openSignedIn()
    localStorage.setItem('kubelynx.nodePositions.shop|auto', '{}')
    request = () => ({ status: 502, contentType: 'text/plain', body: 'no' })

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))

    expect(await screen.findByText(/you're still signed in/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled()
    expect(localStorage.getItem('kubelynx.nodePositions.shop|auto')).toBe('{}')
    expect(replace).not.toHaveBeenCalled()
  })

  it('has no "Sign out" behind a login proxy', async () => {
    open('?fixture=signed-in-team')
    await userEvent.click(await screen.findByRole('button', { name: 'Signed in as sam@example.com' }))
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument()
  })
})
