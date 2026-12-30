// Fixture mode (issue #125): answers the UI's /api/* requests from named
// scenarios instead of a backend. A pure request → response function, so
// the Vite plugin (plugin.ts) is only glue and tests need no server.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface FixtureRequest {
  // Path and query, as the browser sent them (e.g. /api/topology?namespace=shop).
  url: string
  // GET when left out.
  method?: string
  // The page that made the request; its ?fixture= picks the scenario.
  referer?: string
}

export interface FixtureResponse {
  status: number
  contentType: string
  body: string
  headers?: Record<string, string>
}

export const DEFAULT_SCENARIO = 'small'

// Every scenario, and the one its data comes from, for the files it has none
// of itself: `flaky` is `small` with a failing topology, `unreachable` has no
// data at all.
const SCENARIO_DATA: Record<string, string | null> = {
  big: 'big',
  empty: 'empty',
  flaky: 'small',
  'istio-only': 'istio-only',
  'istio-problems': 'istio-problems',
  'session-expired': 'signed-in-team',
  oidc: 'signed-in-team',
  'signed-in-admin': 'istio-problems',
  'signed-in-no-namespaces': 'empty',
  'signed-in-team': 'istio-problems',
  'signed-out': 'small',
  small: 'small',
  unreachable: null,
}

export const SCENARIOS = Object.keys(SCENARIO_DATA).sort()

// The backend's own values and messages; keep them in step with
// topology.ValidSources, topology.ValidProtocols and topology.AllNamespaces,
// and with the handlers' parse functions in internal/api.
const VALID_SOURCES = ['beyla', 'istio']
const VALID_PROTOCOLS = ['all', 'http', 'grpc', 'tcp']
const ALL_NAMESPACES = 'all'
const NS_PER_MINUTE = 60e9
// api.DefaultTimeseriesRange, MinTimeseriesRange and MaxTimeseriesRange.
const DEFAULT_RANGE = 15 * NS_PER_MINUTE
const MIN_RANGE = 5 * NS_PER_MINUTE
const MAX_RANGE = 60 * NS_PER_MINUTE
const ENDPOINTS = ['config', 'me', 'namespaces', 'protocols', 'sources', 'timeseries', 'topology']
// Endpoints that query Prometheus, so fail when it's unreachable; config
// and protocols never do.
const PROMETHEUS_ENDPOINTS = ['namespaces', 'sources', 'timeseries', 'topology']
// http.Error's exact bodies, trailing newline included.
const PROMETHEUS_ERROR = 'failed to query prometheus\n'
// internal/access and internal/api's bodies for a missing user, and for a
// namespace outside a limited user's.
const SIGN_IN_REQUIRED = 'sign-in required\n'
const FORBIDDEN = "you don't have access to every namespace in this request\n"
const NOT_FOUND = '404 page not found\n'
const DEFAULT_NAMESPACE = 'default'

interface Workload {
  id: string
  namespace: string
}

interface Flow {
  source: string
  target: string
  protocol?: string
}

interface Graph {
  nodes: Workload[]
  edges: Flow[]
}

// parseNamespaces matches the backend's: comma-separated, trimmed, and
// "default" when nothing is given.
function parseNamespaces(raw: string | null): string[] {
  const namespaces = (raw ?? '').split(',').map((part) => part.trim()).filter(Boolean)
  return namespaces.length > 0 ? namespaces : [DEFAULT_NAMESPACE]
}

const GO_UNITS: Record<string, number> = { ns: 1, us: 1e3, 'µs': 1e3, 'μs': 1e3, ms: 1e6, s: 1e9, m: 60e9, h: 3600e9 }

// parseGoDuration parses a duration as Go's time.ParseDuration does,
// returning nanoseconds, or the error message Go would give.
function parseGoDuration(raw: string): number | string {
  const quoted = JSON.stringify(raw)
  let s = raw
  let sign = 1
  if (s.startsWith('-') || s.startsWith('+')) {
    sign = s.startsWith('-') ? -1 : 1
    s = s.slice(1)
  }
  if (s === '0') return 0
  if (s === '') return `time: invalid duration ${quoted}`
  let total = 0
  while (s !== '') {
    const number = /^(\d*)(?:\.(\d*))?/.exec(s)
    const whole = number?.[1] ?? ''
    const fraction = number?.[2] ?? ''
    if (whole === '' && fraction === '') return `time: invalid duration ${quoted}`
    s = s.slice(number?.[0].length ?? 0)
    const unit = /^[^\d.]*/.exec(s)?.[0] ?? ''
    if (unit === '') return `time: missing unit in duration ${quoted}`
    if (!Object.hasOwn(GO_UNITS, unit)) return `time: unknown unit ${JSON.stringify(unit)} in duration ${quoted}`
    total += Number(`${whole || '0'}.${fraction || '0'}`) * GO_UNITS[unit]
    s = s.slice(unit.length)
  }
  return sign * Math.round(total)
}

