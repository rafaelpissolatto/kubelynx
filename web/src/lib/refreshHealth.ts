// Background-refresh health for one tab (issue #123): how many refreshes in
// a row have failed, and how many times a failing view has recovered. The
// recovery count only moves on a real success, so switching tabs or loading
// a new scope (a reset) never reads as one.

// One failed refresh is noise on a flaky network; two in a row means the
// view on screen is going stale.
export const REFRESH_FAILURE_THRESHOLD = 2

export interface RefreshHealth {
  failures: number
  recoveries: number
}

export type RefreshEvent = 'succeeded' | 'failed' | 'reset'

export const HEALTHY: RefreshHealth = { failures: 0, recoveries: 0 }

export function isFailing(health: RefreshHealth): boolean {
  return health.failures >= REFRESH_FAILURE_THRESHOLD
}

export function refreshHealth(health: RefreshHealth, event: RefreshEvent): RefreshHealth {
  switch (event) {
    case 'failed':
      return { ...health, failures: health.failures + 1 }
    case 'succeeded':
      if (health.failures === 0) return health
      return { failures: 0, recoveries: health.recoveries + (isFailing(health) ? 1 : 0) }
    case 'reset':
      return health.failures === 0 ? health : { ...health, failures: 0 }
  }
}
