/// <reference types="node" />
import { act, cleanup, configure, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import 'elkjs/lib/elk-worker.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { createFixtureServer } from '../fixtures/server'

// Drawing the first graph can take over the default second on a busy CI runner.
configure({ asyncUtilTimeout: 10_000 })

// The whole UI against the sign-in scenarios `npm run dev:fixtures` serves.
let calls: string[]

function open(query: string) {
  window.history.replaceState(null, '', `/${query}`)
  render(<App />)
}

beforeEach(() => {
  localStorage.clear()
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
  vi.stubGlobal('fetch', async (url: string) => {
    calls.push(url)
    const res = server.handle({ url, referer: window.location.href })!
    return new Response(res.body, { status: res.status, headers: { 'Content-Type': res.contentType } })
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
