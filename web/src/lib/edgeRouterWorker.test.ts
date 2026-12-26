import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RouteRequest } from './edgeRouter'

const originalWorker = globalThis.Worker

const request: RouteRequest = {
  workloads: [
    { id: 'a/one', namespace: 'a', x: 0, y: 0, width: 220, height: 72 },
    { id: 'b/two', namespace: 'b', x: 500, y: 0, width: 220, height: 72 },
  ],
  bands: [],
  headerHeight: 40,
  edges: [{ id: 'flow', source: 'a/one', target: 'b/two' }],
  drawn: [],
}
const ROUTES = new Map([['flow', [{ x: 220, y: 36 }, { x: 500, y: 36 }]]])

class HeldWorker {
  onmessage: ((message: { data: unknown }) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null
  terminated = false
  constructor() {
    started.push(this)
  }
  postMessage() {}
  terminate() {
    this.terminated = true
  }
}

let started: HeldWorker[]
let routeInWorker: typeof import('./edgeRouterWorker').routeInWorker

beforeEach(async () => {
  started = []
  Object.assign(globalThis, { Worker: HeldWorker })
  // A fresh module, so no test inherits another's running worker.
  vi.resetModules()
  routeInWorker = (await import('./edgeRouterWorker')).routeInWorker
})

afterEach(() => {
  Object.assign(globalThis, { Worker: originalWorker })
})

describe('routeInWorker', () => {
  it('routes in a worker', async () => {
    Object.assign(globalThis, { Worker: originalWorker })
    expect(await routeInWorker(request)).toEqual(ROUTES)
  })

  it('reuses an idle worker', async () => {
    const first = routeInWorker(request)
    started[0].onmessage?.({ data: ROUTES })
    expect(await first).toEqual(ROUTES)
    void routeInWorker(request)
    expect(started).toHaveLength(1)
    expect(started[0].terminated).toBe(false)
  })

  it('ends a busy worker rather than waiting for it, and ignores what it still says', async () => {
    const outdated = routeInWorker(request)
    const current = routeInWorker(request)
    expect(await outdated).toBeNull()
    expect(started[0].terminated).toBe(true)
    started[0].onerror?.({ message: 'late' })
    started[0].onmessage?.({ data: new Map() })
    started[1].onmessage?.({ data: ROUTES })
    expect(await current).toEqual(ROUTES)
  })

  it('rejects when the worker fails, then recovers with a new one', async () => {
    const failed = routeInWorker(request)
    started[0].onerror?.({ message: 'out of memory' })
    await expect(failed).rejects.toThrow('out of memory')
    const next = routeInWorker(request)
    started[1].onmessage?.({ data: ROUTES })
    expect(await next).toEqual(ROUTES)
  })

  it('rejects when a worker cannot be created at all', async () => {
    Object.assign(globalThis, {
      Worker: class {
        constructor() {
          throw new Error('blocked by policy')
        }
      },
    })
    await expect(routeInWorker(request)).rejects.toThrow('blocked by policy')
  })
})
