// Who the user is, from /api/me (ADR 0007). Sign-in is off by default, and
// then every answer here is "nobody, sees everything".

// Me mirrors the JSON shape served by /api/me (internal/api.meResponse in the
// Go backend).
export interface Me {
  mode: string
  // Empty when sign-in is off.
  user: string
  // Access rules leave some namespaces out.
  limited: boolean
  // Access rules allow at least one namespace, whether it has traffic or not.
  hasNamespaces: boolean
  teams: string[]
}

export const NO_SIGN_IN: Me = { mode: 'none', user: '', limited: false, hasNamespaces: true, teams: [] }

export type SessionCheck =
  | { status: 'known'; me: Me }
  // KubeLynx answered 401: sign-in is on, and it doesn't know this user.
  | { status: 'signed-out' }
  // Something else answered, as a login proxy does once its session ended: a
  // redirect to its sign-in page, or the page itself.
  | { status: 'intercepted' }
  | { status: 'unavailable' }

const TIMEOUT_MS = 5000

function isMe(body: unknown): body is Me {
  const me = body as Partial<Me> | null
  return !!me && typeof me.mode === 'string' && typeof me.user === 'string' && Array.isArray(me.teams)
}

export async function checkSession(): Promise<SessionCheck> {
  let res: Response
  try {
    res = await fetch('/api/me', {
      headers: { Accept: 'application/json' },
      // Followed, a redirect to another site would look like a network error.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    return { status: 'unavailable' }
  }
  if (res.status === 401) return { status: 'signed-out' }
  if (res.type === 'opaqueredirect' || res.status === 403) return { status: 'intercepted' }
  if (!res.ok) return { status: 'unavailable' }
  const body: unknown = await res.json().catch(() => null)
  return isMe(body) ? { status: 'known', me: body } : { status: 'intercepted' }
}

// Whose layouts are in localStorage. Their keys and contents hold namespace
// and Workload names, so they aren't left for the browser's next user.
const LAYOUT_OWNER_KEY = 'kubelynx.layoutOwner'
const LAYOUT_PREFIXES = [
  'kubelynx.nodePositions.',
  'kubelynx.edgeRoutes.',
  'kubelynx.bandShape.',
  'kubelynx.collapsedNamespaces.',
]

// Call before anything reads a saved layout. Does nothing with sign-in off.
export function claimSavedLayouts(me: Me): void {
  if (me.mode === 'none') return
  try {
    if (localStorage.getItem(LAYOUT_OWNER_KEY) === me.user) return
    for (const key of Object.keys(localStorage)) {
      if (LAYOUT_PREFIXES.some((prefix) => key.startsWith(prefix))) localStorage.removeItem(key)
    }
    localStorage.setItem(LAYOUT_OWNER_KEY, me.user)
  } catch {
    // Without storage there is nothing saved to clear.
  }
}

// What's left of a selection the backend refused (403): the namespaces known
// to be the user's, or the first of those, or all of them. The refusal doesn't
// say which namespace was the problem.
export function allowedSelection(selected: string[], namespaces: string[], all: string): string[] {
  const kept = selected.filter((ns) => namespaces.includes(ns))
  return kept.length > 0 ? kept : [namespaces[0] ?? all]
}

export function hiddenNamespacesNotice(count: number): string {
  return count === 1 ? "1 linked namespace isn't available to you" : `${count} linked namespaces aren't available to you`
}
