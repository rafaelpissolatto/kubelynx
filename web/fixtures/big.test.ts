import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bigFiles, generateBig } from './big.ts'
import { createFixtureServer } from './server.ts'

describe('big scenario', () => {
  it('has 300+ Workloads and 1000+ flows across 8+ namespaces', () => {
    const { topology, namespaces } = generateBig()

    expect(topology.nodes.length).toBeGreaterThanOrEqual(300)
    expect(topology.edges.length).toBeGreaterThanOrEqual(1000)
    expect(namespaces.namespaces.length).toBeGreaterThanOrEqual(8)
    expect(new Set(topology.nodes.map((n) => n.namespace))).toEqual(new Set(namespaces.namespaces))
  })

  it('only has flows between its own Workloads, each flow once, and no idle Workloads', () => {
    const { topology } = generateBig()
    const ids = new Set(topology.nodes.map((n) => n.id))
    const keys = topology.edges.map((e) => `${e.source}->${e.target}|${e.protocol}|${e.port}`)

    expect(topology.edges.every((e) => ids.has(e.source) && ids.has(e.target) && e.source !== e.target)).toBe(true)
    // The backend only returns Workloads that some flow touches.
    const touched = new Set(topology.edges.flatMap((e) => [e.source, e.target]))
    expect(topology.nodes.filter((n) => !touched.has(n.id))).toEqual([])
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('is the same for the same seed', () => {
    expect(generateBig()).toEqual(generateBig())
  })

  it('matches the committed files; run `npm run fixtures:big` after changing the generator', () => {
    for (const [file, content] of Object.entries(bigFiles())) {
      const committed = readFileSync(join(import.meta.dirname, 'scenarios', 'big', file), 'utf8')
      expect([file, committed === content]).toEqual([file, true])
    }
  })

  it('is served by ?fixture=big', () => {
    const res = createFixtureServer().handle({
      url: '/api/topology?namespace=all&source=beyla',
      referer: 'http://localhost:5173/?fixture=big',
    })

    expect(JSON.parse(res?.body ?? '{}').edges.length).toBeGreaterThanOrEqual(1000)
  })
})
