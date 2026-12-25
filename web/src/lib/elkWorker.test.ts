import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeWorker } from '../test/fakeWorker'

const graph = {
  id: 'root',
  children: [
    { id: 'a', width: 100, height: 50 },
    { id: 'b', width: 100, height: 50 },
  ],
  edges: [{ id: 'a-b', sources: ['a'], targets: ['b'] }],
}

const originalWorker = globalThis.Worker
let started: FakeWorker[]
let elkLayout: typeof import('./elkWorker').elkLayout

function useWorker(answers: () => boolean) {
  Object.assign(globalThis, {
    Worker: class extends FakeWorker {
      private readonly silent = !answers()
      constructor() {
        super()
        started.push(this)
      }
      postMessage(message: unknown) {
        if (!this.silent) super.postMessage(message)
      }
    },
  })
}

beforeEach(async () => {
  started = []
  // A fresh module, so no test inherits another's running worker.
  vi.resetModules()
  elkLayout = (await import('./elkWorker')).elkLayout
})

afterEach(() => {
  Object.assign(globalThis, { Worker: originalWorker })
})

describe('elkLayout', () => {
  it('lays out graphs, reusing one worker', async () => {
    useWorker(() => true)
    const layout = await elkLayout(graph)
    await elkLayout(graph)
    expect(layout.children?.map((n) => n.id)).toEqual(['a', 'b'])
    expect(layout.edges?.[0].sections).toHaveLength(1)
    expect(started).toHaveLength(1)
  })

  it('rejects every layout in flight when the worker dies, then recovers with a new one', async () => {
    useWorker(() => started.length > 0)
    const inFlight = [elkLayout(graph), elkLayout(graph)]
    const outcomes = Promise.allSettled(inFlight)
    started[0].onerror?.({ message: 'out of memory' })
    for (const outcome of await outcomes) {
      expect(outcome).toMatchObject({ status: 'rejected', reason: new Error('Graph layout failed: out of memory') })
    }

    expect((await elkLayout(graph)).children).toHaveLength(2)
    expect(started).toHaveLength(2)
  })

  it('rejects when a worker cannot be created at all', async () => {
    Object.assign(globalThis, {
      Worker: class {
        constructor() {
          throw new Error('blocked by policy')
        }
      },
    })
    await expect(elkLayout(graph)).rejects.toThrow('blocked by policy')
  })
})
