import type { EdgeRoute } from './edgeRoute'
import { ownsSavedLayouts } from './session'

// Persists manually-dragged (and auto-anchored) node positions so a
// background refresh or an unrelated filter change doesn't wipe out a
// user's manual layout — see finishLayout's reconciliation in lib/layout.ts.
// Scoped per namespace selection and band arrangement (not protocol): the
// same node id can legitimately appear in different namespace views, but the
// protocol filter only changes which edges are shown, not the node set, so
// positions stay valid across it.
export type NodePositionMap = Record<string, { x: number; y: number }>

// Every save goes through here. After a sign-out, a load still in progress or
// another tab must not put back the names that were just cleared.
function save(key: string, value: string): void {
  if (ownsSavedLayouts()) localStorage.setItem(key, value)
}

const STORAGE_PREFIX = 'kubelynx.nodePositions.'

function storageKey(scopeKey: string): string {
  return `${STORAGE_PREFIX}${scopeKey}`
}

// Positions saved under one band arrangement are meaningless under another
// (bands stacked vs. side by side), and reusing them would pin every node in
// place so switching arrangement had no visible effect (issue #51). Keying by
// arrangement too means a switch lays out fresh, while each arrangement
// keeps its own manual tweaks for when the user switches back.
//
// `arrangementKey` is LayoutPlan.arrangementKey (lib/layout.ts): the explicit
// 'vertical' / 'horizontal' as before, but for 'auto' with several
// namespaces the shape it resolved to ('auto:rows4', 'auto:vertical', …).
// Since issue #81 'auto' resolves from the canvas's size and aspect, so the
// same scope can come out as a different grid on another screen; each shape
// keeps its own positions instead of a 4-row grid inheriting coordinates
// dragged on a single strip. Positions saved under the bare pre-#81
// '<scope>|auto' key were laid out for the old strip/stack and are simply
// no longer read for multi-namespace views.
export function positionScopeKey(namespaceKey: string, arrangementKey: string): string {
  return `${namespaceKey}|${arrangementKey}`
}

// The band shape a namespace scope was last laid out in (bandShapeKey, e.g.
// 'rows4'; null for a single-namespace view). Fed back to 'auto' as its
// preferred shape on the next load, so a reload — even one where a workload
// came or went and nudged the band sizes — lands on the same grid and so
// on the same positions scope as before, rather than flipping to a
// near-equal shape whose positions were never dragged.
const SHAPE_STORAGE_PREFIX = 'kubelynx.bandShape.'

export function loadBandShape(namespaceKey: string): string | null {
  try {
    const raw = localStorage.getItem(`${SHAPE_STORAGE_PREFIX}${namespaceKey}`)
    // Only ever compared against freshly computed shape keys, so an unknown
    // value simply matches nothing.
    return raw && /^(vertical|horizontal|rows\d+|columns\d+)$/.test(raw) ? raw : null
  } catch {
    return null
  }
}

export function saveBandShape(namespaceKey: string, shapeKey: string | null): void {
  try {
    if (shapeKey) save(`${SHAPE_STORAGE_PREFIX}${namespaceKey}`, shapeKey)
  } catch {
    // Without it a reload just picks the best shape afresh.
  }
}

// localStorage access is wrapped in try/catch for the same reason as
// resizablePanel.ts/theme.ts/bandArrangement.ts: private browsing, disabled
// storage, or quota errors shouldn't break the app, they just mean layout
// resets to fresh auto-layout instead of staying stable.
export function loadNodePositions(scopeKey: string): NodePositionMap {
  try {
    const raw = localStorage.getItem(storageKey(scopeKey))
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as NodePositionMap) : {}
  } catch {
    return {}
  }
}

export function saveNodePositions(scopeKey: string, positions: NodePositionMap): void {
  try {
    save(storageKey(scopeKey), JSON.stringify(positions))
  } catch {
    // Persistence is a nice-to-have; losing it silently is fine.
  }
}

export function clearNodePositions(scopeKey: string): void {
  try {
    localStorage.removeItem(storageKey(scopeKey))
    localStorage.removeItem(routesStorageKey(scopeKey))
  } catch {
    // Nothing to clean up if storage isn't available.
  }
}

// The ELK route each edge was last drawn with (issue #39), persisted under
// the same scope as the positions it was computed against: a route only
// fits the node positions it came with, so once persisted positions outlive
// the ELK layout they came from (topology changed since), the stored route
// is what still connects them — see selectRoutes in lib/layout.ts. Cleared
// together with positions by clearNodePositions (Rearrange).
//
// Routes from our own router (issue #46) are left out. They can be computed
// again for any positions, and on a large graph they would add two thirds to
// what is stored, which can cost the user's dragged positions their room.
const ROUTES_STORAGE_PREFIX = 'kubelynx.edgeRoutes.'

function routesStorageKey(scopeKey: string): string {
  return `${ROUTES_STORAGE_PREFIX}${scopeKey}`
}

function isPoint(value: unknown): value is { x: number; y: number } {
  return (
    !!value &&
    typeof (value as { x: unknown }).x === 'number' &&
    typeof (value as { y: unknown }).y === 'number'
  )
}

function isEdgeRoute(value: unknown): value is EdgeRoute {
  const route = value as EdgeRoute
  return (
    !!route &&
    Array.isArray(route.points) &&
    route.points.length >= 2 &&
    route.points.every(isPoint) &&
    isPoint(route.source) &&
    isPoint(route.target)
  )
}

export function loadEdgeRoutes(scopeKey: string): Map<string, EdgeRoute> {
  try {
    const raw = localStorage.getItem(routesStorageKey(scopeKey))
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (!parsed || typeof parsed !== 'object') return new Map()
    return new Map(Object.entries(parsed).filter((entry): entry is [string, EdgeRoute] => isEdgeRoute(entry[1])))
  } catch {
    return new Map()
  }
}

export function saveEdgeRoutes(scopeKey: string, routes: Map<string, EdgeRoute>): void {
  try {
    save(routesStorageKey(scopeKey), JSON.stringify(Object.fromEntries([...routes].filter(([, route]) => !route.byRouter))))
  } catch {
    // Without it, routes just fall back to the floating elbow sooner.
  }
}

// Not keyed by arrangement: collapsing is about namespaces, not band packing.
const COLLAPSED_STORAGE_PREFIX = 'kubelynx.collapsedNamespaces.'

export function loadCollapsedNamespaces(namespaceKey: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(`${COLLAPSED_STORAGE_PREFIX}${namespaceKey}`) ?? '[]')
    return new Set(Array.isArray(parsed) ? parsed.filter((ns): ns is string => typeof ns === 'string') : [])
  } catch {
    return new Set()
  }
}

export function saveCollapsedNamespaces(namespaceKey: string, collapsed: ReadonlySet<string>): void {
  try {
    const key = `${COLLAPSED_STORAGE_PREFIX}${namespaceKey}`
    if (collapsed.size === 0) localStorage.removeItem(key)
    else save(key, JSON.stringify([...collapsed].sort()))
  } catch {
    // Without it a reload just shows every namespace expanded.
  }
}