// formatGoDuration formats nanoseconds as Go's time.Duration.String() does,
// for durations of a second or more: 15m0s, 1h0m0s, 30m30.5s.
function formatGoDuration(ns: number): string {
  const hours = Math.floor(ns / 3600e9)
  const minutes = Math.floor((ns % 3600e9) / 60e9)
  const nanos = ns % 60e9
  const fraction = String(nanos % 1e9).padStart(9, '0').replace(/0+$/, '')
  const seconds = `${Math.floor(nanos / 1e9)}${fraction ? `.${fraction}` : ''}s`
  if (hours > 0) return `${hours}h${minutes}m${seconds}`
  return minutes > 0 ? `${minutes}m${seconds}` : seconds
}

// parseRange matches the backend's parseTimeseriesRange: a Go duration
// between 5m and 1h, or 15m when absent; out-of-range values are rejected,
// not clamped.
function parseRange(raw: string | null): number | string {
  if (!raw) return DEFAULT_RANGE
  const window = parseGoDuration(raw)
  if (typeof window === 'string') return `invalid range ${JSON.stringify(raw)}: ${window}`
  if (window < MIN_RANGE || window > MAX_RANGE) {
    return `invalid range ${JSON.stringify(raw)} (valid: ${formatGoDuration(MIN_RANGE)} to ${formatGoDuration(MAX_RANGE)})`
  }
  return window
}

// filterGraph keeps a flow when either end is in namespaces (the backend's
// src-or-dst match) and its protocol label equals protocol, ignoring case.
// Beyla's port-based HTTP/gRPC classes aren't emulated. Nodes are the
// Workloads of the kept flows.
function filterGraph(graph: Graph, namespaces: string[], protocol: string): Graph {
  // As topology.IsAllNamespaces: "all" only alone; otherwise it's a name.
  const all = namespaces.length === 1 && namespaces[0] === ALL_NAMESPACES
  const nsOf = new Map(graph.nodes.map((n) => [n.id, n.namespace]))
  const edges = graph.edges.filter(
    (e) =>
      (all || namespaces.includes(nsOf.get(e.source) ?? '') || namespaces.includes(nsOf.get(e.target) ?? '')) &&
      (protocol === 'all' || (e.protocol ?? '').toLowerCase() === protocol),
  )
  const kept = new Set(edges.flatMap((e) => [e.source, e.target]))
  return { nodes: graph.nodes.filter((n) => kept.has(n.id)), edges }
}

// dataChain is where a scenario's files are looked for, in order.
function dataChain(scenario: string): string[] {
  const next = SCENARIO_DATA[scenario]
  return next && next !== scenario ? [scenario, ...dataChain(next)] : [scenario]
}

// scenarioOf reads the scenario from the requesting page's ?fixture=.
export function scenarioOf(referer: string | undefined): string {
  if (!referer) return DEFAULT_SCENARIO
  try {
    return new URL(referer).searchParams.get('fixture') || DEFAULT_SCENARIO
  } catch {
    return DEFAULT_SCENARIO
  }
}

const FIXTURES_DIR = dirname(fileURLToPath(import.meta.url))

// FixtureError is a problem with the fixture files themselves, answered as
// a 500 that names the file so it's quick to fix.
class FixtureError extends Error {}

