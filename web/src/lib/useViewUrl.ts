import { useEffect, useRef, useState } from 'react'
import { loadDisplayOptions } from './displayOptions'
import { addressSearch, parseViewUrl, type ViewState } from './viewUrl'

// Keeps the address bar and the view in step (issue #124).
//
// Every change rewrites the current history entry, except a new selection,
// which adds one so Back returns to the previous selection. `settled` is
// whether the selection is the user's to change: false while a graph loads or
// a link's selection is still unchecked, when the app itself sets or clears
// it, so those never add an entry.
export function useViewUrl(
  view: ViewState,
  defaultSource: string,
  settled: boolean,
  onNavigate: (view: ViewState) => void,
) {
  // Counts Back/Forward, so the effect runs after each one, changed view or not.
  const [navigations, setNavigations] = useState(0)
  const last = useRef({ settled: false, workload: view.workload, flow: view.flow })

  useEffect(() => {
    const { workload, flow } = view
    const selected = last.current.workload !== workload || last.current.flow !== flow
    const push = selected && settled && last.current.settled
    last.current = { settled, workload, flow }

    // After Back or Forward the URL normally matches already.
    const { pathname, search, hash } = window.location
    const next = addressSearch(view, search, defaultSource, loadDisplayOptions().problemsOnly)
    if (next === search) return
    try {
      window.history[push ? 'pushState' : 'replaceState'](null, '', `${pathname}${next}${hash}`)
    } catch (err) {
      // Browsers cap how often a page may do this; the view still works.
      console.error('updating the URL failed', err)
    }
  }, [view, defaultSource, settled, navigations])

  const navigate = useRef(onNavigate)
  useEffect(() => {
    navigate.current = onNavigate
  })
  useEffect(() => {
    const onPopState = () => {
      // The selection about to change isn't a new one: if the link turns out
      // to be stale, dropping it must not add an entry either.
      last.current.settled = false
      setNavigations((count) => count + 1)
      navigate.current(parseViewUrl(window.location.search))
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])
}
