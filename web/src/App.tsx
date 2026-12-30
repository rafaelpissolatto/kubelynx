import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  applyNodeChanges,
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  type Edge,
  type Node,
  type NodeChange,
  type ReactFlowInstance,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './App.css'
import {
  fetchConfig,
  fetchNamespaces,
  fetchProtocols,
  fetchSources,
  fetchTopology,
  flowId,
  flowLabel,
  MASKED_NODE_ID,
  TopologyError,
  type Flow,
  type Graph,
  type ProtocolFilter as ProtocolFilterValue,
  type SourceFilter,
} from './lib/topology'
import {
  finishLayout,
  planLayout,
  syncNamespaceBands,
  workloadPorts,
  type NamespaceBandData,
  type WorkloadNodeData,
} from './lib/layout'
import {
  carryHiddenMembers,
  collapseGraph,
  focusNamespace,
  isCollapsedNodeId,
  isFocusedNamespace,
  mergedFlowFor,
  renderedFlowId,
  renderedNodeId,
  retainHiddenPositions,
  seedCollapsedPositions,
  toggleCollapsed,
  type CollapsedView,
} from './lib/namespaceCollapse'
import { NamespaceCollapseContext, type NamespaceCollapseControls } from './lib/namespaceCollapseContext'
import type { Size } from './lib/bandPacking'
import { WorkloadNode } from './components/WorkloadNode'
import { NamespaceBand } from './components/NamespaceBand'
import { NamespaceMultiSelect } from './components/NamespaceMultiSelect'
import { ProtocolFilter } from './components/ProtocolFilter'
import { SourceSelector } from './components/SourceSelector'
import { FlowsTable } from './components/FlowsTable'
import { FlowDetailPanel } from './components/FlowDetailPanel'
import { SettingsMenu } from './components/SettingsMenu'
import { CopyLink } from './components/CopyLink'
import { DisplayMenu } from './components/DisplayMenu'
import { RefreshStatus } from './components/RefreshStatus'
import { HEALTHY, isFailing, refreshHealth } from './lib/refreshHealth'
import { WorkloadPanel } from './components/WorkloadPanel'
import { touchesWorkload } from './lib/workloadSelection'
import { graphEmphasis, loadFocusMode, saveFocusMode } from './lib/graphEmphasis'
import { loadFocusDepth, saveFocusDepth } from './lib/focusDepth'
import type { FocusDepth } from './lib/reachability'
import { WorkloadSearch } from './components/WorkloadSearch'
import { SemanticZoom, ZoomReadout } from './components/ZoomControls'
import { RevealSelection } from './components/RevealSelection'
import { JUMP_DURATION_MS, JUMP_MIN_ZOOM } from './lib/bringIntoView'
import { canvasKeyAction } from './lib/canvasKeys'
import { FloatingEdge } from './components/FloatingEdge'
import { DetouringEdges } from './components/DetouringEdges'
import { SecurityLegend } from './components/SecurityLegend'
import { legendStyles } from './lib/flowSecurity'
import { DEFAULT_ERROR_THRESHOLDS, errorLegendSeverities, type ErrorThresholds } from './lib/flowErrors'
import {
  issuesSummary,
  isProblemsViewKey,
  matchesProblemFilter,
  problemFlowIds,
  type ProblemKind,
} from './lib/flowProblems'
import { IssuesSummary } from './components/IssuesSummary'
import { OverviewPage } from './components/OverviewPage'
import { UserMenu } from './components/UserMenu'
import { AccessGate, type AccessGateReason } from './components/AccessGate'
import {
  allowedSelection,
  checkSession,
  goToSignIn,
  signInHold,
  claimSavedLayouts,
  hiddenNamespacesNotice,
  NO_SIGN_IN,
  type Me,
} from './lib/session'
import { ViewTabs } from './components/ViewTabs'
import type { OverviewState } from './lib/overview'
import { viewPanelId, viewTabId, type ViewTab } from './lib/tabs'
import {
  DEFAULT_PROTOCOL,
  hasViewParams,
  parseRefreshInterval,
  parseViewUrl,
  resolveSelection,
  shareableSearch,
  type ViewSelection,
  type ViewState,
} from './lib/viewUrl'
import { useViewUrl } from './lib/useViewUrl'
import { useDocumentVisible } from './lib/useDocumentVisible'
import {
  clampFlowsPanelWidth,
  isStackedLayout,
  loadFlowsPanelWidth,
  saveFlowsPanelWidth,
  MIN_FLOWS_PANEL_WIDTH,
  MAX_FLOWS_PANEL_WIDTH,
} from './lib/resizablePanel'
import { loadTheme, saveTheme, resolveTheme, type Theme } from './lib/theme'
import {
  loadBandArrangement,
  saveBandArrangement,
  type BandArrangement,
} from './lib/bandArrangement'
import {
  loadNodePositions,
  saveNodePositions,
  clearNodePositions,
  loadEdgeRoutes,
  saveEdgeRoutes,
  loadBandShape,
  saveBandShape,
  positionScopeKey,
  loadCollapsedNamespaces,
  saveCollapsedNamespaces,
  type NodePositionMap,
} from './lib/nodePositions'
import { keepDraggedPositions } from './lib/dragRefresh'
import { keepUnchangedNodes } from './lib/keepUnchanged'
import { CULL_ABOVE_NODES } from './lib/largeGraph'
import { layoutLatest } from './lib/layoutLatest'
import { createEdgeRouting, mergeRoutes, withRoutes } from './lib/edgeRouting'
import { routeInWorker } from './lib/edgeRouterWorker'
import { useAutoAnimation } from './lib/useAutoAnimation'
import { useKeepCanvasFocus } from './lib/useKeepCanvasFocus'
import type { EdgeRoute } from './lib/edgeRoute'
import {
  animatesTraffic,
  EdgeDisplayContext,
  hiddenFlowIds,
  loadDisplayOptions,
  saveDisplayOptions,
  type DisplayOptions,
} from './lib/displayOptions'

const FLOWS_PANEL_RESIZE_STEP = 20

// Fallback used only until the --accent custom property has been read from
// the DOM once (see accentColor below) — matches the dark theme's default.
const DEFAULT_ACCENT = '#b79cff'
// React Flow's default minZoom (0.5) stops fitView short on a phone-width
// canvas, leaving most workloads off-screen (#97). The stacked layout lets it
// zoom out far enough to fit; side by side keeps the default.
const STACKED_MIN_ZOOM = 0.1
const DEFAULT_MIN_ZOOM = 0.5
// Viewport animation for keyboard pan/zoom (0 under reduced motion).
const CANVAS_KEY_DURATION_MS = 120
const PROBLEMS_NOTICE_MS = 3000
const LINK_NOTICE_MS = 6000
// How long the first graph load waits for /api/sources.
const SOURCES_WAIT_MS = 5000

const PROBLEM_FILTER_TITLES: Record<ProblemKind, string> = {
  erroring: 'Flows with errors',
  plaintext: 'Plaintext or mixed mTLS flows',
}

// Only used until /api/config answers (or if it fails): the backend's
// --refresh-interval, 15s by default, is the real source of truth.
const DEFAULT_REFRESH_INTERVAL_MS = 15000
const nodeTypes = { workload: WorkloadNode, namespaceBand: NamespaceBand }
const edgeTypes = { floating: FloatingEdge }
// React Flow's own text offers Delete, which removes no flow here.
const ariaLabelConfig = {
  'edge.a11yDescription.default':
    'Press enter or space to select this flow and show its details, or to deselect it. Press escape to clear the selection.',
}

// 'unreachable' (a 502 from TopologyHandler: BuildTopology couldn't complete
// its Prometheus query) and 'invalid' (a 400: the request itself was
// rejected, e.g. an invalid protocol) get visually and textually distinct
// treatment — conflating either with a plain empty graph, or with each
// other, hides genuinely different problems behind one generic message.
// 'forbidden' (a 403) only exists for a user whose namespaces are limited.
type ErrorKind = 'unreachable' | 'invalid' | 'forbidden' | 'unknown'

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; scope: string; kind: ErrorKind; message: string }
  // fetchedAt drives the header's "updated Ns ago" (issue #74); scope is the
  // graphScopeKey it was loaded for, which can lag a change by a render.
  | { status: 'ready'; scope: string; nodes: Node[]; edges: Edge[]; graph: Graph; view: CollapsedView; fetchedAt: number }

// `/` focuses search from anywhere except a place the user is typing.
function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || target.closest('input, textarea, select') !== null
}

// Minimap (issue #81): bands as their own tinted rectangles, workloads as
// small boxes, the selected workload accented — colors in App.css.
function minimapNodeClass(node: Node): string {
  if (node.type === 'namespaceBand') return 'canvas-minimap__band'
  return node.selected ? 'canvas-minimap__workload canvas-minimap__workload--selected' : 'canvas-minimap__workload'
}

// Keeps React Flow's object identity for anything whose class doesn't change,
// so an unchanged node or edge isn't handed to React Flow as new.
function withClass<T extends { className?: string }>(item: T, className: string | undefined): T {
  return (item.className ?? undefined) === className ? item : { ...item, className }
}

function positionsToRecord(positions: Map<string, { x: number; y: number }>): NodePositionMap {
  return Object.fromEntries(positions)
}

// What the graph on screen was laid out with: the persisted-positions scope
// (positionScopeKey — for 'auto' it includes the resolved band shape, issue
// #81), that shape, and the positions and edge routes now in effect, kept in
// sync by every layout run and every drag so a refresh or drag doesn't need
// to round-trip through storage. `scope` is null before the first layout of
// a namespace/arrangement/filter selection, so that one reads from storage.
type LayoutMemory = {
  scope: string | null
  shapeKey: string | null
  positions: NodePositionMap
  routes: Map<string, EdgeRoute>
}

const EMPTY_LAYOUT_MEMORY: LayoutMemory = { scope: null, shapeKey: null, positions: {}, routes: new Map() }

function saveLayoutMemory(namespace: string, memory: LayoutMemory) {
  if (!memory.scope) return
  saveNodePositions(memory.scope, memory.positions)
  saveEdgeRoutes(memory.scope, memory.routes)
  saveBandShape(namespace, memory.shapeKey)
}

