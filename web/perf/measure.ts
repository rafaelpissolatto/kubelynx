// Measures how responsive the graph is at the `big` fixture's size (issue
// #126). Run by hand, never in CI: the numbers only mean something next to
// others from the same machine. See "Measuring performance" in README.md.
//
// It drives Chromium over the DevTools protocol using Node's own WebSocket,
// so there is no browser-automation dependency. Chromium only: the longtask
// API exists nowhere else.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { createFixtureServer } from '../fixtures/server.ts'

const PANS = 10
// Longer than the 15 s refresh interval, so it always spans one.
const IDLE_WINDOW_MS = 20_000
const LOAD_TIMEOUT_MS = 120_000
// The graph counts as loaded once no long task has run for this long.
const SETTLED_MS = 2_000

const { values: args } = parseArgs({
  options: {
    chrome: { type: 'string', default: process.env.CHROME_PATH },
    dist: { type: 'string', default: join(import.meta.dirname, '..', 'dist') },
    url: { type: 'string' },
    fixture: { type: 'string', default: 'big' },
    runs: { type: 'string', default: '3' },
    animation: { type: 'string' },
  },
})

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
}

// The fixture's rates never change, but a real cluster's do, on every
// refresh. Moving each one by up to 10% keeps a refresh doing real work
// (new labels, a new table order) instead of comparing equal data.
function varyRates(body: string, request: number): string {
  const graph = JSON.parse(body) as { edges: { rate: number }[] }
  graph.edges.forEach((flow, i) => {
    flow.rate *= 1 + 0.1 * Math.sin(i * 12.9898 + request * 78.233)
  })
  return JSON.stringify(graph)
}

// Fixture mode exists only on the dev server, so the production build is
// served here with the same fixture server answering /api.
async function serveBuild(dir: string) {
  const dist = resolve(dir)
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`no build in ${dist}: run "npm run build" first, or pass --url`)
  const fixtures = createFixtureServer()
  let topologyRequests = 0
  const server = createServer((req, res) => {
    const api = fixtures.handle({ url: req.url ?? '/', referer: req.headers.referer })
    if (api) {
      const isGraph = api.status === 200 && req.url?.startsWith('/api/topology')
      const body = isGraph ? varyRates(api.body, topologyRequests++) : api.body
      res.writeHead(api.status, { 'Content-Type': api.contentType, 'Cache-Control': 'no-store' }).end(body)
      return
    }
    const { pathname } = new URL(req.url ?? '/', 'http://localhost')
    const file = join(dist, pathname === '/' ? 'index.html' : pathname)
    if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() }
}

type Send = <T = Record<string, unknown>>(method: string, params?: object, sessionId?: string) => Promise<T>

async function launchChrome(path: string) {
  const profile = mkdtempSync(join(tmpdir(), 'kubelynx-perf-'))
  const chrome = spawn(path, [
    '--headless',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--window-size=1440,900',
    '--no-first-run',
    'about:blank',
  ])
  const close = async () => {
    // Unset pid: it never started. Set exitCode: it is already gone.
    if (chrome.pid !== undefined && chrome.exitCode === null && chrome.signalCode === null) {
      const exited = new Promise((resolve) => chrome.once('exit', resolve))
      chrome.kill()
      await exited
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  }
  const connect = async () => {
    const endpoint = await new Promise<string>((resolve, reject) => {
      let log = ''
      chrome.stderr.on('data', (chunk) => {
        log += chunk
        const match = /DevTools listening on (ws:\S+)/.exec(log)
        if (match) resolve(match[1])
      })
      chrome.on('error', reject)
      chrome.on('exit', (code) => reject(new Error(`Chromium exited (${code}): ${log}`)))
    })
    const socket = new WebSocket(endpoint)
    await new Promise((resolve, reject) => {
      socket.onopen = resolve
      socket.onerror = () => reject(new Error(`could not connect to Chromium at ${endpoint}`))
    })
    return socket
  }
  const socket = await connect().catch(async (err: unknown) => {
    await close()
    throw err
  })
  const pending = new Map<number, { resolve: (value: never) => void; reject: (err: Error) => void }>()
  let nextId = 1
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data))
    const call = pending.get(message.id)
    if (!call) return
    pending.delete(message.id)
    if (message.error) call.reject(new Error(message.error.message))
    else call.resolve(message.result as never)
  }
  const send: Send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params, sessionId }))
    })
  return { send, close }
}

// Runs in the page before any app code.
function observeLongTasks(displayOptions: string | null) {
  const tasks: { start: number; duration: number }[] = []
  Object.assign(window, { longTasks: tasks })
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) tasks.push({ start: entry.startTime, duration: entry.duration })
  }).observe({ type: 'longtask', buffered: true })
  if (displayOptions) localStorage.setItem('kubelynx.display', displayOptions)
}

