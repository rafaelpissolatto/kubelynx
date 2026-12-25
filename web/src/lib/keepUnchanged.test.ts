import { describe, expect, it } from 'vitest'
import { keepUnchangedNodes } from './keepUnchanged'
import { finishLayout, planLayout } from './layout'
import type { Graph } from './topology'

const CANVAS = { width: 1000, height: 800 }

const graph: Graph = {
  nodes: [
    { id: 'shop/web', name: 'web', namespace: 'shop', ownerKind: 'Deployment' },
    { id: 'shop/cart', name: 'cart', namespace: 'shop', ownerKind: 'Deployment' },
    { id: 'data/db', name: 'db', namespace: 'data', ownerKind: 'StatefulSet' },
  ],
  edges: [
    { source: 'shop/web', target: 'shop/cart', protocol: 'http', port: '80', rate: 1, metric: 'requests', query: '' },
    { source: 'shop/cart', target: 'data/db', protocol: 'tcp', port: '5432', rate: 1, metric: 'requests', query: '' },
  ],
}

const nodesOf = async (g: Graph) => finishLayout(await planLayout(g, 'vertical', CANVAS)).nodes
const changed = (before: { id: string }[], after: { id: string }[]) =>
  after.filter((node) => !before.includes(node)).map((node) => node.id)

describe('keepUnchangedNodes', () => {
  it('keeps every node when only rates changed', async () => {
    const before = await nodesOf(graph)
    const after = await nodesOf({ ...graph, edges: graph.edges.map((e) => ({ ...e, rate: e.rate * 2 })) })
    expect(changed(before, after)).toHaveLength(after.length)
    expect(changed(before, keepUnchangedNodes(before, after))).toEqual([])
  })

  it('takes the new node when its owner kind or ports change', async () => {
    const before = await nodesOf(graph)
    const after = before.map((node) => {
      if (node.id === 'shop/web') {
        return { ...node, data: { ...node.data, workload: { ...graph.nodes[0], ownerKind: 'DaemonSet' } } }
      }
      return node.id === 'data/db' ? { ...node, data: { ...node.data, ports: ['tcp :6432'] } } : { ...node }
    })
    expect(changed(before, keepUnchangedNodes(before, after))).toEqual(['shop/web', 'data/db'])
  })

  it('takes the new node when a field this module has never heard of changes', async () => {
    const before = await nodesOf(graph)
    const after = before.map((node) =>
      node.id === 'shop/web' ? { ...node, data: { ...node.data, addedLater: { on: true } } } : { ...node },
    )
    expect(changed(before, keepUnchangedNodes(before, after))).toEqual(['shop/web'])
    expect(changed(after, keepUnchangedNodes(after, before))).toEqual(['shop/web'])
  })

  it('takes the new node when it moved, resized or appeared', async () => {
    const before = await nodesOf(graph)
    const after = before.map((node) => {
      if (node.id === 'shop/web') return { ...node, position: { x: 999, y: 0 } }
      return node.type === 'namespaceBand' ? { ...node, style: { ...node.style, width: 1 } } : { ...node }
    })
    const kept = keepUnchangedNodes(before.filter((n) => n.id !== 'data/db'), after)
    expect(changed(before, kept).sort()).toEqual(['data/db', 'namespace-band:data', 'namespace-band:shop', 'shop/web'])
  })
})
