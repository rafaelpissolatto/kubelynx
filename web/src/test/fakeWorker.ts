import { routeEdges, type RouteRequest } from '../lib/edgeRouter'

// jsdom has no Web Workers. elkjs's worker script, loaded outside one,
// exports a stand-in with the same message interface that runs in-process,
// so tests get real ELK layouts through the app's own worker client.
type Message = { data: unknown }
type ElkFakeWorker = { onmessage: ((message: Message) => void) | null; postMessage: (message: unknown) => void }

export class FakeWorker {
  onmessage: ((message: Message) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null
  private terminated = false
  private readonly inner = import('elkjs/lib/elk-worker.js').then((module) => {
    const { Worker: Inner } = (module as unknown as { default: { Worker: new () => ElkFakeWorker } }).default
    const worker = new Inner()
    worker.onmessage = (message) => {
      if (!this.terminated) this.onmessage?.(message)
    }
    return worker
  })

  postMessage(message: unknown) {
    void this.inner.then((worker) => worker.postMessage(message))
  }

  terminate() {
    this.terminated = true
  }
}

// The edge router's worker (lib/edgeRouter.worker.ts), in-process.
export class FakeRouterWorker {
  onmessage: ((message: Message) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null
  private terminated = false

  postMessage(message: unknown) {
    const request = structuredClone(message) as RouteRequest
    setTimeout(() => {
      if (!this.terminated) this.onmessage?.({ data: structuredClone(routeEdges(request)) })
    })
  }

  terminate() {
    this.terminated = true
  }
}

// `new Worker(url)` for either of the app's workers.
export function fakeWorkerFor(url: string | URL) {
  return String(url).includes('edgeRouter') ? new FakeRouterWorker() : new FakeWorker()
}
