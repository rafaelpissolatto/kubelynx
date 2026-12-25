// The `big` fixture scenario (issue #125): a seeded, synthetic Beyla cluster
// with 300+ Workloads and 1000+ flows, for the performance work in #126.
// Regenerate the committed files after changing this with:
//   npm run fixtures:big
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Flow, Graph, NamespacesResponse, SourcesResponse, TimeseriesResponse, Workload } from '../src/lib/topology.ts'

export const BIG_SEED = 125

const TEAMS = 8
const WORKLOADS_PER_TEAM = 40
const CALLS_PER_WORKLOAD = 3
const START = 1767182400 // 2025-12-31T12:00:00Z
const STEP = 15
const POINTS = 60

// mulberry32: a small seeded PRNG, so the same seed gives the same cluster.
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function workload(namespace: string, name: string, ownerKind: string): Workload {
  return { id: `${namespace}/${name}`, name, namespace, ownerKind }
}

// beylaQuery renders the backend's drill-down PromQL for one Beyla flow.
function beylaQuery(src: Workload, dst: Workload, protocol: string, port: string): string {
  return (
    `sum(rate(beyla_network_flow_bytes_total{k8s_src_owner_name="${src.name}",k8s_src_namespace="${src.namespace}",` +
    `k8s_dst_owner_name="${dst.name}",k8s_dst_namespace="${dst.namespace}",transport="${protocol}",dst_port="${port}"}[1m]))`
  )
}

export interface BigScenario {
  topology: Graph
  namespaces: NamespacesResponse
  sources: SourcesResponse
  timeseries: TimeseriesResponse
}

export function generateBig(seed: number = BIG_SEED): BigScenario {
  const random = prng(seed)
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)]
  // Log-uniform between 100 B/s and 500 KB/s, like real flow rates.
  const rate = () => Math.round(100 * Math.pow(5000, random()) * 10) / 10

  const coredns = workload('platform', 'coredns', 'Deployment')
  const postgres = workload('platform', 'postgres', 'StatefulSet')
  const redis = workload('platform', 'redis', 'StatefulSet')
  const ingress = workload('platform', 'ingress', 'Deployment')
  const kafka = workload('platform', 'kafka', 'StatefulSet')
  const nodeAgent = workload('platform', 'node-agent', 'DaemonSet')
  const platform = [coredns, postgres, redis, ingress, kafka, nodeAgent]
  const teams: Workload[][] = []
  for (let t = 1; t <= TEAMS; t++) {
    const namespace = `team-${String(t).padStart(2, '0')}`
    const members: Workload[] = []
    for (let w = 1; w <= WORKLOADS_PER_TEAM; w++) {
      members.push(workload(namespace, `svc-${String(w).padStart(3, '0')}`, w % 10 === 0 ? 'StatefulSet' : 'Deployment'))
    }
    teams.push(members)
  }

  const edges = new Map<string, Flow>()
  const add = (src: Workload, dst: Workload, protocol: string, port: string) => {
    const key = `${src.id}->${dst.id}|${protocol}|${port}`
    if (src.id === dst.id || edges.has(key)) return
    edges.set(key, {
      source: src.id,
      target: dst.id,
      protocol,
      port,
      rate: rate(),
      metric: 'bytes',
      query: beylaQuery(src, dst, protocol, port),
    })
  }
  for (const [index, members] of teams.entries()) {
    for (const src of members) {
      for (let c = 0; c < CALLS_PER_WORKLOAD; c++) add(src, pick(members), 'TCP', '8080')
      if (random() < 0.25) add(src, pick(teams[(index + 1 + Math.floor(random() * (TEAMS - 1))) % TEAMS]), 'TCP', '8080')
      if (random() < 0.3) add(src, random() < 0.5 ? postgres : redis, 'TCP', random() < 0.5 ? '5432' : '6379')
      add(src, coredns, 'UDP', '53')
    }
    // Every team is reached from the ingress and publishes to Kafka.
    add(ingress, members[0], 'TCP', '8080')
    add(members[1], kafka, 'TCP', '9092')
  }
  add(nodeAgent, coredns, 'UDP', '53')

  const nodes = [...platform, ...teams.flat()].sort((a, b) => a.id.localeCompare(b.id))
  const flows = [...edges.values()].sort((a, b) =>
    a.source !== b.source ? a.source.localeCompare(b.source) : a.target.localeCompare(b.target),
  )
  const total = flows.reduce((sum, f) => sum + f.rate, 0)

  return {
    topology: { nodes, edges: flows },
    namespaces: { namespaces: [...new Set(nodes.map((n) => n.namespace))].sort(), all: 'all' },
    sources: { sources: ['beyla'], default: 'beyla' },
    timeseries: {
      source: 'beyla',
      range: '15m0s',
      step: STEP,
      start: START,
      end: START + (POINTS - 1) * STEP,
      series: [
        {
          id: 'bytes',
          label: 'Bytes',
          unit: 'bytes_per_second',
          points: Array.from({ length: POINTS }, (_, i) => ({
            time: START + i * STEP,
            value: Math.round(total * (0.9 + 0.2 * random())),
          })),
        },
      ],
    },
  }
}

// bigFiles renders the scenario as the committed files: compact JSON, since
// they're generated and large.
export function bigFiles(seed: number = BIG_SEED): Record<string, string> {
  const big = generateBig(seed)
  const render = (value: unknown) => JSON.stringify(value) + '\n'
  return {
    'topology.beyla.json': render(big.topology),
    'namespaces.json': render(big.namespaces),
    'sources.json': render(big.sources),
    'timeseries.beyla.json': render(big.timeseries),
  }
}

if (import.meta.main) {
  const dir = join(import.meta.dirname, 'scenarios', 'big')
  for (const [file, content] of Object.entries(bigFiles())) writeFileSync(join(dir, file), content)
}
