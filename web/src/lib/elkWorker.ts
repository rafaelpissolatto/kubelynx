import ELK, { type ElkNode } from 'elkjs/lib/elk-api.js'
// Served as its own content-hashed file under assets/, so the 1.6 MB of ELK
// is neither in the main bundle nor parsed on the main thread.
import elkWorkerUrl from 'elkjs/lib/elk-worker.min.js?url'

// Runs ELK in a Web Worker (issue #126): on a graph of a few hundred
// workloads a layout takes longer than a frame many times over, and on the
// main thread that froze the page on every refresh.
//
// elk-api only answers a layout when the worker does. If the worker's script
// can't load, or the worker dies, nothing ever answers and the graph would
// say "Loading topology…" forever. So every layout in flight is also
// rejected on the worker's error event, and that worker is dropped: the next
// layout (the next refresh, at the latest) starts a new one.
type Runner = {
  elk: InstanceType<typeof ELK>
  rejectInFlight: Set<(err: Error) => void>
}

let runner: Runner | null = null

function startRunner(): Runner {
  const rejectInFlight: Runner['rejectInFlight'] = new Set()
  const elk = new ELK({
    workerUrl: elkWorkerUrl,
    workerFactory: (url) => {
      const worker = new Worker(url!)
      worker.onerror = (event) => {
        if (runner?.elk === elk) runner = null
        worker.terminate()
        const err = new Error(`Graph layout failed: ${event.message || 'the layout worker could not start'}`)
        for (const reject of rejectInFlight) reject(err)
      }
      return worker
    },
  })
  return { elk, rejectInFlight }
}

export async function elkLayout(graph: ElkNode): Promise<ElkNode> {
  runner ??= startRunner()
  const { elk, rejectInFlight } = runner
  let rejectOnCrash: (err: Error) => void = () => {}
  const crashed = new Promise<never>((_, reject) => (rejectOnCrash = reject))
  rejectInFlight.add(rejectOnCrash)
  try {
    return await Promise.race([elk.layout(graph), crashed])
  } finally {
    rejectInFlight.delete(rejectOnCrash)
  }
}
