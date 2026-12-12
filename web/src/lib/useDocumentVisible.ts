import { useEffect, useState } from 'react'

// Tracks whether the browser tab is visible, so polling can pause in a
// background tab and resume (with an immediate refresh) when it comes back.
export function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden')

  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])

  return visible
}
