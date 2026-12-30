import type { ReactNode } from 'react'

export type AccessGateReason =
  // A login proxy didn't say who the user is.
  | 'unknown-user'
  // KubeLynx signs users in itself, and this one has to click for it.
  | 'signed-out'
  | 'not-kept'
  | 'no-namespaces'

interface AccessGateProps {
  reason: AccessGateReason
  // What the button does: sign in where KubeLynx can do that, else reload.
  action: 'sign-in' | 'reload'
  onAction: () => void
}

const TEXT: Record<AccessGateReason, { title: string; body: ReactNode }> = {
  'unknown-user': {
    title: "You're not signed in",
    body: "The login proxy in front of KubeLynx didn't say who you are. Open KubeLynx through the address you normally sign in at. If you did, ask your admin to check the proxy.",
  },
  'signed-out': {
    title: "You've signed out",
    body: "You're signed out of KubeLynx, but maybe not of your organisation's sign-in service. On a shared computer, sign out there too.",
  },
  'not-kept': {
    title: "You're not signed in",
    body: "You signed in a moment ago, but KubeLynx didn't keep you signed in. Try again, and check that your browser accepts cookies here. If it keeps happening, ask your admin.",
  },
  'no-namespaces': {
    title: 'No namespaces yet',
    body: "You're signed in, but no namespaces are assigned to you. Ask your admin to add you to a team, then try again.",
  },
}

// Stands in for the whole view when there is nothing this user may see.
export function AccessGate({ reason, action, onAction }: AccessGateProps) {
  const { title, body } = TEXT[reason]
  return (
    <main className="access-gate">
      <h1 className="access-gate__title">{title}</h1>
      <p>{body}</p>
      <button type="button" className="header-control" onClick={onAction}>
        {action === 'reload' ? 'Try again' : reason === 'no-namespaces' ? 'Sign in again' : 'Sign in'}
      </button>
    </main>
  )
}
