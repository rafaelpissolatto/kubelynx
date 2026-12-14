import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ErrorIcon } from './ErrorGlyph'

interface RefreshStatusProps {
  // When the graph on screen was last fetched (ms since epoch); null until
  // the first load finishes.
  updatedAt: number | null
  paused: boolean
  // Background refreshes keep failing (issue #123): the view on screen is
  // stale, so it must stop reading as live.
  failing?: boolean
  // Which view the status describes (the active tab). Recoveries only count
  // within one scope: switching tabs never announces one.
  scope?: string
  // How many times this scope's failing refresh has recovered; announced
  // when it goes up.
  recoveries?: number
  // Refetches at once; offered only while failing.
  onRetry?: () => void
  // A retry is in flight: Retry holds until it settles.
  retrying?: boolean
  // Where keyboard focus goes when a successful Retry removes the button.
  focusAfterRetry?: RefObject<HTMLElement | null>
}

const TICK_MS = 1000
// How long the hidden "Refresh recovered" stays in the live region.
const RECOVERED_MS = 5000

function formatAge(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 5) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  return `${Math.floor(minutes / 60)}h ago`
}

function shortTime(at: Date): string {
  return at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

// The quiet "updated Ns ago" next to Pause/Resume. Deliberately not an
// aria-live region: it changes every second and would be noise to a screen
// reader; the absolute time is in the title for anyone who wants it.
//
// The failing warning and its recovery are different: they go in a status
// region that is always mounted (even before the first load, or while a tab
// is loading), so a screen reader announces each change once.
export function RefreshStatus({ updatedAt, paused, failing = false, scope = '', recoveries = 0, onRetry, retrying = false, focusAfterRetry }: RefreshStatusProps) {
  const [now, setNow] = useState(() => Date.now())
  const [seen, setSeen] = useState({ scope, recoveries })
  // The recovery being announced (its count within this scope), or 0. A
  // number rather than a flag, so each new recovery restarts the timer.
  const [recovered, setRecovered] = useState(0)

  if (seen.scope !== scope || seen.recoveries !== recoveries) {
    setSeen({ scope, recoveries })
    setRecovered(seen.scope === scope && recoveries > seen.recoveries ? recoveries : 0)
  } else if (failing && recovered !== 0) {
    // Failing again: an older "recovered" must not resurface afterwards.
    setRecovered(0)
  }

  useEffect(() => {
    if (recovered === 0) return
    const id = setTimeout(() => setRecovered(0), RECOVERED_MS)
    return () => clearTimeout(id)
  }, [recovered])

  useEffect(() => {
    if (updatedAt === null || failing) return
    const id = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(id)
  }, [updatedAt, failing])

  const at = updatedAt === null ? null : new Date(updatedAt)
  // Nothing to warn about before the first load: there is no stale data yet.
  const staleSince = failing ? at : null
  const exact = at ? `Last updated ${at.toLocaleTimeString()}` : undefined
  const age = at ? formatAge(Math.max(0, now - at.getTime())) : ''

  return (
    <>
      <span
        role="status"
        aria-label="Refresh status"
        className={staleSince ? 'refresh-status__region' : 'refresh-status__region refresh-status__region--idle'}
      >
        {staleSince ? (
          <span className="refresh-status refresh-status--failing" title={exact}>
            <ErrorIcon severity="warning" />
            <span>{`Refresh failing · showing data from ${shortTime(staleSince)}`}</span>
            {/* Hidden from assistive tech, so toggling Pause doesn't re-announce
                the whole warning; the Resume button already says so. */}
            {paused && <span aria-hidden="true">· paused</span>}
          </span>
        ) : (
          recovered !== 0 && 'Refresh recovered'
        )}
      </span>
      {staleSince && onRetry && <RetryButton onRetry={onRetry} retrying={retrying} focusAfter={focusAfterRetry} />}
      {at && !staleSince && (
        <time className="refresh-status" dateTime={at.toISOString()} title={exact}>
          {paused ? `Paused · updated ${age}` : `Updated ${age}`}
        </time>
      )}
    </>
  )
}

interface RetryButtonProps {
  onRetry: () => void
  retrying: boolean
  focusAfter?: RefObject<HTMLElement | null>
}

// Goes away with the warning. If it has focus at that moment, focus moves on
// rather than dropping to <body>. The check runs in a layout-effect cleanup,
// which React calls while the button is still in the DOM, so it sees where
// focus really is (not a guess from earlier blur events).
function RetryButton({ onRetry, retrying, focusAfter }: RetryButtonProps) {
  const ref = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    const button = ref.current
    const next = focusAfter?.current
    return () => {
      if (button !== null && document.activeElement === button) next?.focus()
    }
  }, [focusAfter])

  return (
    <button
      ref={ref}
      type="button"
      className="header-control refresh-status__retry"
      // aria-disabled, not disabled: a disabled button drops keyboard focus.
      aria-disabled={retrying || undefined}
      onClick={retrying ? undefined : onRetry}
      title={retrying ? 'Refreshing…' : 'Refresh now'}
    >
      Retry
    </button>
  )
}
