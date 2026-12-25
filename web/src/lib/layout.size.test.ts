import { expect, it } from 'vitest'
import { finishLayout, planLayout } from './layout'
import type { Graph } from './topology'

// React Flow mounts any node without these to measure it, in view or not,
// and drops its edges meanwhile (issue #126).
it('gives React Flow every size it would otherwise measure', async () => {
  const graph: Graph = {
    nodes: [
      { id: 'shop/web', name: 'web', namespace: 'shop' },
      { id: 'data/db', name: 'db', namespace: 'data' },
    ],
    edges: [{ source: 'shop/web', target: 'data/db', rate: 1, metric: 'bytes', query: '' }],
  }
  const { nodes } = finishLayout(await planLayout(graph, 'vertical', { width: 1000, height: 800 }))
  expect(nodes).toHaveLength(4)
  for (const node of nodes) {
    expect(node.measured).toEqual({
      width: Math.round(node.style?.width as number),
      height: Math.round(node.style?.height as number),
    })
    expect(node.handles?.map((h) => h.type)).toEqual(node.type === 'workload' ? ['target', 'source'] : [])
  }
})
