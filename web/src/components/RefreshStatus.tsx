import { useEffect, useRef, useState, type RefObject } from 'react'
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
  const [recovered, setRecovered] = useState(false)
  const retryHadFocus = useRef(false)

  if (seen.scope !== scope || seen.recoveries !== recoveries) {
    setSeen({ scope, recoveries })
    setRecovered(seen.scope === scope && recoveries > seen.recoveries)
  }

  useEffect(() => {
    if (!recovered) return
    const id = setTimeout(() => setRecovered(false), RECOVERED_MS)
    return () => clearTimeout(id)
  }, [recovered])

  useEffect(() => {
    if (updatedAt === null || failing) return
    const id = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(id)
  }, [updatedAt, failing])

  const stale = failing && updatedAt !== null

  // The Retry button goes away with the warning; if it had focus, hand it on
  // rather than dropping it on <body>.
  useEffect(() => {
    if (stale || !retryHadFocus.current) return
    retryHadFocus.current = false
    if (document.activeElement === null || document.activeElement === document.body) focusAfterRetry?.current?.focus()
  }, [stale, focusAfterRetry])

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
          recovered && 'Refresh recovered'
        )}
      </span>
      {staleSince && onRetry && (
        <button
          type="button"
          className="header-control refresh-status__retry"
          // aria-disabled, not disabled: a disabled button drops keyboard focus.
          aria-disabled={retrying || undefined}
          onClick={retrying ? undefined : onRetry}
          onFocus={() => (retryHadFocus.current = true)}
          onBlur={(event) => {
            // Removing the focused button blurs it with nowhere to go; only a
            // real move elsewhere clears the hand-off.
            if (event.relatedTarget) retryHadFocus.current = false
          }}
          title={retrying ? 'Refreshing…' : 'Refresh now'}
        >
          Retry
        </button>
      )}
      {at && !staleSince && (
        <time className="refresh-status" dateTime={at.toISOString()} title={exact}>
          {paused ? `Paused · updated ${age}` : `Updated ${age}`}
        </time>
      )}
    </>
  )
}
