import type { Node } from '@xyflow/react'
import { syncNamespaceBands, type NamespaceBandData, type WorkloadNodeData } from './layout'

// A background refresh (issue #72) is laid out from the last *dropped*
// positions, so applied as-is it would snap a node still being dragged back
// to where it was picked up. This lays the refreshed nodes over the drag in
// progress: a node mid-drag — or, for a band mid-drag, every workload it
// carries — keeps its on-screen position, and bands are re-fitted or moved
// the same way a live drag frame does it (syncNamespaceBands). The drop
// itself is persisted by App's handleNodesChange, as for any drag.
export function keepDraggedPositions(current: Node[], next: Node[]): Node[] {
  const dragging = current.filter((node) => node.dragging)
  if (dragging.length === 0) return next

  const draggedBands = new Set(
    dragging.filter((node) => node.type === 'namespaceBand').map((node) => (node.data as NamespaceBandData).namespace),
  )
  const carried = (node: Node) =>
    node.type === 'workload' && draggedBands.has((node.data as WorkloadNodeData).workload.namespace)
  const kept = new Map(current.filter((node) => node.dragging || carried(node)).map((node) => [node.id, node]))

  const merged = next.map((node) => {
    const onScreen = kept.get(node.id)
    return onScreen ? { ...node, position: onScreen.position, dragging: onScreen.dragging } : node
  })
  return syncNamespaceBands(next, merged)
}
