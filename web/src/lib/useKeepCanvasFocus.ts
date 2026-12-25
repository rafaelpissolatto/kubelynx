import { useEffect, useRef, type RefObject } from 'react'

// Panning a focused node or edge out of view takes it out of the DOM on a
// large graph (issue #126), and the browser then drops focus to the page, so
// the canvas keys would stop working. The returned callback, run on every
// viewport move, hands that focus to the canvas instead.
export function useKeepCanvasFocus(canvasRef: RefObject<HTMLElement | null>): () => void {
  const focused = useRef<Element | null>(null)
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Element
      focused.current = canvasRef.current?.contains(target) ? target : null
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [canvasRef])
  return () => {
    if (!focused.current) return
    // The element goes in the render this move causes, so look after it.
    requestAnimationFrame(() => {
      if (!focused.current || focused.current.isConnected) return
      focused.current = null
      if (document.activeElement === document.body) canvasRef.current?.focus({ preventScroll: true })
    })
  }
}