export function createFixtureServer(dir: string = FIXTURES_DIR) {
  const root = resolve(dir)
  // flaky's topology requests so far, counted per server (one per dev
  // server, shared by every tab), so its phase moves on with each request.
  let flakyRequests = 0
  // session-expired's since the page last opened, which signs in again.
  let sessionRequests = 0
  // oidc's: signed out until /auth/login has been visited.
  let oidcSession = false

  // http.Error's bodies end with a newline.
  function text(status: number, body: string): FixtureResponse {
    return { status, contentType: 'text/plain; charset=utf-8', body: body.endsWith('\n') ? body : `${body}\n` }
  }

  function json(body: unknown): FixtureResponse {
    return { status: 200, contentType: 'application/json', body: JSON.stringify(body) }
  }

  // read returns the scenario's file, or the shared one, or undefined when
  // neither exists. It never reads outside the fixtures directory.
  function read(scenario: string, file: string): unknown {
    const own = dataChain(scenario).map((name) => join(root, 'scenarios', name, file))
    for (const path of [...own, join(root, 'shared', file)]) {
      if (!path.startsWith(root + sep)) throw new FixtureError(`refusing to read outside the fixtures: ${file}`)
      if (!existsSync(path)) continue
      try {
        return JSON.parse(readFileSync(path, 'utf8'))
      } catch (err) {
        throw new FixtureError(`${relative(root, path)} is not valid JSON: ${(err as Error).message}`)
      }
    }
    return undefined
  }

  function mustRead(scenario: string, file: string): unknown {
    const value = read(scenario, file)
    if (value === undefined) throw new FixtureError(`missing fixture file scenarios/${scenario}/${file} (or shared/${file})`)
    return value
  }

  function respond(url: URL, endpoint: string, scenario: string): FixtureResponse {
    const params = url.searchParams
    // Validate first, as the handlers do, so a bad request is a 400 even
    // when Prometheus is unreachable.
    const protocol = params.get('protocol') || 'all'
    const source = params.get('source') || 'beyla'
    const window = parseRange(params.get('range'))
    if (endpoint === 'topology' && !VALID_PROTOCOLS.includes(protocol)) {
      return text(400, `invalid protocol ${JSON.stringify(protocol)} (valid: ${VALID_PROTOCOLS.join(', ')})`)
    }
    if ((endpoint === 'topology' || endpoint === 'timeseries') && !VALID_SOURCES.includes(source)) {
      return text(400, `invalid source ${JSON.stringify(source)} (valid: ${VALID_SOURCES.join(', ')})`)
    }
    if (endpoint === 'timeseries' && typeof window === 'string') return text(400, window)

    if (scenario === 'signed-out') return text(401, SIGN_IN_REQUIRED)
    if (scenario === 'oidc' && !oidcSession) {
      return { ...text(401, SIGN_IN_REQUIRED), headers: { 'KubeLynx-Sign-In': 'oidc' } }
    }
    if (SCENARIO_DATA[scenario] === null) {
      return PROMETHEUS_ENDPOINTS.includes(endpoint) ? text(502, PROMETHEUS_ERROR) : json(mustRead(scenario, `${endpoint}.json`))
    }
    // flaky: 2 successes, then 3 failures, repeating. The UI warns after
    // two failures in a row (#123), so this shows the warning and then the
    // recovery.
    if (scenario === 'flaky' && endpoint === 'topology' && flakyRequests++ % 5 >= 2) {
      return text(502, PROMETHEUS_ERROR)
    }

    // session-expired: 3 topology loads, then 401 until the page is opened
    // again, which asks who the user is.
    if (scenario === 'session-expired') {
      if (endpoint === 'me') sessionRequests = 0
      if (endpoint === 'topology' && sessionRequests++ >= 3) return text(401, SIGN_IN_REQUIRED)
    }

    // A source the scenario has no file for has no traffic, as a cluster
    // without that source's metrics would.
    if (endpoint === 'topology') {
      const namespaces = parseNamespaces(params.get('namespace'))
      const { limited } = mustRead(scenario, 'me.json') as { limited: boolean }
      if (limited && namespaces.join() !== ALL_NAMESPACES) {
        const allowed = (mustRead(scenario, 'namespaces.json') as { namespaces: string[] }).namespaces
        if (!namespaces.every((ns) => allowed.includes(ns))) return text(403, FORBIDDEN)
      }
      const graph = (read(scenario, `topology.${source}.json`) as Graph | undefined) ?? { nodes: [], edges: [] }
      return json(filterGraph(graph, namespaces, protocol))
    }
    if (endpoint === 'timeseries') {
      const series = read(scenario, `timeseries.${source}.json`) as Record<string, unknown> | undefined
      return json({ ...(series ?? { source, step: 15, start: 0, end: 0, series: [] }), range: formatGoDuration(window as number) })
    }
    return json(mustRead(scenario, `${endpoint}.json`))
  }

  return {
    handle(req: FixtureRequest): FixtureResponse | null {
      const url = new URL(req.url, 'http://fixtures.invalid')
      if (scenarioOf(req.referer) === 'oidc') {
        // As internal/access/oidc_routes.go, with an identity provider that
        // signs in everyone at once.
        if (url.pathname === '/auth/login') {
          oidcSession = true
          return { status: 303, contentType: 'text/plain', body: '', headers: { Location: url.searchParams.get('return') ?? '/' } }
        }
        if (url.pathname === '/auth/logout' && req.method === 'POST') {
          oidcSession = false
          return { status: 204, contentType: 'text/plain', body: '' }
        }
      }
      if (!url.pathname.startsWith('/api/')) return null
      const endpoint = url.pathname.slice('/api/'.length)
      if (!ENDPOINTS.includes(endpoint)) return text(404, NOT_FOUND)
      const scenario = scenarioOf(req.referer)
      if (!Object.hasOwn(SCENARIO_DATA, scenario)) {
        return text(404, `unknown fixture ${JSON.stringify(scenario)} (valid: ${SCENARIOS.join(', ')})`)
      }
      try {
        return respond(url, endpoint, scenario)
      } catch (err) {
        if (err instanceof FixtureError) return text(500, `fixture error: ${err.message}`)
        throw err
      }
    },
  }
}
