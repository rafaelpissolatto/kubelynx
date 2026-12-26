import type { Point } from './edgeRoute'
import type { RouteRequest } from './edgeRouter'

// Runs the edge router in a Web Worker (issue #46): a few hundred edges take
// about a second, and the graph is on screen meanwhile.
type Routes = Map<string, Point[]>
type Run = { resolve: (routes: Routes | null) => void; reject: (err: Error) => void }

let worker: Worker | null = null
let run: Run | null = null

function stop() {
  worker?.terminate()
  worker = null
  run = null
}

function startWorker(): Worker {
  const started = new Worker(new URL('./edgeRouter.worker.ts', import.meta.url), { type: 'module' })
  started.onmessage = ({ data }: MessageEvent<Routes>) => {
    if (worker !== started) return
    const done = run
    run = null
    done?.resolve(data)
  }
  // Also when its script can't load. The next request starts a new worker.
  started.onerror = (event) => {
    if (worker !== started) return
    const failed = run
    stop()
    failed?.reject(new Error(event.message || 'the edge routing worker could not start'))
  }
  return started
}

// One run at a time, and only the newest counts: a run can't be interrupted
// from outside, so a worker still busy with an older one is ended rather than
// waited for. The older request gets null.
export async function routeInWorker(request: RouteRequest): Promise<Routes | null> {
  if (run) {
    const { resolve } = run
    stop()
    resolve(null)
  }
  worker ??= startWorker()
  worker.postMessage(request)
  return new Promise((resolve, reject) => (run = { resolve, reject }))
}
