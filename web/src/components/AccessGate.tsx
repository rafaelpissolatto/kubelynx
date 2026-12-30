interface AccessGateProps {
  reason: 'signed-out' | 'no-namespaces'
  onRetry: () => void
}

// Stands in for the whole view when there is nothing this user may see.
export function AccessGate({ reason, onRetry }: AccessGateProps) {
  return (
    <main className="access-gate">
      {reason === 'signed-out' ? (
        <>
          <h1 className="access-gate__title">You&apos;re not signed in</h1>
          <p>
            The login proxy in front of KubeLynx didn&apos;t say who you are. Open KubeLynx through the address you
            normally sign in at. If you did, ask your admin to check the proxy.
          </p>
          <button type="button" className="header-control" onClick={onRetry}>
            Try again
          </button>
        </>
      ) : (
        <>
          <h1 className="access-gate__title">No namespaces yet</h1>
          <p>
            You&apos;re signed in, but no namespaces are assigned to you. Ask your admin to add you to a team, then try
            again.
          </p>
          <button type="button" className="header-control" onClick={onRetry}>
            Try again
          </button>
        </>
      )}
    </main>
  )
}
