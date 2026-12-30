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
  // canSignIn: it can also sign them in itself, at /auth/login.
  | { status: 'signed-out'; canSignIn: boolean }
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
  if (res.status === 401) return { status: 'signed-out', canSignIn: res.headers.get('KubeLynx-Sign-In') === 'oidc' }
  if (res.type === 'opaqueredirect' || res.status === 403) return { status: 'intercepted' }
  if (!res.ok) return { status: 'unavailable' }
  const body: unknown = await res.json().catch(() => null)
  if (!isMe(body)) return { status: 'intercepted' }
  forgetSignIn()
  return { status: 'known', me: body }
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

// Who this page saves layouts for; null with sign-in off.
let layoutOwner: string | null = null

// Call before anything reads a saved layout. Clears nothing with sign-in off.
export function claimSavedLayouts(me: Me): void {
  layoutOwner = me.mode === 'none' ? null : me.user
  if (me.mode === 'none') return
  try {
    if (localStorage.getItem(LAYOUT_OWNER_KEY) === me.user) return
    clearSavedLayouts()
    localStorage.setItem(LAYOUT_OWNER_KEY, me.user)
  } catch {
    // Without storage there is nothing saved to clear.
  }
}

// Whether this page may still save layouts. Signing out removes the owner, and
// another user signing in replaces it, in every tab at once. May throw, like
// any use of localStorage.
export function ownsSavedLayouts(): boolean {
  return layoutOwner === null || localStorage.getItem(LAYOUT_OWNER_KEY) === layoutOwner
}

function clearSavedLayouts(): void {
  for (const key of Object.keys(localStorage)) {
    if (LAYOUT_PREFIXES.some((prefix) => key.startsWith(prefix))) localStorage.removeItem(key)
  }
}

// Why this tab shouldn't go to sign in by itself: the user just signed out,
// and the identity provider would sign them straight back in, or it was sent
// there moments ago and is signed out again, which would go on forever.
export type SignInHold = 'signed-out' | 'not-kept'

const HOLD_KEY = 'kubelynx.signInHold'
const SENT_KEY = 'kubelynx.signInSentAt'
const LOOP_MS = 10_000

export function signInHold(): SignInHold | null {
  try {
    if (sessionStorage.getItem(HOLD_KEY) !== null) return 'signed-out'
    return Date.now() - Number(sessionStorage.getItem(SENT_KEY)) < LOOP_MS ? 'not-kept' : null
  } catch {
    // Without storage a loop couldn't be noticed, so wait for a click.
    return 'not-kept'
  }
}

function forgetSignIn(): void {
  try {
    sessionStorage.removeItem(HOLD_KEY)
    sessionStorage.removeItem(SENT_KEY)
  } catch {
    // Nothing was kept, then.
  }
}

// The identity provider's page comes next, then this view again.
export function goToSignIn(): void {
  forgetSignIn()
  try {
    sessionStorage.setItem(SENT_KEY, String(Date.now()))
  } catch {
    // See signInHold.
  }
  const { pathname, search, hash } = window.location
  window.location.assign(`/auth/login?return=${encodeURIComponent(pathname + search + hash)}`)
}

// Ends the KubeLynx session, forgets the user's layouts and leaves their view.
// Throws when the session may still be open.
export async function signOut(): Promise<void> {
  const res = await fetch('/auth/logout', { method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`signing out failed: ${res.status}`)
  try {
    clearSavedLayouts()
    localStorage.removeItem(LAYOUT_OWNER_KEY)
    sessionStorage.setItem(HOLD_KEY, '1')
  } catch {
    // Without storage there is nothing saved to clear.
  }
  window.location.replace('/')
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
