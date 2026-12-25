import { DEFAULT_FOCUS_DEPTH, HOP_DEPTHS, type FocusDepth, type HopDepth } from './reachability'
import type { ProblemKind } from './flowProblems'
import { VIEW_TABS, type ViewTab } from './tabs'

// The part of the view a URL carries (issue #124). Defaults are left out, so
// a link names only what differs. Parameters listed nowhere here (?fixture=,
// ?refreshInterval=) belong to someone else and are kept as they are.
export interface ViewState extends ViewSelection {
  namespaces: string[]
  protocol: string
  // '' means the backend's default source.
  source: string
  tab: ViewTab
  // Only written with a selected workload, the only thing it applies to.
  focus: FocusDepth | 'off'
  problemsOnly: boolean
  problemFilter: ProblemKind | null
}

export interface ViewSelection {
  workload: string | null
  // A flowId (lib/topology.ts).
  flow: string | null
}

export const DEFAULT_NAMESPACE = 'default'
export const DEFAULT_PROTOCOL = 'all'
// The only source a URL ever leaves out. Another default (Istio, on a cluster
// with only Istio) is written, or the link would switch to Beyla once the
// cluster has both (issue #145).
const IMPLICIT_SOURCE = 'beyla'
const DEFAULT_TAB: ViewTab = 'graph'

const VIEW_PARAMS = ['namespace', 'protocol', 'source', 'tab', 'workload', 'flow', 'focus', 'problems', 'issues']
const PROBLEM_KINDS: readonly ProblemKind[] = ['erroring', 'plaintext']

// Longer than any Kubernetes name ("namespace/name" is at most 317).
const MAX_VALUE_LENGTH = 512

// Values come from whoever wrote the link: anything that can't be a name is
// treated as absent. What remains is still only a claim, checked against the
// loaded graph (resolveSelection) or by the backend.
function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed || trimmed.length > MAX_VALUE_LENGTH || /\p{C}/u.test(trimmed)) return null
  return trimmed
}

function oneOf<T extends string>(choices: readonly T[], value: string | null): T | null {
  return choices.find((choice) => choice === value) ?? null
}

// flow=source,target[,protocol[,port[,metric]]]: flowId's fields, without its
// "->" and "|", which a URL would have to escape. metric is only there for a
// collapsed namespace's merged edge.
function flowToParam(id: string): string | null {
  const fields = /^(.+?)->(.+?)\|([^|]*)\|([^|]*)(?:\|([^|]*))?$/.exec(id)?.slice(1)
  if (!fields || fields.some((field) => field?.includes(','))) return null
  return fields.map((field) => field ?? '').join(',').replace(/,+$/, '')
}

function paramToFlow(param: string | null): string | null {
  if (param === null || /->|\|/.test(param)) return null
  const [source, target, protocol = '', port = '', metric, ...rest] = param.split(',')
  if (!source || !target || rest.length > 0) return null
  return `${source}->${target}|${protocol}|${port}${metric ? `|${metric}` : ''}`
}

// focus=callers,dependencies (each 1, 2 or all), or focus=off.
function parseFocus(param: string | null): FocusDepth | 'off' {
  if (param === 'off') return 'off'
  const [upstream, downstream, ...rest] = (param ?? '').split(',').map(hopDepth)
  return upstream && downstream && rest.length === 0 ? { upstream, downstream } : DEFAULT_FOCUS_DEPTH
}

function hopDepth(value: string): HopDepth | undefined {
  return HOP_DEPTHS.find((depth) => String(depth) === value)
}

export function parseViewUrl(search: string): ViewState {
  const params = new URLSearchParams(search)
  const namespaces = (params.get('namespace') ?? '').split(',').flatMap((name) => clean(name) ?? [])
  return {
    namespaces: namespaces.length > 0 ? [...new Set(namespaces)] : [DEFAULT_NAMESPACE],
    protocol: clean(params.get('protocol')) ?? DEFAULT_PROTOCOL,
    source: clean(params.get('source')) ?? '',
    tab: oneOf(VIEW_TABS.map((tab) => tab.id), params.get('tab')) ?? DEFAULT_TAB,
    workload: clean(params.get('workload')),
    flow: paramToFlow(clean(params.get('flow'))),
    focus: parseFocus(params.get('focus')),
    problemsOnly: params.get('problems') === '1',
    problemFilter: oneOf(PROBLEM_KINDS, params.get('issues')),
  }
}

