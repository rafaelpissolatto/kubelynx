import { useState } from 'react'
import { signOut, type Me } from '../lib/session'
import { HeaderMenu, HeaderMenuSection } from './HeaderMenu'

// Who is signed in, and why they see what they see. App.tsx renders it only
// with sign-in on. "Sign out" needs a session of KubeLynx's own: with a login
// proxy, the session belongs to the proxy.
export function UserMenu({ me }: { me: Me }) {
  return (
    <HeaderMenu label={me.user} name={`Signed in as ${me.user}`} align="end">
      <HeaderMenuSection title="Signed in as">
        <p className="user-menu__value">{me.user}</p>
      </HeaderMenuSection>
      {me.teams.length > 0 && (
        <HeaderMenuSection title={me.teams.length === 1 ? 'Team' : 'Teams'}>
          <ul className="user-menu__teams">
            {me.teams.map((team) => (
              <li key={team}>{team}</li>
            ))}
          </ul>
        </HeaderMenuSection>
      )}
      <HeaderMenuSection title="Access">
        <p className="user-menu__value">
          {me.limited ? (me.hasNamespaces ? 'Only your namespaces' : 'No namespaces') : 'All namespaces'}
        </p>
      </HeaderMenuSection>
      {me.mode === 'oidc' && <SignOut />}
    </HeaderMenu>
  )
}

function SignOut() {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  return (
    <div className="header-menu__section">
      <button
        type="button"
        className="header-control"
        disabled={state === 'busy'}
        onClick={() => {
          setState('busy')
          signOut().catch(() => setState('failed'))
        }}
      >
        Sign out
      </button>
      {state === 'failed' && (
        <p className="header-menu__hint" role="alert">
          Couldn&apos;t sign out, so you&apos;re still signed in. Try again.
        </p>
      )}
    </div>
  )
}
