import type { Node, ReactFlowState } from '@xyflow/react'
import type { Rect } from './edgeRoute'

export type WorkloadRects = ReadonlyMap<string, Rect>

const rectsByNodes = new WeakMap<Node[], WorkloadRects>()

// Every workload box, built once per set of nodes and shared by all edges.
// React Flow gets a new `nodes` array whenever a node moves or resizes, so
// the array stands for what the boxes were built from.
function workloadRects(s: ReactFlowState): WorkloadRects {
  const known = rectsByNodes.get(s.nodes)
  if (known) return known
  const rects = new Map<string, Rect>()
  for (const [id, node] of s.nodeLookup) {
    if (node.type !== 'workload') continue
    rects.set(id, {
      ...node.internals.positionAbsolute,
      width: node.measured.width ?? 0,
      height: node.measured.height ?? 0,
    })
  }
  rectsByNodes.set(s.nodes, rects)
  return rects
}

// A store selector computed from every workload box. React Flow runs
// selectors on every store change, each frame of a pan included, and a scan
// of every box per edge is only worth repeating when a box changed (issue
// #126). Memoize the selector itself, or it forgets its last answer.
export function fromWorkloadRects<T>(compute: (rects: WorkloadRects) => T): (s: ReactFlowState) => T {
  let last: { rects: WorkloadRects; value: T } | null = null
  return (s) => {
    const rects = workloadRects(s)
    if (last?.rects !== rects) last = { rects, value: compute(rects) }
    return last.value
  }
}
