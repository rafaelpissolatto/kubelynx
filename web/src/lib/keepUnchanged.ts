import type { Node } from '@xyflow/react'

// Compares every field, so one added to a node later can't go stale here.
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((key) => sameValue(x[key], y[key]))
}

// A refresh builds every node anew, though between two refreshes only the
// flows' rates usually change. React Flow re-renders a node whenever its
// object is a new one, so keep the ones that say the same thing (issue #126).
export function keepUnchangedNodes(current: Node[], next: Node[]): Node[] {
  const byId = new Map(current.map((node) => [node.id, node]))
  return next.map((node) => {
    const existing = byId.get(node.id)
    return existing && sameValue(existing, node) ? existing : node
  })
}