async function layoutTopology(
  graph: Graph,
  namespace: string,
  bandArrangement: BandArrangement,
  canvas: Size,
  memoryRef: { readonly current: LayoutMemory },
  collapsed: ReadonlySet<string>,
) {
  const view = collapseGraph(graph, collapsed)
  // The shape on screen is preferred, so a refresh keeps the arrangement
  // (and with it the scope its positions are saved under) unless it has
  // become clearly worse for the canvas.
  const plan = await planLayout(view.graph, bandArrangement, canvas, memoryRef.current.shapeKey, workloadPorts(graph))
  // Read only now, so a drag dropped while this was in flight is laid out
  // where it was dropped rather than overwritten (issue #72).
  const memory = memoryRef.current
  const scope = positionScopeKey(namespace, plan.arrangementKey)
  // The in-memory copy is current for the scope already on screen (it has
  // the latest drags); any other scope is read from storage.
  const known =
    scope === memory.scope ? memory : { positions: loadNodePositions(scope), routes: loadEdgeRoutes(scope) }
  const { nodes, edges, positions, routes } = finishLayout(
    plan,
    seedCollapsedPositions(known.positions, graph, view),
    known.routes,
  )
  const nextMemory: LayoutMemory = {
    scope,
    shapeKey: plan.shapeKey,
    positions: retainHiddenPositions(known.positions, positionsToRecord(positions), graph, view),
    routes,
  }
  return { nodes, edges, graph, view, memory: nextMemory }
}

async function loadTopology(
  namespace: string,
  protocol: ProtocolFilterValue,
  source: SourceFilter,
  bandArrangement: BandArrangement,
  canvas: Size,
  memoryRef: { readonly current: LayoutMemory },
  collapsedRef: { readonly current: ReadonlySet<string> },
) {
  const graph = await fetchTopology(namespace, protocol, source)
  const { input: collapsed, result } = await layoutLatest(
    () => collapsedRef.current,
    (current) => layoutTopology(graph, namespace, bandArrangement, canvas, memoryRef, current),
  )
  return { ...result, collapsed, fetchedAt: Date.now() }
}

// Status codes TopologyHandler (internal/api/topology.go) responds with:
// 502 when BuildTopology itself failed (Prometheus unreachable, or a query
// it ran failed), 400 when the request was rejected before querying at all
// (an invalid protocol or source).
const HTTP_BAD_REQUEST = 400
const HTTP_UNAUTHORIZED = 401
const HTTP_FORBIDDEN = 403
const HTTP_BAD_GATEWAY = 502

function classifyTopologyError(err: unknown, limited: boolean): { kind: ErrorKind; message: string } {
  if (err instanceof TopologyError) {
    if (err.status === HTTP_BAD_GATEWAY) return { kind: 'unreachable', message: err.message }
    if (err.status === HTTP_BAD_REQUEST) return { kind: 'invalid', message: err.message }
    if (err.status === HTTP_FORBIDDEN && limited) return { kind: 'forbidden', message: err.message }
  }
  return { kind: 'unknown', message: err instanceof Error ? err.message : 'Failed to load topology' }
}

// The graph on screen stays as it was; the next refresh lays out again.
function logLayoutError(err: unknown) {
  console.error('layout failed', err)
}

function namesNamespaces(search: string): boolean {
  return new URLSearchParams(search).has('namespace')
}

function reloadPage() {
  window.location.reload()
}

