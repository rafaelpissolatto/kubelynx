import { useEffect, useState } from 'react'
import { useReactFlow, useStore, useStoreApi } from '@xyflow/react'
import { JUMP_DURATION_MS, viewportShowing } from '../lib/bringIntoView'

interface RevealSelectionProps {
  // The boxes to bring into view; null when there is nothing to reveal.
  nodeIds: string[] | null
  // Called once they are in view, with the zoom that took.
  onRevealed: (zoom: number) => void
}

// Brings a selection restored from the URL into view (issue #148), once per
// restore, so it never competes with a refresh or the user's own panning. It
// lives inside <ReactFlow>, so a graph that is loaded again starts over with
// its own first fit. Renders nothing.
export function RevealSelection({ nodeIds, onRevealed }: RevealSelectionProps) {
  const { viewportInitialized, fitView, getInternalNode, getViewport, setViewport } = useReactFlow()
  const store = useStoreApi()
  const width = useStore((s) => s.width)
  const height = useStore((s) => s.height)
  const [fitted, setFitted] = useState(false)

  // React Flow's own first fit waits for a node to mount, which never happens
  // when culling leaves none in the not-yet-fitted view.
  useEffect(() => {
    if (viewportInitialized) void fitView().then(() => setFitted(true))
  }, [viewportInitialized, fitView])

  useEffect(() => {
    if (!fitted || !nodeIds) return
    // Behind the Overview tab the canvas has no size, and after a resize there
    // React Flow learns the new one late; this runs again once it has.
    const { domNode } = store.getState()
    if (!domNode?.offsetWidth || domNode.offsetWidth !== width || domNode.offsetHeight !== height) return

    // Read from the graph, not the DOM: off-screen Workloads aren't mounted.
    const boxes = nodeIds.flatMap((id) => {
      const node = getInternalNode(id)
      if (!node) return []
      const { width = 0, height = 0 } = node.measured
      return [{ ...node.internals.positionAbsolute, width, height }]
    })
    const current = getViewport()
    const next = viewportShowing(boxes, current, { width, height })
    if (next) {
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      void setViewport(next, { duration: reduceMotion ? 0 : JUMP_DURATION_MS })
    }
    onRevealed((next ?? current).zoom)
  }, [fitted, nodeIds, width, height, store, getInternalNode, getViewport, setViewport, onRevealed])

  return null
}