// Ten ArrowRight presses on the focused canvas. Each waits for the frame it
// causes to be produced (a task posted from rAF runs after it), so ten
// presses can't take much less than 150 ms at 60 Hz.
async function pan(presses: number) {
  const canvas = document.querySelector<HTMLElement>('.app__canvas')!
  canvas.focus()
  const start = performance.now()
  for (let i = 0; i < presses; i++) {
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => {
        const { port1, port2 } = new MessageChannel()
        port1.onmessage = () => resolve()
        port2.postMessage(null)
      }),
    )
  }
  return performance.now() - start
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function measure(chrome: string, pageUrl: string) {
  const { send, close } = await launchChrome(chrome)
  try {
    const { targetId } = await send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })
    const evaluate = async <T>(expression: string): Promise<T> => {
      const { result, exceptionDetails } = await send<{
        result: { value: T }
        exceptionDetails?: { exception?: { description?: string } }
      }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? 'evaluation failed')
      return result.value
    }
    const maxLongTask = (from: number) =>
      evaluate<number>(`Math.max(0, ...longTasks.filter((t) => t.start >= ${from}).map((t) => t.duration))`)
    const now = () => evaluate<number>('performance.now()')
    // Main-thread time spent in tasks of any length. Long tasks alone miss
    // work that arrives as many 20-40 ms frames, as the traffic dots do.
    const busySeconds = async () => {
      const { metrics } = await send<{ metrics: { name: string; value: number }[] }>('Performance.getMetrics', {}, sessionId)
      return metrics.find((m) => m.name === 'TaskDuration')!.value
    }

    await send('Performance.enable', { timeDomain: 'timeTicks' }, sessionId)
    await send('Page.enable', {}, sessionId)
    // `false` rather than 'off', so builds from before 'auto' read it too.
    const display = args.animation ? JSON.stringify({ trafficAnimation: args.animation === 'on' ? 'on' : false }) : null
    await send(
      'Page.addScriptToEvaluateOnNewDocument',
      { source: `(${observeLongTasks})(${JSON.stringify(display)})` },
      sessionId,
    )
    await send('Page.navigate', { url: pageUrl }, sessionId)

    const deadline = Date.now() + LOAD_TIMEOUT_MS
    for (;;) {
      await sleep(250)
      const settled = await evaluate<boolean>(
        `!!document.querySelector('.react-flow__node') && performance.now() - Math.max(0, performance.getEntriesByType('navigation')[0].loadEventEnd, ...longTasks.map((t) => t.start + t.duration)) > ${SETTLED_MS}`,
      )
      if (settled) break
      if (Date.now() > deadline) {
        // Traffic dots can keep the page in back-to-back long tasks forever.
        if (await evaluate<boolean>(`!!document.querySelector('.react-flow__node')`)) break
        throw new Error('the graph never rendered')
      }
    }
    // Entries reach the observer late on a busy page.
    await sleep(500)
    const loadLongTask = await maxLongTask(0)
    const count = (selector: string) => evaluate<number>(`document.querySelectorAll('${selector}').length`)
    const result: Record<string, number> = {
      'load: max long task (ms)': loadLongTask,
      'DOM nodes': await count('*'),
      'workload boxes': await count('.react-flow__node-workload'),
      edges: await count('.react-flow__edge'),
      'table rows': await count('.flows-table__row'),
      'traffic dots': await count('animateMotion'),
    }

    const panStart = await now()
    result[`${PANS} pans (ms)`] = await evaluate<number>(`(${pan})(${PANS})`)
    await sleep(500)
    result['pans: max long task (ms)'] = await maxLongTask(panStart)

    const idleStart = await now()
    const busyBefore = await busySeconds()
    await sleep(IDLE_WINDOW_MS)
    const busy = (await busySeconds()) - busyBefore
    const idle = (await now()) - idleStart
    result['refresh: max long task (ms)'] = await maxLongTask(idleStart)
    result['refresh: main thread busy (%)'] = (busy * 1000 * 100) / idle
    return result
  } finally {
    await close()
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

if (!args.chrome) throw new Error('pass --chrome <path to a Chromium binary>, or set CHROME_PATH')
if (args.animation && args.animation !== 'on' && args.animation !== 'off') throw new Error('--animation is on or off')
const site = args.url ? { url: args.url, close: () => {} } : await serveBuild(args.dist)
try {
  const pageUrl = `${site.url.replace(/\/$/, '')}/?fixture=${args.fixture}&namespace=all`
  console.log(`${args.url ? 'server at --url' : 'production build'}, ${pageUrl}`)
  const runs: Record<string, number>[] = []
  for (let i = 0; i < Number(args.runs); i++) runs.push(await measure(args.chrome, pageUrl))
  const row = (name: string) => {
    const values = runs.map((run) => run[name])
    return [name, { median: Math.round(median(values)), runs: values.map((v) => Math.round(v)).join(' ') }]
  }
  console.table(Object.fromEntries(Object.keys(runs[0]).map(row)))
} finally {
  site.close()
}