function App() {
  // Null until /api/me answers. With sign-in off, the default, it is
  // NO_SIGN_IN and nothing below about sessions or access applies.
  const [me, setMe] = useState<Me | null>(null)
  const [signedOut, setSignedOut] = useState<AccessGateReason | null>(null)
  // Signed in when the page opened, and not any more: the view stays, stale.
  const [sessionEnded, setSessionEnded] = useState(false)
  const limited = me?.limited ?? false
  const noNamespaces = me !== null && me.limited && !me.hasNamespaces
  const [linkedView] = useState(() => parseViewUrl(window.location.search))
  const [selectedNamespaces, setSelectedNamespaces] = useState(linkedView.namespaces)
  const [namespaces, setNamespaces] = useState<string[]>([])
  // Distinguishes "haven't heard back from /api/namespaces yet" from "heard
  // back, and it's empty" — the latter, combined with a zero-node topology
  // result, is the signal that neither source has traffic data (see the
  // empty-state rendering below), not merely that the current
  // namespace/protocol selection has no traffic right now.
  const [namespacesLoaded, setNamespacesLoaded] = useState(false)
  // The "all namespaces" sentinel value /api/topology?namespace= accepts,
  // sourced from /api/namespaces rather than hardcoded.
  const [allNamespacesValue, setAllNamespacesValue] = useState<string | null>(null)
  // When the namespace picker warns about a broad selection (issue #86),
  // from /api/config (--namespace-warn-threshold). 0 (off) until it loads,
  // so the UI never hardcodes a threshold of its own.
  const [namespaceWarnThreshold, setNamespaceWarnThreshold] = useState(0)
  const [errorThresholds, setErrorThresholds] = useState<ErrorThresholds>(DEFAULT_ERROR_THRESHOLDS)
  const [protocols, setProtocols] = useState<ProtocolFilterValue[]>([DEFAULT_PROTOCOL])
  const [protocol, setProtocol] = useState<ProtocolFilterValue>(linkedView.protocol)
  const [sources, setSources] = useState<SourceFilter[]>([])
  // Empty until either a ?source= URL override or /api/sources' `default`
  // field resolves it (see the fetchSources effect below) — unlike protocol,
  // there's no source value the frontend can assume is always valid before
  // hearing back from the backend, so this starts unset rather
  // than guessing "beyla".
  const [source, setSource] = useState<SourceFilter>(linkedView.source)
  const [defaultSource, setDefaultSource] = useState<SourceFilter>('')
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  // The top-level view: Graph keeps the pre-tabs experience (and is the
  // default), Overview is the cluster-wide summary.
  const [activeTab, setActiveTab] = useState<ViewTab>(linkedView.tab)
  // Overview's own cluster-wide topology response (namespace = the "all"
  // sentinel), fetched only while the Overview tab is active so the two tabs
  // never poll in parallel.
  const [overview, setOverview] = useState<OverviewState>({ status: 'loading' })
  const [overviewRetryToken, setOverviewRetryToken] = useState(0)
  // Overview can't fetch without the "all" sentinel and a source, so a failed
  // /api/namespaces or /api/sources is its error too, retried from there.
  const [namespacesError, setNamespacesError] = useState<string | null>(null)
  const [sourcesError, setSourcesError] = useState<string | null>(null)
  // Whether to load the graph yet: before /api/sources answers, the backend
  // would assume Beyla, and an Istio-only cluster would flash an empty view
  // (issue #145). Once it failed or took too long, that assumption is the best
  // there is, for good: a retry must not stop the graph again.
  const [sourcesOverdue, setSourcesOverdue] = useState(false)
  // Nor before /api/me: saved layouts may be another user's.
  const readyToLoad = (source !== '' || sourcesOverdue) && me !== null && !noNamespaces
  const [metadataRetryToken, setMetadataRetryToken] = useState(0)
  // Identifies the flow selected in either the table or the graph — see
  // flowId — so the two stay in sync no matter which one triggered it.
  const [selectedFlowId, setSelectedFlowId] = useState<string | null>(null)
  // The selected Workload node (issue #75), by workload ID — the same ID the
  // graph's nodes and Flow.source/target use, so it survives a background
  // refresh (which rebuilds every node object) as long as the workload is
  // still observed. App owns it rather than React Flow's per-node `selected`
  // flag; renderedNodes below derives that flag from it. Independent of
  // selectedFlowId: a workload and one of its flows can be selected at once.
  const [selectedWorkloadId, setSelectedWorkloadId] = useState<string | null>(null)
  // A selection from the URL (a link, or Back/Forward) that still has to be
  // checked against its graph; null once it has been. A failed load leaves it
  // waiting for a refresh to succeed.
  const [pendingSelection, setPendingSelection] = useState<ViewSelection | null>(
    linkedView.workload || linkedView.flow ? linkedView : null,
  )
  // A selection just restored from the URL still has to be brought into view.
  const [revealPending, setRevealPending] = useState(false)
  // How far out the last reveal had to zoom, if beyond the usual minimum: the
  // ends of a flow can be further apart than that shows.
  const [revealedZoom, setRevealedZoom] = useState(DEFAULT_MIN_ZOOM)
  const [linkNotice, setLinkNotice] = useState<string | null>(null)
  // Whether the URL named the selected namespaces, rather than leaving them to
  // the default, and what to say if some aren't the user's to see.
  const [namespacesLinked, setNamespacesLinked] = useState(() => namesNamespaces(window.location.search))
  const [namespaceNotice, setNamespaceNotice] = useState<string | null>(null)
  // Search (issue #77): the raw query, and the workload last stepped to with
  // Enter — an ID rather than an index, so a refresh that adds or drops
  // matches doesn't shift which one the next Enter moves on from.
  const [searchQuery, setSearchQuery] = useState('')
  const [searchCursor, setSearchCursor] = useState<string | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  // Focus mode (issue #77) around the selected workload; on by default,
  // toggled from the Workload panel along with its caller/dependency depth.
  const [focusMode, setFocusMode] = useState(() => (linkedView.workload ? linkedView.focus !== 'off' : loadFocusMode()))
  const [focusDepth, setFocusDepth] = useState(() =>
    linkedView.workload && linkedView.focus !== 'off' ? linkedView.focus : loadFocusDepth(),
  )
  const [flowInstance, setFlowInstance] = useState<ReactFlowInstance | null>(null)
  // The backend's --refresh-interval (see the /api/config effect below) sets
  // the default; ?refreshInterval=<ms> overrides it, same convention as
  // ?namespace=.
  const [refreshIntervalOverrideMs] = useState(() => parseRefreshInterval(window.location.search))
  const [refreshIntervalMs, setRefreshIntervalMs] = useState(
    refreshIntervalOverrideMs ?? DEFAULT_REFRESH_INTERVAL_MS,
  )
  const [paused, setPaused] = useState(false)
  const pauseButtonRef = useRef<HTMLButtonElement>(null)
  // For effects that must respect a pause without re-running on it.
  const held = paused || sessionEnded
  const heldRef = useRef(held)
  useEffect(() => {
    heldRef.current = held
  }, [held])
  // Background-refresh health per tab (issue #123): the header warns while
  // the active tab's refreshes keep failing.
  const [graphHealth, dispatchGraphHealth] = useReducer(refreshHealth, HEALTHY)
  const [overviewHealth, dispatchOverviewHealth] = useReducer(refreshHealth, HEALTHY)
  // A Retry is in flight: the button holds until it settles.
  const [graphRetrying, setGraphRetrying] = useState(false)
  const [overviewRetrying, setOverviewRetrying] = useState(false)
  // The user's preferred panel width, not clamped to the window: it is
  // clamped at render time (flowsPanelWidth below), so shrinking the window
  // or switching to the stacked phone layout and back keeps the saved width.
  const [preferredFlowsPanelWidth, setPreferredFlowsPanelWidth] = useState(loadFlowsPanelWidth)
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const stackedLayout = isStackedLayout(viewportWidth)
  const flowsPanelWidth = clampFlowsPanelWidth(preferredFlowsPanelWidth, viewportWidth)
  const [theme, setTheme] = useState<Theme>(loadTheme)
  // Only consulted when theme === 'system' (see resolveTheme) — tracked as
  // state, rather than read once, so an OS-level light/dark switch updates
  // the app live without needing a reload.
  const [systemPrefersDark, setSystemPrefersDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches,
  )
  const resolvedTheme = resolveTheme(theme, systemPrefersDark)
  const appRef = useRef<HTMLDivElement>(null)
  // Edge stroke color is set inline (React Flow edge style), which can't
  // reference a CSS custom property directly — so the selected-flow stroke
  // is read from --accent after each theme change instead of duplicating
  // its light/dark values by hand, keeping App.css the single source of
  // truth for the accent color.
  const [accentColor, setAccentColor] = useState(DEFAULT_ACCENT)
  const [bandArrangement, setBandArrangement] = useState<BandArrangement>(loadBandArrangement)
  // Display ▾ (issue #76): applied on top of the laid-out graph, never fed
  // into layout or the fetch, so changing one never re-runs either.
  const [displayOptions, setDisplayOptions] = useState<DisplayOptions>(() => {
    const saved = loadDisplayOptions()
    return hasViewParams(window.location.search) ? { ...saved, problemsOnly: linkedView.problemsOnly } : saved
  })
  // The header count filtering the flows table, if any.
  const [problemFilter, setProblemFilter] = useState<ProblemKind | null>(linkedView.problemFilter)
  // When "Show only problems" was last turned on with nothing to show.
  const [problemsNoticeAt, setProblemsNoticeAt] = useState<number | null>(null)
  // Persisted positions and edge routes (issues #43, #39) for the layout on
  // screen — see LayoutMemory. Routes are fed back into the next layout so an
  // edge keeps a route that still fits its persisted endpoints when ELK's
  // fresh one no longer does (selectRoutes in lib/layout.ts).
  const layoutMemoryRef = useRef<LayoutMemory>(EMPTY_LAYOUT_MEMORY)
  const [edgeRouting] = useState(() =>
    createEdgeRouting(routeInWorker, (routes) => {
      const memory = layoutMemoryRef.current
      layoutMemoryRef.current = { ...memory, routes: mergeRoutes(memory.routes, routes) }
      setState((prev) => (prev.status === 'ready' ? { ...prev, edges: withRoutes(prev.edges, routes) } : prev))
    }),
  )
  // The scope the Graph tab is showing ready, so switching to Overview and
  // back can refresh in place instead of discarding the selection and
  // layout. Cleared while a full load is in flight or after it failed, so
  // returning to a scope never reuses another scope's layout memory.
  const graphLoadedKey = useRef<string | null>(null)
  // Counts full loads, so a background refresh can tell that one has started
  // since. Not the key above: after a failed load there is none, and the
  // refresh that recovers from it must still count.
  const graphLoads = useRef(0)
  // Same idea for the Overview tab's cluster-wide response.
  const overviewLoadedKey = useRef<string | null>(null)
  // A layout run started under another set is redone or dropped, not drawn.
  const collapsedRef = useRef<ReadonlySet<string>>(new Set())
  // The newest graph accepted, so a Rearrange or collapse that was still
  // being laid out when it arrived ends up on it, not on the older one.
  const latestDataRef = useRef<{ graph: Graph; fetchedAt: number } | null>(null)
  // The graph pane: its size drives the 'auto' band shape (issue #81), and
  // it takes keyboard focus for panning and zooming.
  const canvasRef = useRef<HTMLElement>(null)
  const keepCanvasFocus = useKeepCanvasFocus(canvasRef)

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (event: MediaQueryListEvent) => setSystemPrefersDark(event.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (!appRef.current) return
    const value = getComputedStyle(appRef.current).getPropertyValue('--accent').trim()
    if (value) setAccentColor(value)
  }, [resolvedTheme])

  useEffect(() => {
    let cancelled = false
    checkSession().then((check) => {
      if (cancelled) return
      if (check.status === 'signed-out') {
        const hold = check.canSignIn ? signInHold() : 'unknown-user'
        if (hold === null) goToSignIn()
        else setSignedOut(hold)
        return
      }
      const next = check.status === 'known' ? check.me : NO_SIGN_IN
      claimSavedLayouts(next)
      setMe(next)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // A login proxy whose session ended can answer with anything, so a failure
  // that isn't a plain 401 is checked against /api/me.
  const signInOn = me !== null && me.mode !== 'none'
  // KubeLynx signs users in itself. Reloading gets a login proxy to do it.
  const ownSignIn = me?.mode === 'oidc' || signedOut === 'signed-out' || signedOut === 'not-kept'
  const signInAgain = ownSignIn ? goToSignIn : reloadPage
  const checkSignedOut = useCallback(
    async (err: unknown) => {
      if (!signInOn) return
      if (!(err instanceof TopologyError && err.status === HTTP_UNAUTHORIZED)) {
        const { status } = await checkSession()
        if (status !== 'signed-out' && status !== 'intercepted') return
      }
      setSessionEnded(true)
    },
    [signInOn],
  )

  useEffect(() => {
    let cancelled = false

    fetchConfig()
      .then((res) => {
        if (cancelled) return
        if (refreshIntervalOverrideMs === null && res.refreshIntervalMs > 0) {
          setRefreshIntervalMs(res.refreshIntervalMs)
        }
        if (res.namespaceWarnThreshold > 0) setNamespaceWarnThreshold(res.namespaceWarnThreshold)
        if (typeof res.errorWarnPercent === 'number' && typeof res.errorCriticalPercent === 'number') {
          setErrorThresholds({ warnPercent: res.errorWarnPercent, criticalPercent: res.errorCriticalPercent })
        }
      })
      .catch((err) => {
        // Not worth an error state: polling keeps the built-in default and
        // the namespace warning stays off.
        console.error('loading /api/config failed', err)
      })

    return () => {
      cancelled = true
    }
  }, [refreshIntervalOverrideMs])

  function handleThemeChange(next: Theme) {
    setTheme(next)
    saveTheme(next)
  }

  function handleBandArrangementChange(next: BandArrangement) {
    setBandArrangement(next)
    saveBandArrangement(next)
  }

  const handleDisplayOptionsChange = useCallback(
    (next: DisplayOptions) => {
      setDisplayOptions(next)
      // A link's problems view isn't this viewer's preference until they
      // toggle it themselves.
      const toggled = next.problemsOnly !== displayOptions.problemsOnly
      saveDisplayOptions(toggled ? next : { ...next, problemsOnly: loadDisplayOptions().problemsOnly })
      if (!next.problemsOnly) {
        setProblemsNoticeAt(null)
      } else if (!displayOptions.problemsOnly) {
        const problems =
          state.status === 'ready'
            ? problemFlowIds(state.view.graph.edges, errorThresholds, next.highlightPlaintext).size
            : 0
        setProblemsNoticeAt(problems === 0 ? Date.now() : null)
      }
    },
    [displayOptions.problemsOnly, state, errorThresholds],
  )

  useEffect(() => {
    if (problemsNoticeAt === null) return
    const id = setTimeout(() => setProblemsNoticeAt(null), PROBLEMS_NOTICE_MS)
    return () => clearTimeout(id)
  }, [problemsNoticeAt])

  useEffect(() => {
    if (linkNotice === null) return
    const id = setTimeout(() => setLinkNotice(null), LINK_NOTICE_MS)
    return () => clearTimeout(id)
  }, [linkNotice])

  useEffect(() => {
    if (namespaceNotice === null) return
    const id = setTimeout(() => setNamespaceNotice(null), LINK_NOTICE_MS)
    return () => clearTimeout(id)
  }, [namespaceNotice])

  useEffect(() => {
    let cancelled = false

    fetchNamespaces()
      .then((res) => {
        if (!cancelled) {
          setNamespaces(res.namespaces)
          setAllNamespacesValue(res.all)
          setNamespacesLoaded(true)
        }
      })
      .catch((err: unknown) => {
        console.error('failed to load namespaces', err)
        if (!cancelled) setNamespacesError(err instanceof Error ? err.message : 'Failed to load namespaces')
      })

    return () => {
      cancelled = true
    }
  }, [metadataRetryToken])

  useEffect(() => {
    let cancelled = false

    fetchProtocols()
      .then((res) => {
        if (!cancelled) setProtocols(res.protocols)
      })
      .catch((err: unknown) => {
        console.error('failed to load protocols', err)
      })

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    // Only stops the wait, not the request: a late answer still applies.
    const wait = setTimeout(() => setSourcesOverdue(true), SOURCES_WAIT_MS)

    fetchSources()
      .then((res) => {
        if (cancelled) return
        setSources(res.sources)
        setDefaultSource(res.default)
        // A ?source= URL override (or a selection already in flight) wins
        // over the backend's default — only fills in the default when
        // nothing has picked a source yet.
        setSource((prev) => prev || res.default)
      })
      .catch((err: unknown) => {
        console.error('failed to load sources', err)
        if (cancelled) return
        setSourcesError(err instanceof Error ? err.message : 'Failed to load sources')
        setSourcesOverdue(true)
      })
      .finally(() => clearTimeout(wait))

    return () => {
      cancelled = true
      clearTimeout(wait)
    }
  }, [metadataRetryToken])

  const namespaceParam = selectedNamespaces.join(',')

  // The canvas's current size in screen pixels; the window's as a fallback
  // before it has mounted.
  const canvasSize = useCallback((): Size => {
    const rect = canvasRef.current?.getBoundingClientRect()
    return rect && rect.width > 0 && rect.height > 0
      ? { width: rect.width, height: rect.height }
      : { width: window.innerWidth, height: window.innerHeight }
  }, [])

  // Identifies the Graph tab's loaded view. A background refresh keeps the
  // same key; a namespace/protocol/source/band change (or the first load)
  // gets a full one.
  const graphScopeKey = `${namespaceParam}|${protocol}|${source}|${bandArrangement}`

  // A failed background refresh doesn't replace the last-rendered graph with
  // an error screen — it just logs and leaves the graph as-is; the
  // unreachable/invalid/empty states above only ever come from the initial
  // (or namespace/protocol/band-arrangement-change-triggered) load.
  const refreshInBackground = useCallback(
    (cancelledRef: { current: boolean }): Promise<void> => {
      if (!readyToLoad) return Promise.resolve()
      const load = graphLoads.current
      const outdated = () => cancelledRef.current || graphLoads.current !== load
      return loadTopology(namespaceParam, protocol, source, bandArrangement, canvasSize(), layoutMemoryRef, collapsedRef)
        .then(({ memory, collapsed, ...result }) => {
          if (outdated() || collapsedRef.current !== collapsed) return
          layoutMemoryRef.current = memory
          latestDataRef.current = { graph: result.graph, fetchedAt: result.fetchedAt }
          saveLayoutMemory(namespaceParam, memory)
          graphLoadedKey.current = graphScopeKey
          setState((prev) => ({
            status: 'ready',
            scope: graphScopeKey,
            ...result,
            nodes:
              prev.status === 'ready'
                ? keepUnchangedNodes(prev.nodes, keepDraggedPositions(prev.nodes, result.nodes))
                : result.nodes,
          }))
          dispatchGraphHealth('succeeded')
        })
        .catch((err: unknown) => {
          console.error('background topology refresh failed', err)
          // Same guard as success: a refresh that outlived its scope says
          // nothing about the view now on screen.
          if (outdated()) return
          dispatchGraphHealth('failed')
          void checkSignedOut(err)
        })
    },
    [namespaceParam, protocol, source, readyToLoad, bandArrangement, graphScopeKey, canvasSize, checkSignedOut],
  )

  useEffect(() => {
    if (activeTab !== 'graph' || !readyToLoad) return
    // The Graph tab stays mounted (hidden) while Overview shows, so its
    // state, selection and layout survive the switch. The same scope only
    // needs a quiet refresh on return; a scope changed while Overview was
    // showing needs a fresh load. Paused, the view holds still: no refresh
    // on return either (issue #123).
    if (graphLoadedKey.current === graphScopeKey) {
      if (!heldRef.current) refreshInBackground({ current: false })
      return
    }

    let cancelled = false
    graphLoadedKey.current = null
    graphLoads.current++
    setState({ status: 'loading' })
    dispatchGraphHealth('reset')
    setSelectedFlowId(null)
    setSelectedWorkloadId(null)
    setRevealPending(false)
    setRevealedZoom(DEFAULT_MIN_ZOOM)
    edgeRouting.reset()
    // Persisted positions are per namespace scope *and* (resolved) band
    // arrangement (see positionScopeKey), so switching arrangement re-lays
    // out (issue #51); loadTopology reads them for whichever scope applies.
    // The shape this scope was last shown in is preferred, so a reload
    // lands on the same grid (and the positions dragged in it) unless the
    // canvas has changed enough to make another one clearly better.
    layoutMemoryRef.current = { ...EMPTY_LAYOUT_MEMORY, shapeKey: loadBandShape(namespaceParam) }
    collapsedRef.current = loadCollapsedNamespaces(namespaceParam)

    loadTopology(namespaceParam, protocol, source, bandArrangement, canvasSize(), layoutMemoryRef, collapsedRef)
      .then(({ memory, collapsed, ...result }) => {
        if (cancelled || collapsedRef.current !== collapsed) return
        layoutMemoryRef.current = memory
        latestDataRef.current = { graph: result.graph, fetchedAt: result.fetchedAt }
        saveLayoutMemory(namespaceParam, memory)
        graphLoadedKey.current = graphScopeKey
        setState({ status: 'ready', scope: graphScopeKey, ...result })
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({ status: 'error', scope: graphScopeKey, ...classifyTopologyError(err, limited) })
          void checkSignedOut(err)
        }
      })

    return () => {
      cancelled = true
    }
  }, [activeTab, graphScopeKey, namespaceParam, protocol, source, readyToLoad, limited, bandArrangement, canvasSize, refreshInBackground, edgeRouting, checkSignedOut])

  // After the graph is on screen, so routing never holds it up.
  useEffect(() => {
    edgeRouting.update(state.status === 'ready' ? state : null)
  }, [edgeRouting, state])

  // A link, or the default namespace, can name namespaces a limited user has no
  // access to. Asked for again with the rest, or with the user's first one.
  const forbidden = state.status === 'error' && state.kind === 'forbidden' && state.scope === graphScopeKey
  if (forbidden && namespacesLoaded && allNamespacesValue !== null) {
    const allowed = allowedSelection(selectedNamespaces, namespaces, allNamespacesValue)
    // The same again would only be refused again.
    if (allowed.join(',') !== namespaceParam) {
      const dropped = selectedNamespaces.filter((ns) => !allowed.includes(ns)).length
      setState({ status: 'loading' })
      setSelectedNamespaces(allowed)
      if (namespacesLinked && dropped > 0) setNamespaceNotice(hiddenNamespacesNotice(dropped))
    }
  }

  const findingNamespaces = forbidden && !namespacesLoaded && !namespacesError

  // Checked only against the graph the URL asked for. Without a source that
  // isn't final yet: a late /api/sources answer reloads the graph.
  // Adjusted during render, so Back never paints the previous selection.
  const graphSettled = state.status === 'ready' && state.scope === graphScopeKey
  if (pendingSelection && state.status === 'ready' && graphSettled && (source || sourcesError)) {
    const { graph, view } = state
    const { workload, flow, notice } = resolveSelection(
      pendingSelection,
      (id) => graph.nodes.some((node) => node.id === id && !node.masked),
      (id) => view.merged.has(id) || graph.edges.some((edge) => flowId(edge) === id),
    )
    setSelectedWorkloadId(workload)
    setSelectedFlowId(flow)
    setLinkNotice(notice)
    setPendingSelection(null)
    setRevealPending(workload !== null || flow !== null)
  }

  const { workload: urlWorkload, flow: urlFlow } = pendingSelection ?? {
    workload: selectedWorkloadId,
    flow: selectedFlowId,
  }
  const urlView = useMemo<ViewState>(
    () => ({
      namespaces: namespaceParam.split(','),
      protocol,
      source,
      tab: activeTab,
      workload: urlWorkload,
      flow: urlFlow,
      focus: focusMode ? focusDepth : 'off',
      problemsOnly: displayOptions.problemsOnly,
      problemFilter,
    }),
    [namespaceParam, protocol, source, activeTab, urlWorkload, urlFlow, focusMode, focusDepth, displayOptions, problemFilter],
  )
  // Back/Forward: a change of scope reloads the graph as usual, and a
  // selection alone is checked against the one on screen without a fetch.
  useViewUrl(urlView, defaultSource, graphSettled && pendingSelection === null, (next) => {
    setSelectedNamespaces(next.namespaces)
    setNamespacesLinked(namesNamespaces(window.location.search))
    setNamespaceNotice(null)
    setProtocol(next.protocol)
    setSource(next.source || defaultSource)
    setActiveTab(next.tab)
    setPendingSelection({ workload: next.workload, flow: next.flow })
    if (next.workload) {
      setFocusMode(next.focus !== 'off')
      if (next.focus !== 'off') setFocusDepth(next.focus)
    }
    setDisplayOptions((prev) => ({ ...prev, problemsOnly: next.problemsOnly }))
    setProblemFilter(next.problemFilter)
  })

  const documentVisible = useDocumentVisible()
  const wasVisibleRef = useRef(documentVisible)

  // Polls /api/topology on refreshIntervalMs while the Graph tab is active,
  // not paused and the browser tab is visible (refreshing at once when it
  // comes back), updating the rendered graph in place without disturbing
  // the current LoadState — separate from the effect above so toggling
  // `paused` never re-triggers the initial loading transition and the
  // last-rendered graph stays put. Switching to Overview stops this loop, so
  // only one tab polls at a time.
  useEffect(() => {
    const resumed = documentVisible && !wasVisibleRef.current
    wasVisibleRef.current = documentVisible
    if (activeTab !== 'graph' || held || !documentVisible) return

    const cancelledRef = { current: false }
    if (resumed && graphLoadedKey.current === graphScopeKey) refreshInBackground(cancelledRef)
    const id = setInterval(() => refreshInBackground(cancelledRef), refreshIntervalMs)

    return () => {
      cancelledRef.current = true
      clearInterval(id)
    }
  }, [activeTab, refreshIntervalMs, held, documentVisible, graphScopeKey, refreshInBackground])

  // Overview's cluster-wide fetch: the same /api/topology response, with the
  // "all namespaces" sentinel and no protocol scoping, only while the
  // Overview tab is active. Like the graph's refresh, a failed background
  // poll keeps the last numbers instead of replacing them with an error.
  const overviewScopeKey = `${source}|${allNamespacesValue ?? ''}`
  const overviewRetryRef = useRef(overviewRetryToken)

  useEffect(() => {
    // Read before the early return, so a Retry is seen exactly once.
    const retried = overviewRetryToken !== overviewRetryRef.current
    overviewRetryRef.current = overviewRetryToken
    if (activeTab !== 'overview' || !allNamespacesValue || !source || !documentVisible || !me || sessionEnded) {
      // The Retry was taken but nothing will load to answer it: don't hold
      // the button. (Retry only shows on a visible, loaded Overview, so this
      // is a guard, not a path the UI reaches.)
      if (retried) setOverviewRetrying(false)
      return
    }

    let cancelled = false
    // This run's load answers a Retry: if the run is cancelled (pause, tab or
    // visibility change) before it settles, Retry must not stay held.
    let retryPending = false
    const allNamespaces = allNamespacesValue
    const fullLoad = overviewLoadedKey.current !== overviewScopeKey
    if (fullLoad) {
      overviewLoadedKey.current = null
      setOverview({ status: 'loading' })
      dispatchOverviewHealth('reset')
    }

    async function load(background: boolean) {
      try {
        const graph = await fetchTopology(allNamespaces, 'all', source)
        if (cancelled) return
        overviewLoadedKey.current = overviewScopeKey
        setOverview({ status: 'ready', graph, fetchedAt: Date.now() })
        dispatchOverviewHealth('succeeded')
      } catch (err: unknown) {
        if (cancelled) return
        void checkSignedOut(err)
        if (background) {
          console.error('background cluster overview refresh failed', err)
          dispatchOverviewHealth('failed')
          return
        }
        setOverview({
          status: 'error',
          message: err instanceof Error ? err.message : 'Failed to load the cluster overview',
        })
      } finally {
        retryPending = false
        if (!cancelled) setOverviewRetrying(false)
      }
    }

    // Paused, the view holds still (issue #123): only a first load or an
    // explicit Retry fetches; returning to the tab, the browser tab showing
    // again or a new interval does not, so the failure count can't move.
    if (fullLoad || retried || !paused) {
      retryPending = retried
      load(!fullLoad)
    }
    const stop = () => {
      cancelled = true
      if (retryPending) setOverviewRetrying(false)
    }
    if (paused) return stop

    const id = setInterval(() => load(true), refreshIntervalMs)
    return () => {
      stop()
      clearInterval(id)
    }
  }, [
    activeTab,
    allNamespacesValue,
    documentVisible,
    overviewScopeKey,
    overviewRetryToken,
    paused,
    refreshIntervalMs,
    source,
    me,
    sessionEnded,
    checkSignedOut,
  ])

  const summary = useMemo(() => {
    if (state.status !== 'ready') return null
    return `${state.graph.nodes.filter((node) => !node.masked).length} workloads · ${state.graph.edges.length} flows`
  }, [state])

  const { edgeLabels, highlightPlaintext, problemsOnly } = displayOptions
  // Counted over every flow (what the flows table lists), so a count and the
  // table it filters always agree.
  const issues = useMemo(
    () => issuesSummary(state.status === 'ready' ? state.graph.edges : [], source, errorThresholds, highlightPlaintext),
    [state, source, errorThresholds, highlightPlaintext],
  )
  // A count the source can't report (e.g. after switching to Beyla) no
  // longer filters anything.
  const activeProblemFilter = problemFilter && issues[problemFilter] !== null ? problemFilter : null
  const problemFlows = useMemo(() => {
    if (state.status !== 'ready' || !activeProblemFilter) return null
    return state.graph.edges.filter((flow) =>
      matchesProblemFilter(flow, activeProblemFilter, errorThresholds, highlightPlaintext),
    )
  }, [state, activeProblemFilter, errorThresholds, highlightPlaintext])
  // Drawn edges, so merged edges are judged by their underlying flows.
  const problemEdgeIds = useMemo(
    () =>
      problemsOnly && state.status === 'ready'
        ? problemFlowIds(state.view.graph.edges, errorThresholds, highlightPlaintext)
        : null,
    [problemsOnly, state, errorThresholds, highlightPlaintext],
  )

  const selectedFlow = useMemo(() => {
    if (state.status !== 'ready' || !selectedFlowId) return null
    return (
      state.graph.edges.find((flow) => flowId(flow) === selectedFlowId) ?? state.view.merged.get(selectedFlowId) ?? null
    )
  }, [state, selectedFlowId])

  const renderedSelection = useMemo(
    () =>
      state.status === 'ready'
        ? {
            workload: renderedNodeId(state.view, selectedWorkloadId),
            flow: renderedFlowId(state.view, selectedFlowId),
            merged: mergedFlowFor(state.view, selectedFlowId),
          }
        : { workload: selectedWorkloadId, flow: selectedFlowId, merged: null },
    [state, selectedWorkloadId, selectedFlowId],
  )

  // As drawn: a Workload in a collapsed namespace is that namespace's box.
  const revealNodeIds = useMemo(() => {
    if (!revealPending || state.status !== 'ready') return null
    const ids = [selectedWorkloadId, selectedFlow?.source, selectedFlow?.target]
    return [...new Set(ids.flatMap((id) => renderedNodeId(state.view, id ?? null) ?? []))]
  }, [revealPending, state, selectedWorkloadId, selectedFlow])
  const handleRevealed = useCallback((zoom: number) => {
    setRevealPending(false)
    setRevealedZoom((lowest) => Math.min(lowest, zoom))
  }, [])

  const selectedWorkload = useMemo(() => {
    if (state.status !== 'ready' || !selectedWorkloadId) return null
    return state.graph.nodes.find((workload) => workload.id === selectedWorkloadId) ?? null
  }, [state, selectedWorkloadId])

  // Everything search, focus mode and flow selection dim, in one place (see
  // lib/graphEmphasis.ts). Recomputed from the latest graph, so it follows
  // workloads appearing or disappearing on a background refresh.
  const emphasis = useMemo(() => {
    if (state.status !== 'ready') return null
    return graphEmphasis(
      state.view.graph,
      searchQuery,
      renderedSelection.workload,
      renderedSelection.flow,
      focusMode,
      problemEdgeIds,
      focusDepth,
    )
  }, [state, searchQuery, renderedSelection, focusMode, problemEdgeIds, focusDepth])
  const searchMatchIds = useMemo(() => new Set(emphasis?.matches ?? []), [emphasis])

  // React Flow's `selected` flag and the dim/match classes are derived here
  // rather than stored in state.nodes: a background refresh replaces every
  // node object, and selection or dimming must never feed back into layout
  // or persisted positions. Dimming is a class (opacity in App.css), so it
  // can't move or resize anything. Namespace bands are containers and are
  // never dimmed.
  const renderedNodes = useMemo(() => {
    if (state.status !== 'ready') return []
    const litNodes = emphasis?.litNodes ?? null
    if (!selectedWorkloadId && !litNodes) return state.nodes
    return state.nodes.map((node) => {
      if (node.type !== 'workload') return node
      const classes = []
      if (litNodes && !litNodes.has(node.id)) classes.push('is-dimmed')
      if (searchMatchIds.has(node.id)) classes.push('is-match')
      const styled = withClass(node, classes.length ? classes.join(' ') : undefined)
      return node.id === selectedWorkloadId ? { ...styled, selected: true } : styled
    })
  }, [state, emphasis, searchMatchIds, selectedWorkloadId])

  // Flows the low-traffic cutoff takes off the canvas (recomputed on every
  // refresh, per Flow.metric — see hiddenFlowIds). They stay in the flows
  // table, marked, with a count; a hidden flow selected from there is drawn
  // anyway so the selection is never invisible.
  const hiddenFlows = useMemo(
    () => (state.status === 'ready' ? hiddenFlowIds(state.graph.edges, displayOptions.lowTrafficCutoff) : new Set<string>()),
    [state, displayOptions.lowTrafficCutoff],
  )
  // Merged edges rank as one flow here.
  const hiddenEdges = useMemo(
    () =>
      state.status === 'ready' && state.view.graph !== state.graph
        ? hiddenFlowIds(state.view.graph.edges, displayOptions.lowTrafficCutoff)
        : hiddenFlows,
    [state, hiddenFlows, displayOptions.lowTrafficCutoff],
  )

  const renderedEdges = useMemo(() => {
    if (state.status !== 'ready') return []
    // The low-traffic cutoff (#76) removes edges first; emphasis (#77) then
    // dims what's left. A hidden flow that's selected is drawn anyway.
    const selectedEdgeId = renderedSelection.flow
    const edges =
      hiddenEdges.size === 0 ? state.edges : state.edges.filter((edge) => !hiddenEdges.has(edge.id) || edge.id === selectedEdgeId)
    const litEdges = emphasis?.litEdges ?? null
    if (!litEdges) return edges
    return edges.map((edge) => {
      if (edge.id === selectedEdgeId) {
        return {
          ...edge,
          selected: true,
          zIndex: 1,
          // FloatingEdge's direction marks follow this stroke too.
          style: { ...edge.style, stroke: accentColor },
        }
      }
      // A selected flow is accented and the rest recede, so a selection made
      // from the table (which has no notion of edge geometry) is still
      // visible on the graph. .is-dimmed sits on the edge's <g>, so the line, #79's chevron and
      // arrowhead, the label and the traffic dots all recede together.
      const dimmed = withClass(edge, litEdges.has(edge.id) ? undefined : 'is-dimmed')
      return selectedEdgeId ? { ...dimmed, selected: false } : dimmed
    })
  }, [state, hiddenEdges, emphasis, renderedSelection, accentColor])

  // Not renderedEdges, which also draws a hidden flow while it's selected:
  // selecting one must not flip the animation.
  const drawnFlows = state.status === 'ready' ? state.edges.length - hiddenEdges.size : null
  const autoAnimation = useAutoAnimation(drawnFlows)
  const trafficAnimation = animatesTraffic(displayOptions.trafficAnimation, autoAnimation)
  const edgeDisplay = useMemo(
    () => ({ edgeLabels, trafficAnimation, highlightPlaintext, errorThresholds }),
    [edgeLabels, trafficAnimation, highlightPlaintext, errorThresholds],
  )
  // The mTLS legend (issues #90, #105) lists the security styles of the
  // edges actually drawn — none for Beyla, whose flows carry no
  // Flow.security, so no legend at all there.
  const renderedFlows = useMemo(() => renderedEdges.map((edge) => edge.data?.flow as Flow | undefined), [renderedEdges])
  const securityLegendStyles = useMemo(
    () => legendStyles(renderedFlows, highlightPlaintext),
    [renderedFlows, highlightPlaintext],
  )
  const errorLegendRows = useMemo(
    () => errorLegendSeverities(renderedFlows, errorThresholds),
    [renderedFlows, errorThresholds],
  )

  const searchCurrentIndex = searchCursor ? (emphasis?.matches.indexOf(searchCursor) ?? -1) : -1

  function handleSearchQueryChange(query: string) {
    setSearchQuery(query)
    setSearchCursor(null)
  }

  // Enter / Shift+Enter: select the next or previous match through the same
  // entry point a click uses, and bring it into view. Viewport only — no
  // node moves, so persisted positions and ELK routes stay as they are.
  function stepSearch(direction: 1 | -1) {
    const matches = emphasis?.matches ?? []
    if (matches.length === 0) return
    const from = searchCursor ? matches.indexOf(searchCursor) : -1
    const index =
      from < 0 ? (direction === 1 ? 0 : matches.length - 1) : (from + direction + matches.length) % matches.length
    const id = matches[index]
    setSearchCursor(id)
    selectWorkload(id)
    const node = flowInstance?.getInternalNode(id)
    if (!flowInstance || !node) return
    const width = node.measured.width ?? 0
    const height = node.measured.height ?? 0
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    flowInstance.setCenter(
      node.internals.positionAbsolute.x + width / 2,
      node.internals.positionAbsolute.y + height / 2,
      {
        zoom: Math.max(flowInstance.getZoom(), JUMP_MIN_ZOOM),
        duration: reduceMotion ? 0 : JUMP_DURATION_MS,
      },
    )
  }

  // A selection still waiting on a link's graph doesn't follow the user to
  // another one, just as a made selection doesn't.
  function changeScope<T>(apply: (next: T) => void) {
    return (next: T) => {
      setPendingSelection(null)
      apply(next)
    }
  }

  function currentLink(): string {
    const { origin, pathname, search, hash } = window.location
    return `${origin}${pathname}${shareableSearch(urlView, search, defaultSource)}${hash}`
  }

  function handleFocusModeChange(on: boolean) {
    setFocusMode(on)
    saveFocusMode(on)
  }

  function handleFocusDepthChange(depth: FocusDepth) {
    setFocusDepth(depth)
    saveFocusDepth(depth)
  }

  // Filtering by a count shows the full flows table, so it closes a workload
  // panel or merged-edge list that would otherwise stand in its place.
  function toggleProblemFilter(kind: ProblemKind) {
    if (activeProblemFilter === kind) {
      setProblemFilter(null)
      return
    }
    setProblemFilter(kind)
    setSelectedWorkloadId(null)
    if (renderedSelection.merged) setSelectedFlowId(null)
  }

  function toggleSelectedFlow(id: string) {
    setSelectedFlowId((prev) => (prev === id ? null : id))
  }

  // The one entry point for selecting a workload — node click, keyboard
  // (Enter/Space on a focused node), and #77's search (Enter) all go through
  // it. A selected flow survives only if it belongs to the new workload.
  function selectWorkload(id: string) {
    if (isCollapsedNodeId(id) || id === MASKED_NODE_ID) return
    setSelectedWorkloadId(id)
    if (state.status !== 'ready') return
    setSelectedFlowId((prev) => {
      if (!prev) return prev
      const flow = state.graph.edges.find((f) => flowId(f) === prev)
      return flow && touchesWorkload(flow, id) ? prev : null
    })
  }

  const clearSelection = useCallback(() => {
    setSelectedWorkloadId(null)
    setSelectedFlowId(null)
  }, [])

  // A click on an edge, or Enter/Space on a focused one.
  function activateEdge(edge: Edge) {
    toggleSelectedFlow(edge.id)
    // Picking a flow elsewhere on the graph leaves the workload's panel;
    // one of its own flows keeps it open, with the flow detail beneath.
    const workload = renderedSelection.workload
    if (workload && edge.source !== workload && edge.target !== workload) {
      setSelectedWorkloadId(null)
    }
  }

  function handleEdgeClick(_event: unknown, edge: Edge) {
    activateEdge(edge)
  }

  // React Flow reports these keys only as an edge change, which a click sends
  // too, just before onEdgeClick: listening for it would toggle every click
  // twice. So they are read here, for its edges and DetouringEdges' alike.
  function handleEdgeKeyDown(event: React.KeyboardEvent<HTMLElement>): boolean {
    if (event.key !== 'Enter' && event.key !== ' ') return false
    if (event.ctrlKey || event.metaKey || event.altKey) return false
    const id = event.target instanceof Element && event.target.closest('.react-flow__edge')?.getAttribute('data-id')
    const edge = id && renderedEdges.find((e) => e.id === id)
    if (!edge) return false
    event.preventDefault()
    // A held key would flip the selection, and add to the history, over and over.
    if (!event.repeat) activateEdge(edge)
    return true
  }

  // Escape peels back one layer per press: the search first, then the
  // selection, then a flows-table filter from the issues summary. `/` jumps
  // to search and P toggles "Show only problems" unless the user is typing.
  const hasSelection = selectedWorkloadId !== null || selectedFlowId !== null
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (activeTab !== 'graph' || event.defaultPrevented) return
      if (event.key === 'Escape') {
        if (searchQuery) {
          setSearchQuery('')
          setSearchCursor(null)
        } else if (hasSelection) {
          clearSelection()
        } else {
          setProblemFilter(null)
        }
        return
      }
      if (isTextEntry(event.target)) return
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      } else if (isProblemsViewKey(event)) {
        event.preventDefault()
        handleDisplayOptionsChange({ ...displayOptions, problemsOnly: !displayOptions.problemsOnly })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeTab, clearSelection, searchQuery, hasSelection, displayOptions, handleDisplayOptionsChange])

  // Conservative by construction: while /api/namespaces hasn't resolved yet
  // (or failed), this stays false, so a zero-node topology result renders as
  // the less-alarming "no traffic right now" rather than risking a false
  // "misconfigured" warning.
  // A limited user's own namespaces being quiet says nothing about the setup.
  const noTrafficEverObserved = !limited && namespacesLoaded && namespaces.length === 0
  const hasGraph = state.status === 'ready' && state.nodes.length > 0
  const cullOffscreen = renderedNodes.length > CULL_ABOVE_NODES

  // Drags widen the panel toward the left (the handle sits on its left
  // edge), so a decreasing clientX as the pointer moves left translates to
  // an increasing width — the reverse of a handle on the right edge. Only
  // mouseup persists to localStorage — writing on every mousemove would
  // otherwise hit storage dozens of times per drag for no benefit, since
  // only the final width matters for restoring it later.
  function handleResizeStart(startEvent: React.MouseEvent) {
    startEvent.preventDefault()
    const startX = startEvent.clientX
    const startWidth = flowsPanelWidth
    let latestWidth = startWidth

    function onMouseMove(moveEvent: MouseEvent) {
      latestWidth = clampFlowsPanelWidth(startWidth + (startX - moveEvent.clientX), window.innerWidth)
      setPreferredFlowsPanelWidth(latestWidth)
    }

    function onMouseUp() {
      saveFlowsPanelWidth(latestWidth)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }

    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
  }

  // Mirrors the drag direction: ArrowLeft moves the handle left (widens the
  // panel), ArrowRight moves it right (narrows it) — matching a role=
  // "separator" control's expected keyboard operability.
  function handleResizeKeyDown(event: React.KeyboardEvent) {
    let delta = 0
    if (event.key === 'ArrowLeft') delta = FLOWS_PANEL_RESIZE_STEP
    else if (event.key === 'ArrowRight') delta = -FLOWS_PANEL_RESIZE_STEP
    else return

    event.preventDefault()
    const width = clampFlowsPanelWidth(flowsPanelWidth + delta, window.innerWidth)
    setPreferredFlowsPanelWidth(width)
    saveFlowsPanelWidth(width)
  }

  function handleTogglePause() {
    if (paused) {
      // Resuming restarts the active tab's polling loop — refresh right away
      // rather than leaving the user staring at stale data until the next
      // tick. Overview's own effect re-runs on the paused change; only the
      // graph needs this explicit refresh, which also re-runs its layout.
      if (activeTab === 'graph') refreshInBackground({ current: false })
    }
    setPaused((p) => !p)
  }

  const overviewBlockedBy = namespacesError ?? (source ? null : sourcesError)
  const overviewView: OverviewState = overviewBlockedBy
    ? { status: 'error', message: overviewBlockedBy }
    : sessionEnded && overview.status !== 'ready'
      ? { status: 'error', message: 'Your session has ended.' }
      : overview

  function handleOverviewRetry() {
    if (sessionEnded) {
      signInAgain()
      return
    }
    if (overviewBlockedBy) {
      setNamespacesError(null)
      setSourcesError(null)
      setMetadataRetryToken((token) => token + 1)
      return
    }
    setOverviewRetrying(true)
    setOverviewRetryToken((token) => token + 1)
  }

  // Not cancellable like the polling loop's refreshes: a scope change while
  // it is in flight is caught by refreshInBackground's collapsedRef guard
  // (each scope load sets a fresh collapsed set), which drops its result.
  function handleGraphRetry() {
    setGraphRetrying(true)
    void refreshInBackground({ current: false }).finally(() => setGraphRetrying(false))
  }

  // Keeps drags smooth (React Flow's own drag interaction needs position
  // changes reflected back into the controlled `nodes` prop as they
  // happen), but only final positions — a drop, or an arrow key press —
  // get persisted, so a drag-in-progress doesn't hit storage every frame.
  // syncNamespaceBands keeps bands and workloads together on every change:
  // dragging a band moves its workloads, dragging a workload re-fits its band.
  //
  // Select changes never reach state.nodes: selection lives in
  // selectedWorkloadId (see renderedNodes). A select:true — from a click
  // (selectNodesOnDrag is off, so a drag never selects) or Enter/Space on a
  // focused node — selects that workload; React Flow's select:false
  // side-effects (pane or edge clicks) are ignored, since onPaneClick,
  // handleEdgeClick and Escape already decide deselection explicitly.
  function handleNodesChange(changes: NodeChange[]) {
    const selected = changes.findLast((change) => change.type === 'select' && change.selected)
    if (selected && selected.type === 'select') selectWorkload(selected.id)
    const layoutChanges = changes.filter((change) => change.type !== 'select')
    if (layoutChanges.length === 0) return
    const settled = layoutChanges.flatMap((change) =>
      change.type === 'position' && !change.dragging && change.position ? [{ id: change.id, position: change.position }] : [],
    )
    if (settled.length > 0) persistMoved(settled)
    setState((prev) => {
      if (prev.status !== 'ready') return prev
      const nodes = applyNodeChanges(layoutChanges, prev.nodes)
      return { ...prev, nodes: syncNamespaceBands(prev.nodes, nodes) }
    })
  }

  // Persists a new position immediately (issue #43): it's merged into
  // the same known-positions map a background refresh reads from, so the
  // very next poll reuses it instead of running that node back through
  // auto-layout.
  // A dropped namespace band persists every workload it carried. `state` may
  // lag the final drag frame by one render, so members are shifted by the
  // band's remaining delta rather than read as-is.
  function persistMoved(movedNodes: Pick<Node, 'id' | 'position'>[]) {
    if (state.status !== 'ready') return
    const positions: NodePositionMap = {}
    for (const { id, position } of movedNodes) {
      const node = state.nodes.find((n) => n.id === id)
      // A refresh can take it away in the middle of a drag.
      if (!node) continue
      if (node.type !== 'namespaceBand') {
        positions[id] = position
        continue
      }
      const namespace = (node.data as NamespaceBandData).namespace
      const dx = position.x - node.position.x
      const dy = position.y - node.position.y
      for (const member of state.nodes) {
        if (member.type !== 'workload' || (member.data as WorkloadNodeData).workload.namespace !== namespace) continue
        positions[member.id] = { x: member.position.x + dx, y: member.position.y + dy }
      }
    }
    const memory = layoutMemoryRef.current
    const moved = carryHiddenMembers(memory.positions, positions, state.graph, state.view)
    layoutMemoryRef.current = { ...memory, positions: { ...memory.positions, ...moved } }
    if (memory.scope) saveNodePositions(memory.scope, layoutMemoryRef.current.positions)
  }

  // Discards every persisted position for the current scope and re-lays-out
  // the graph already in hand from scratch, then persists the fresh
  // auto-layout as the new baseline so it, in turn, stays stable across the
  // next refresh. 'auto' re-picks its band shape for the canvas as it is
  // now (no preference for the old one), so Rearrange after resizing the
  // window also re-fits the arrangement.
  function handleRearrange() {
    if (state.status !== 'ready') return
    const loadedScope = state.scope
    layoutLatest(
      () => ({ data: latestDataRef.current!, collapsed: collapsedRef.current }),
      async ({ data, collapsed }) => {
        const view = collapseGraph(data.graph, collapsed)
        return { view, plan: await planLayout(view.graph, bandArrangement, canvasSize(), null, workloadPorts(data.graph)) }
      },
      (a, b) => a.data === b.data && a.collapsed === b.collapsed,
    ).then(({ input: { data, collapsed }, result: { view, plan } }) => {
      if (graphLoadedKey.current !== graphScopeKey || collapsedRef.current !== collapsed) return
      const { nodes, edges, positions, routes } = finishLayout(plan)
      // Only now is it safe to forget the old positions.
      if (layoutMemoryRef.current.scope) clearNodePositions(layoutMemoryRef.current.scope)
      const scope = positionScopeKey(namespaceParam, plan.arrangementKey)
      clearNodePositions(scope)
      layoutMemoryRef.current = { scope, shapeKey: plan.shapeKey, positions: positionsToRecord(positions), routes }
      saveLayoutMemory(namespaceParam, layoutMemoryRef.current)
      edgeRouting.reset()
      // A new set, so a layout planned for the old arrangement is redone.
      collapsedRef.current = new Set(collapsed)
      setState({ status: 'ready', scope: loadedScope, nodes, edges, view, graph: data.graph, fetchedAt: data.fetchedAt })
    }).catch(logLayoutError)
  }

  function handleCollapsedChange(next: ReadonlySet<string>) {
    collapsedRef.current = next
    saveCollapsedNamespaces(namespaceParam, next)
    if (state.status !== 'ready') return
    const { scope } = state
    layoutLatest(
      () => latestDataRef.current!,
      ({ graph }) => layoutTopology(graph, namespaceParam, bandArrangement, canvasSize(), layoutMemoryRef, next),
    ).then(({ input: { fetchedAt }, result: { memory, ...result } }) => {
      if (collapsedRef.current !== next) return
      edgeRouting.reset()
      layoutMemoryRef.current = memory
      saveLayoutMemory(namespaceParam, memory)
      setState({ status: 'ready', scope, ...result, fetchedAt })
    }).catch(logLayoutError)
  }

  const graphNamespaces =
    state.status === 'ready' ? Array.from(new Set(state.graph.nodes.flatMap((n) => (n.masked ? [] : n.namespace)))).sort() : []
  const collapseControls: NamespaceCollapseControls = {
    collapsed: state.status === 'ready' ? state.view.collapsed : new Map(),
    canFocus: graphNamespaces.length > 1,
    isFocused: (namespace) => isFocusedNamespace(graphNamespaces, collapsedRef.current, namespace),
    onToggle: (namespace) => handleCollapsedChange(toggleCollapsed(collapsedRef.current, namespace)),
    onFocus: (namespace) => handleCollapsedChange(focusNamespace(graphNamespaces, collapsedRef.current, namespace)),
  }

  // Keyboard navigation on the focused canvas (issue #81, replacing the
  // on-canvas pan arrows): arrows pan, + / - zoom, 0 fits. Keys aimed at a
  // workload (React Flow moves a focused node with the arrows; Enter/Space
  // select it, #75) or a band's buttons, or typed into a field, are left
  // alone, and `/` and Escape (#77) aren't canvas keys, so they still reach
  // the window handler.
  // Enter/Space on a focused edge select its flow (#146).
  function handleCanvasKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (!flowInstance || event.defaultPrevented || isTextEntry(event.target)) return
    if (event.target instanceof Element && event.target.closest('.react-flow__node, .namespace-band__actions')) return
    if (handleEdgeKeyDown(event)) return
    const action = canvasKeyAction(event)
    if (!action) return
    event.preventDefault()
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : CANVAS_KEY_DURATION_MS
    if (action.type === 'pan') {
      const { x, y, zoom } = flowInstance.getViewport()
      flowInstance.setViewport({ x: x + action.dx, y: y + action.dy, zoom }, { duration })
    } else if (action.type === 'zoomIn') flowInstance.zoomIn({ duration })
    else if (action.type === 'zoomOut') flowInstance.zoomOut({ duration })
    else flowInstance.fitView({ duration })
  }

  // React Flow's pane swallows mousedown (d3-zoom), so clicking empty canvas
  // wouldn't otherwise give it focus; do it explicitly so arrow keys work
  // right after a click. focusVisible: false keeps the focus ring a
  // keyboard-only cue (browsers that ignore the option may still show it).
  function handleCanvasPointerDown(event: React.PointerEvent<HTMLElement>) {
    if (event.target instanceof Element && event.target.closest('.react-flow__pane')) {
      canvasRef.current?.focus({ preventScroll: true, focusVisible: false })
    }
  }

  const maskedShown = state.status === 'ready' && state.graph.nodes.some((node) => node.masked)
  const gate = signedOut ?? (noNamespaces ? 'no-namespaces' : null)

  return (
    <div className="app" data-theme={resolvedTheme} ref={appRef}>
      {/* Four zones, left to right (issue #74): scope (which data), search,
          view (how it's drawn + refresh), settings (app preferences). */}
      <header className="app__header">
        <span className="app__brand">
          <img className="app__logo" src="/logo.svg" alt="" width={24} height={24} />
          <span className="app__brand-name">KubeLynx</span>
        </span>
        {gate === null && (
          <>
            <div className="app__zone app__zone--scope" role="group" aria-label="Data scope">
              {activeTab === 'graph' && (
                <NamespaceMultiSelect
                  namespaces={namespaces}
                  allValue={allNamespacesValue}
                  warnThreshold={namespaceWarnThreshold}
                  limited={limited}
                  selected={selectedNamespaces}
                  onChange={changeScope(setSelectedNamespaces)}
                />
              )}
              <SourceSelector sources={sources} selected={source} onChange={changeScope(setSource)} />
              {activeTab === 'graph' && (
                <ProtocolFilter protocols={protocols} selected={protocol} onChange={changeScope(setProtocol)} />
              )}
            </div>
            {activeTab === 'graph' && (
              <div className="app__zone app__zone--search" role="search">
                <WorkloadSearch
                  inputRef={searchInputRef}
                  query={searchQuery}
                  onQueryChange={handleSearchQueryChange}
                  matchCount={emphasis?.matches.length ?? 0}
                  currentIndex={searchCurrentIndex}
                  onStep={stepSearch}
                />
              </div>
            )}
            {/* Quiet status line: what the current scope returned. */}
            {activeTab === 'graph' && (
              <span className="app__summary">
                {summary && (
                  <>
                    {summary}
                    {state.status === 'ready' && state.graph.edges.length > 0 && (
                      <IssuesSummary summary={issues} active={activeProblemFilter} onToggle={toggleProblemFilter} />
                    )}
                  </>
                )}
              </span>
            )}
            <div className="app__zone app__zone--view" role="group" aria-label="View">
              {activeTab === 'graph' && (
                <>
                  <DisplayMenu
                    options={displayOptions}
                    drawnFlows={drawnFlows ?? 0}
                    autoAnimation={autoAnimation}
                    onChange={handleDisplayOptionsChange}
                  />
                  <button
                    type="button"
                    className="header-control"
                    onClick={handleRearrange}
                    disabled={state.status !== 'ready'}
                    title="Discard manually-placed positions and re-run auto-layout"
                  >
                    Rearrange
                  </button>
                </>
              )}
              <button
                type="button"
                ref={pauseButtonRef}
                className="header-control app__pause-toggle"
                onClick={handleTogglePause}
                aria-pressed={paused}
                disabled={sessionEnded}
                title={paused ? 'Resume automatic refresh' : 'Stop automatic refresh'}
              >
                {paused ? 'Resume' : 'Pause'}
              </button>
              <RefreshStatus
                updatedAt={
                  activeTab === 'overview'
                    ? overview.status === 'ready'
                      ? overview.fetchedAt
                      : null
                    : state.status === 'ready'
                      ? state.fetchedAt
                      : null
                }
                paused={held}
                scope={activeTab}
                failing={!sessionEnded && isFailing(activeTab === 'overview' ? overviewHealth : graphHealth)}
                recoveries={(activeTab === 'overview' ? overviewHealth : graphHealth).recoveries}
                onRetry={activeTab === 'overview' ? handleOverviewRetry : handleGraphRetry}
                retrying={activeTab === 'overview' ? overviewRetrying : graphRetrying}
                focusAfterRetry={pauseButtonRef}
              />
            </div>
          </>
        )}
        <div className="app__zone app__zone--settings">
          {me && signInOn && <UserMenu me={me} />}
          <CopyLink getLink={currentLink} />
          <SettingsMenu
            theme={theme}
            onThemeChange={handleThemeChange}
            bandArrangement={bandArrangement}
            onBandArrangementChange={handleBandArrangementChange}
          />
        </div>
      </header>
      {gate !== null && (
        <AccessGate
          reason={gate}
          action={ownSignIn ? 'sign-in' : 'reload'}
          onAction={signInAgain}
        />
      )}
      {sessionEnded && (
        <div className="session-banner" role="alert">
          <span>Your session has ended, so this view has stopped refreshing.</span>
          <button type="button" className="header-control" onClick={signInAgain}>
            Sign in again
          </button>
        </div>
      )}
      {gate === null && (
        <>
          <div className="app__tabbar">
            <ViewTabs active={activeTab} onChange={setActiveTab} />
          </div>
          <div className="app__panels">
            <section
              className="app__panel app__panel--overview"
              role="tabpanel"
              id={viewPanelId('overview')}
              aria-labelledby={viewTabId('overview')}
              tabIndex={0}
              hidden={activeTab !== 'overview'}
            >
              {activeTab === 'overview' && (
                <OverviewPage
                  state={overviewView}
                  source={source}
                  errorThresholds={errorThresholds}
                  refreshIntervalMs={refreshIntervalMs}
                  paused={held}
                  limited={limited}
                  onRetry={handleOverviewRetry}
                />
              )}
            </section>
            {/* Stacked below STACKED_LAYOUT_MAX_WIDTH (#97): canvas on top at full
                width, flows panel below it; App.css keys off data-layout. Kept
                mounted (hidden) while Overview shows so selection, layout and
                the graph's own state survive a tab switch. */}
            <section
              className="app__panel app__panel--graph"
              role="tabpanel"
              id={viewPanelId('graph')}
              aria-labelledby={viewTabId('graph')}
              hidden={activeTab !== 'graph'}
            >
              <div className="app__body" data-layout={stackedLayout ? 'stacked' : 'side-by-side'}>
                <main
                  ref={canvasRef}
                  className="app__canvas"
                  data-namespace-bands={displayOptions.namespaceBands ? 'shown' : 'hidden'}
                  // Focusable only while there's a graph to navigate.
                  tabIndex={hasGraph ? 0 : undefined}
                  aria-label={hasGraph ? 'Topology graph' : undefined}
                  aria-keyshortcuts={hasGraph ? 'ArrowUp ArrowDown ArrowLeft ArrowRight + - 0' : undefined}
                  onKeyDown={hasGraph ? handleCanvasKeyDown : undefined}
                  onPointerDown={hasGraph ? handleCanvasPointerDown : undefined}
                >
                  <div className="app__notice" role="status">
                    {problemsNoticeAt !== null
                      ? 'No problem flows right now'
                      : [namespaceNotice, linkNotice].filter(Boolean).join('. ')}
                  </div>
                  {(state.status === 'loading' || findingNamespaces) && (
                    <div className="app__status app__status--loading">
                      <span className="app__spinner" aria-hidden="true" />
                      <span>Loading topology…</span>
                    </div>
                  )}
                  {state.status === 'error' && state.kind === 'unreachable' && (
                    <div className="app__status app__status--error">
                      <strong>Prometheus unreachable.</strong> {state.message}
                    </div>
                  )}
                  {state.status === 'error' && state.kind === 'invalid' && (
                    <div className="app__status app__status--warning">{state.message}</div>
                  )}
                  {state.status === 'error' && state.kind === 'forbidden' && !findingNamespaces && (
                    <div className="app__status app__status--warning">
                      You don&apos;t have access to every namespace in this view. Pick another one.
                    </div>
                  )}
                  {state.status === 'error' && state.kind === 'unknown' && (
                    <div className="app__status app__status--error">
                      {sessionEnded ? 'Your session has ended. Sign in again to load this view.' : state.message}
                    </div>
                  )}
                  {state.status === 'ready' && state.nodes.length === 0 && noTrafficEverObserved && (
                    <div className="app__status app__status--warning">
                      <strong>No traffic data found.</strong>{' '}
                      <span>
                        No namespace appears in Prometheus's Beyla (<code>beyla_network_flow_bytes_total</code>) or
                        Istio (<code>istio_requests_total</code>, <code>istio_tcp_sent_bytes_total</code>) metrics.
                        Check that Prometheus scrapes one of them. Beyla also needs its network metrics enabled, with
                        the k8s_src/dst_namespace and k8s_src/dst_owner_name attributes.
                      </span>
                    </div>
                  )}
                  {state.status === 'ready' && state.nodes.length === 0 && !noTrafficEverObserved && (
                    <div className="app__status">
                      {limited && namespaces.length === 0
                        ? 'No workload traffic observed in your namespaces yet.'
                        : `No workload traffic observed in "${selectedNamespaces.join(', ')}" yet.`}
                    </div>
                  )}
                  {hasGraph && (
                    <EdgeDisplayContext.Provider value={edgeDisplay}>
                      <NamespaceCollapseContext.Provider value={collapseControls}>
                        <ReactFlow
                          nodes={renderedNodes}
                          edges={renderedEdges}
                          nodeTypes={nodeTypes}
                          edgeTypes={edgeTypes}
                          ariaLabelConfig={ariaLabelConfig}
                          fitView
                          onlyRenderVisibleElements={cullOffscreen}
                          minZoom={Math.min(stackedLayout ? STACKED_MIN_ZOOM : DEFAULT_MIN_ZOOM, revealedZoom)}
                          proOptions={{ hideAttribution: true }}
                          selectNodesOnDrag={false}
                          // The graph shows what was observed: nothing on it can be deleted.
                          deleteKeyCode={null}
                          onNodesChange={handleNodesChange}
                          onEdgeClick={handleEdgeClick}
                          onPaneClick={clearSelection}
                          onInit={setFlowInstance}
                          onMove={keepCanvasFocus}
                        >
                          {cullOffscreen && <DetouringEdges edges={renderedEdges} onEdgeClick={handleEdgeClick} />}
                          <Background color="var(--rf-background-dot)" />
                          <SemanticZoom target={canvasRef} />
                          <RevealSelection nodeIds={revealNodeIds} onRevealed={handleRevealed} />
                          <Controls showInteractive={false}>
                            <ZoomReadout />
                          </Controls>
                          {displayOptions.minimap && (
                            <MiniMap
                              className="canvas-minimap"
                              nodeClassName={minimapNodeClass}
                              nodeBorderRadius={2}
                              pannable
                              zoomable
                              ariaLabel="Minimap"
                            />
                          )}
                          <SecurityLegend
                            styles={securityLegendStyles}
                            errorSeverities={errorLegendRows}
                            errorThresholds={errorThresholds}
                            masked={maskedShown}
                            defaultOpen={!stackedLayout}
                          />
                        </ReactFlow>
                      </NamespaceCollapseContext.Provider>
                    </EdgeDisplayContext.Provider>
                  )}
                </main>
                {!stackedLayout && (
                  <div
                    className="app__flows-resize-handle"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize flows panel"
                    aria-valuenow={flowsPanelWidth}
                    aria-valuemin={MIN_FLOWS_PANEL_WIDTH}
                    aria-valuemax={MAX_FLOWS_PANEL_WIDTH}
                    tabIndex={0}
                    onMouseDown={handleResizeStart}
                    onKeyDown={handleResizeKeyDown}
                  />
                )}
                <aside
                  className="app__flows-panel"
                  style={stackedLayout ? undefined : { width: flowsPanelWidth }}
                >
                  {selectedWorkloadId ? (
                    <WorkloadPanel
                      workloadId={selectedWorkloadId}
                      workload={selectedWorkload}
                      flows={state.status === 'ready' ? state.graph.edges : []}
                      source={source}
                      selectedFlowId={selectedFlowId}
                      onSelectFlow={toggleSelectedFlow}
                      focusMode={focusMode}
                      onFocusModeChange={handleFocusModeChange}
                      focusDepth={focusDepth}
                      onFocusDepthChange={handleFocusDepthChange}
                      focusCounts={
                        emphasis?.focus
                          ? { callers: emphasis.focus.callers.size, dependencies: emphasis.focus.dependencies.size }
                          : null
                      }
                      onClose={() => setSelectedWorkloadId(null)}
                    />
                  ) : renderedSelection.merged ? (
                    <>
                      <div className="flows-merged">
                        <span
                          className="flows-merged__title"
                          title={flowLabel(renderedSelection.merged)}
                        >
                          Merged edge · {renderedSelection.merged.underlying.length} flows
                        </span>
                        <button type="button" className="flows-merged__all" onClick={() => setSelectedFlowId(null)}>
                          Show all flows
                        </button>
                      </div>
                      <FlowsTable
                        flows={renderedSelection.merged.underlying}
                        hiddenIds={hiddenFlows}
                        selectedId={selectedFlowId}
                        onSelect={toggleSelectedFlow}
                        source={source}
                        errorThresholds={errorThresholds}
                      />
                    </>
                  ) : problemFlows && activeProblemFilter ? (
                    <>
                      <div className="flows-merged">
                        <span className="flows-merged__title">
                          {PROBLEM_FILTER_TITLES[activeProblemFilter]} · {problemFlows.length}
                        </span>
                        <button type="button" className="flows-merged__all" onClick={() => setProblemFilter(null)}>
                          Show all flows
                        </button>
                      </div>
                      <FlowsTable
                        flows={problemFlows}
                        hiddenIds={new Set(problemFlows.map(flowId).filter((id) => hiddenFlows.has(id)))}
                        selectedId={selectedFlowId}
                        onSelect={toggleSelectedFlow}
                        source={source}
                        errorThresholds={errorThresholds}
                      />
                    </>
                  ) : (
                    <FlowsTable
                      flows={state.status === 'ready' ? state.graph.edges : []}
                      hiddenIds={hiddenFlows}
                      selectedId={selectedFlowId}
                      onSelect={toggleSelectedFlow}
                      source={source}
                      errorThresholds={errorThresholds}
                    />
                  )}
                  <FlowDetailPanel flow={selectedFlow} />
                </aside>
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  )
}

export default App
