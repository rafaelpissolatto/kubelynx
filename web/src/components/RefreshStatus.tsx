import { useEffect, useState } from 'react'
import { ErrorIcon } from './ErrorGlyph'

interface RefreshStatusProps {
  // When the graph on screen was last fetched (ms since epoch); null until
  // the first load finishes.
  updatedAt: number | null
  paused: boolean
  // Background refreshes keep failing (issue #123): the view on screen is
  // stale, so it must stop reading as live.
  failing?: boolean
  // Refetches at once; offered only while failing.
  onRetry?: () => void
  // A retry is in flight: Retry holds until it settles.
  retrying?: boolean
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
export function RefreshStatus({ updatedAt, paused, failing = false, onRetry, retrying = false }: RefreshStatusProps) {
  const [now, setNow] = useState(() => Date.now())
  const [wasFailing, setWasFailing] = useState(failing)
  const [recovered, setRecovered] = useState(false)

  if (failing !== wasFailing) {
    setWasFailing(failing)
    setRecovered(!failing)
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
            <span>{`Refresh failing · showing data from ${shortTime(staleSince)}${paused ? ' · paused' : ''}`}</span>
          </span>
        ) : (
          recovered && 'Refresh recovered'
        )}
      </span>
      {staleSince && onRetry && (
        <button
          type="button"
          className="header-control refresh-status__retry"
          onClick={onRetry}
          disabled={retrying}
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