// Whether the URL describes a view at all. If it does, what it leaves out is
// the default; if not, the viewer's own saved preferences apply.
export function hasViewParams(search: string): boolean {
  const params = new URLSearchParams(search)
  return VIEW_PARAMS.some((name) => params.has(name))
}

// Names are mostly "namespace/name" and comma lists, which stay readable: a
// query string doesn't need those escaped.
function encode(value: string): string {
  return encodeURIComponent(value).replace(/%2F/g, '/').replace(/%2C/g, ',').replace(/%3A/g, ':').replace(/'/g, '%27')
}

// The query string ('' or '?…') for a view, replacing the view parameters in
// `search` and keeping every other one exactly as written.
export function serialiseViewUrl(view: ViewState, search: string, defaultSource: string): string {
  const own: [string, string | null][] = [
    ['namespace', view.namespaces.join(',') === DEFAULT_NAMESPACE ? null : view.namespaces.join(',')],
    ['protocol', view.protocol === DEFAULT_PROTOCOL ? null : view.protocol],
    ['source', view.source === IMPLICIT_SOURCE && defaultSource === IMPLICIT_SOURCE ? null : view.source],
    ['tab', view.tab === DEFAULT_TAB ? null : view.tab],
    ['workload', view.workload],
    ['flow', view.flow && flowToParam(view.flow)],
    ['focus', view.workload ? focusParam(view.focus) : null],
    ['problems', view.problemsOnly ? '1' : null],
    ['issues', view.problemFilter],
  ]
  const others = search
    .replace(/^\?/, '')
    .split('&')
    .filter((part) => part !== '' && !VIEW_PARAMS.some((name) => new URLSearchParams(part).has(name)))
  const parts = [...others, ...own.flatMap(([name, value]) => (value ? [`${name}=${encode(value)}`] : []))]
  return parts.length > 0 ? `?${parts.join('&')}` : ''
}

function focusParam(focus: FocusDepth | 'off'): string | null {
  if (focus === 'off') return 'off'
  const { upstream, downstream } = focus
  if (upstream === DEFAULT_FOCUS_DEPTH.upstream && downstream === DEFAULT_FOCUS_DEPTH.downstream) return null
  return `${upstream},${downstream}`
}

// The query string to hand to someone else. An all-default view has no
// parameters, which on their side would mean "your own saved preferences", so
// it names its namespace to stay the view that was copied.
export function shareableSearch(view: ViewState, search: string, defaultSource: string): string {
  const own = serialiseViewUrl(view, search, defaultSource)
  if (hasViewParams(own)) return own
  return `${own ? `${own}&` : '?'}namespace=${encode(view.namespaces.join(','))}`
}

// The query string for the address bar. Reloading it must reproduce the view,
// so it is only left without view parameters when the viewer's saved problems
// view, which then applies, agrees with the one on screen.
export function addressSearch(view: ViewState, search: string, defaultSource: string, savedProblemsOnly: boolean): string {
  const write = view.problemsOnly === savedProblemsOnly ? serialiseViewUrl : shareableSearch
  return write(view, search, defaultSource)
}

const MIN_REFRESH_INTERVAL_MS = 1000
// setInterval wraps anything longer around to "immediately".
const MAX_REFRESH_INTERVAL_MS = 2 ** 31 - 1

// ?refreshInterval=<ms>, or null without a usable one. Read-only: the app
// never writes it. Clamped, so a link can't make a browser hammer Prometheus.
export function parseRefreshInterval(search: string): number | null {
  const ms = Number(new URLSearchParams(search).get('refreshInterval'))
  return ms > 0 ? Math.min(Math.max(ms, MIN_REFRESH_INTERVAL_MS), MAX_REFRESH_INTERVAL_MS) : null
}

export interface ResolvedSelection extends ViewSelection {
  // What to tell the user when part of the selection isn't there.
  notice: string | null
}

// Checks a link's selection against the loaded graph, dropping what it lacks.
export function resolveSelection(
  wanted: ViewSelection,
  hasWorkload: (id: string) => boolean,
  hasFlow: (id: string) => boolean,
): ResolvedSelection {
  const workload = wanted.workload && hasWorkload(wanted.workload) ? wanted.workload : null
  const flow = wanted.flow && hasFlow(wanted.flow) ? wanted.flow : null
  const missing = [wanted.workload !== workload && 'workload', wanted.flow !== flow && 'flow'].filter(Boolean)
  return { workload, flow, notice: missing.length > 0 ? `Linked ${missing.join(' and ')} not found in this graph` : null }
}
