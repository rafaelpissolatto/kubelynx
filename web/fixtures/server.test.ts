import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createFixtureServer } from './server.ts'

const page = (query = '') => `http://localhost:5173/${query}`

function get(server: ReturnType<typeof createFixtureServer>, url: string, referer = page()) {
  const res = server.handle({ url, referer })
  if (res === null) throw new Error(`${url} was not handled`)
  return { ...res, json: () => JSON.parse(res.body) }
}

describe('fixture server', () => {
  it('serves the small scenario when the page has no ?fixture=', () => {
    const res = get(createFixtureServer(), '/api/sources')

    expect(res.status).toBe(200)
    expect(res.contentType).toBe('application/json')
    expect(res.json()).toEqual({ sources: ['beyla'], default: 'beyla' })
  })

  it("serves the scenario named by the page's ?fixture=", () => {
    const res = get(createFixtureServer(), '/api/sources', page('?fixture=istio-problems&namespace=shop'))

    expect(res.json()).toEqual({ sources: ['beyla', 'istio'], default: 'beyla' })
  })

  it('serves a cluster with Istio only: Istio is the default, and Beyla has no flows', () => {
    const server = createFixtureServer()
    const referer = page('?fixture=istio-only')

    expect(get(server, '/api/sources', referer).json()).toEqual({ sources: ['istio'], default: 'istio' })
    expect(get(server, '/api/topology?namespace=all&source=istio', referer).json().edges).toHaveLength(4)
    // An omitted source is still Beyla, as in the backend.
    expect(get(server, '/api/topology?namespace=all', referer).json()).toEqual({ nodes: [], edges: [] })
  })

  it('answers 404 with the valid names for an unknown scenario', () => {
    const res = get(createFixtureServer(), '/api/sources', page('?fixture=istio-problem'))

    expect(res.status).toBe(404)
    expect(res.body).toBe(
      'unknown fixture "istio-problem" (valid: big, empty, flaky, istio-only, istio-problems, oidc, session-expired, signed-in-admin, signed-in-no-namespaces, signed-in-team, signed-out, small, unreachable)\n',
    )
  })

  describe('sign-in and access', () => {
    const status = (server: ReturnType<typeof createFixtureServer>, url: string, fixture: string) =>
      get(server, url, page(`?fixture=${fixture}`)).status

    it('has sign-in off unless the scenario turns it on', () => {
      expect(get(createFixtureServer(), '/api/me').json().mode).toBe('none')
      expect(get(createFixtureServer(), '/api/me', page('?fixture=signed-in-admin')).json()).toMatchObject({
        user: 'admin@example.com',
        limited: false,
      })
    })

    it("refuses a limited user any selection with a namespace that isn't theirs", () => {
      const server = createFixtureServer()

      expect(status(server, '/api/topology?namespace=shop,payments', 'signed-in-team')).toBe(200)
      expect(status(server, '/api/topology?namespace=shop,data', 'signed-in-team')).toBe(403)
      expect(status(server, '/api/topology', 'signed-in-team')).toBe(403)
      expect(status(server, '/api/topology?namespace=all', 'signed-in-no-namespaces')).toBe(200)
      expect(status(server, '/api/topology', 'signed-in-no-namespaces')).toBe(403)
    })

    it('names nothing outside the team’s namespaces', () => {
      for (const source of ['beyla', 'istio']) {
        const res = get(createFixtureServer(), `/api/topology?namespace=all&source=${source}`, page('?fixture=signed-in-team'))
        expect(res.body).toContain('other-namespaces')
        expect(res.body).not.toMatch(/data|legacy|redis|batch/)
      }
    })

    it('ends the session after 3 loads, and starts it again when the page opens', () => {
      const server = createFixtureServer()
      const load = () => status(server, '/api/topology?namespace=shop', 'session-expired')

      expect([load(), load(), load(), load(), load()]).toEqual([200, 200, 200, 401, 401])
      expect(status(server, '/api/me', 'session-expired')).toBe(200)
      expect(load()).toBe(200)
    })

    it('answers everything with 401 when signed out', () => {
      expect(status(createFixtureServer(), '/api/me', 'signed-out')).toBe(401)
      expect(status(createFixtureServer(), '/api/topology', 'signed-out')).toBe(401)
    })
  })

  it('treats a name that is only an object property as unknown', () => {
    expect(get(createFixtureServer(), '/api/sources', page('?fixture=toString')).status).toBe(404)
  })

  describe('topology', () => {
    type Edge = { source: string; target: string; protocol: string }
    const edges = (body: { edges: Edge[] }) => body.edges.map((e) => `${e.source}->${e.target}`).sort()
    const nodes = (body: { nodes: { id: string }[] }) => body.nodes.map((n) => n.id).sort()

    it('keeps a flow when either end is in a selected namespace, as the backend does', () => {
      const body = get(createFixtureServer(), '/api/topology?namespace=data&protocol=all&source=beyla').json()

      expect(edges(body)).toEqual(['data/postgres->data/redis', 'shop/cart->data/redis', 'shop/checkout->data/postgres'])
      expect(nodes(body)).toEqual(['data/postgres', 'data/redis', 'shop/cart', 'shop/checkout'])
    })

    it('accepts several namespaces, comma-separated', () => {
      const body = get(createFixtureServer(), '/api/topology?namespace=kube-system,%20data&source=beyla').json()

      expect(edges(body)).toEqual([
        'data/postgres->data/redis',
        'shop/cart->data/redis',
        'shop/cart->kube-system/coredns',
        'shop/checkout->data/postgres',
        'shop/web->kube-system/coredns',
      ])
    })

    it('treats all as every namespace only when it is the only one, as the backend does', () => {
      const body = get(createFixtureServer(), '/api/topology?namespace=all,data').json()

      expect(edges(body)).toEqual(['data/postgres->data/redis', 'shop/cart->data/redis', 'shop/checkout->data/postgres'])
    })

    it('keeps everything for namespace=all, and nothing for the default namespace', () => {
      const server = createFixtureServer()

      expect(edges(get(server, '/api/topology?namespace=all&source=beyla').json())).toHaveLength(8)
      // No ?namespace= means "default", which the small cluster doesn't use.
      expect(get(server, '/api/topology?source=beyla').json()).toEqual({ nodes: [], edges: [] })
    })

    it('serves the selected source, and an empty graph for a source the scenario lacks', () => {
      const server = createFixtureServer()
      const istio = get(server, '/api/topology?namespace=all&source=istio', page('?fixture=istio-problems')).json()

      expect(istio.edges.every((e: { metric: string; security?: string }) => e.security !== undefined)).toBe(true)
      expect(edges(istio)).toContain('legacy/batch->payments/ledger')
      expect(get(server, '/api/topology?namespace=all&source=istio').json()).toEqual({ nodes: [], edges: [] })
    })

    it('keeps flows whose protocol label matches the filter', () => {
      const server = createFixtureServer()
      const grpc = get(server, '/api/topology?namespace=all&protocol=grpc&source=istio', page('?fixture=istio-problems')).json()
      const tcp = get(server, '/api/topology?namespace=all&protocol=tcp&source=beyla').json()

      expect(edges(grpc)).toEqual(['shop/cart->payments/ledger'])
      // Beyla's labels are upper-case transports; the filter matches them.
      expect(tcp.edges.map((e: Edge) => e.protocol)).toEqual(Array(6).fill('TCP'))
    })

    it('rejects an invalid protocol or source with the backend\'s 400', () => {
      const server = createFixtureServer()

      const protocol = get(server, '/api/topology?namespace=all&protocol=udp')
      expect(protocol.status).toBe(400)
      expect(protocol.body).toBe('invalid protocol "udp" (valid: all, http, grpc, tcp)\n')
      const source = get(server, '/api/topology?namespace=all&source=linkerd')
      expect(source.status).toBe(400)
      expect(source.body).toBe('invalid source "linkerd" (valid: beyla, istio)\n')
    })
  })

  it('answers 502 from the Prometheus-backed endpoints when unreachable, as the backend does', () => {
    const server = createFixtureServer()
    const unreachable = page('?fixture=unreachable')

    for (const url of ['/api/topology?namespace=all', '/api/sources', '/api/namespaces', '/api/timeseries?source=beyla']) {
      const res = get(server, url, unreachable)
      expect([url, res.status, res.body]).toEqual([url, 502, 'failed to query prometheus\n'])
    }
    // These never query Prometheus.
    expect(get(server, '/api/config', unreachable).json()).toEqual({
      refreshIntervalMs: 15000,
      namespaceWarnThreshold: 6,
      errorWarnPercent: 1,
      errorCriticalPercent: 5,
    })
    expect(get(server, '/api/protocols', unreachable).json()).toEqual({ protocols: ['all', 'http', 'grpc', 'tcp'] })
  })

  it('fails topology requests in bursts when flaky, long enough to trip the refresh warning', () => {
    const server = createFixtureServer()
    const flaky = page('?fixture=flaky')
    const statuses = Array.from({ length: 10 }, () => get(server, '/api/topology?namespace=all', flaky).status)

    // The UI warns after two failures in a row (#123), and the run of
    // successes shows the recovery.
    expect(statuses).toEqual([200, 200, 502, 502, 502, 200, 200, 502, 502, 502])
    expect(get(server, '/api/topology?namespace=all', flaky).json().edges).toHaveLength(8)
    expect(get(server, '/api/sources', flaky).status).toBe(200)
  })

  it("serves the source's timeseries for the requested range, with no series for a missing source", () => {
    const server = createFixtureServer()
    const istio = get(server, '/api/timeseries?source=istio&range=1h', page('?fixture=istio-problems')).json()

    expect(istio.range).toBe('1h0m0s')
    expect(istio.series.map((s: { id: string }) => s.id)).toEqual(['requests', 'latency'])
    expect(get(server, '/api/timeseries?source=beyla').json().range).toBe('15m0s')
    expect(get(server, '/api/timeseries?range=90s', page('?fixture=istio-problems')).status).toBe(400)
    expect(get(server, '/api/timeseries?range=5m', page('?fixture=istio-problems')).json().range).toBe('5m0s')
    expect(get(server, '/api/timeseries?range=0.5h').json().range).toBe('30m0s')
    expect(get(server, '/api/timeseries?range=1h30s').status).toBe(400)
    const missing = get(server, '/api/timeseries?source=istio').json()
    expect([missing.source, missing.series]).toEqual(['istio', []])
  })

  it('answers 404 for an endpoint the API does not have, and leaves other paths alone', () => {
    const server = createFixtureServer()

    expect(get(server, '/api/flows').status).toBe(404)
    expect(server.handle({ url: '/src/main.tsx', referer: page() })).toBeNull()
  })

  it('rejects an invalid timeseries source or range with the backend\'s 400, before any 502', () => {
    const server = createFixtureServer()
    const unreachable = page('?fixture=unreachable')

    expect(get(server, '/api/timeseries?source=linkerd', unreachable)).toMatchObject({
      status: 400,
      body: 'invalid source "linkerd" (valid: beyla, istio)\n',
    })
    expect(get(server, '/api/timeseries?range=2h', unreachable)).toMatchObject({
      status: 400,
      body: 'invalid range "2h" (valid: 5m0s to 1h0m0s)\n',
    })
    expect(get(server, '/api/timeseries?range=15').body).toBe('invalid range "15": time: missing unit in duration "15"\n')
    expect(get(server, '/api/timeseries?range=1d').body).toBe('invalid range "1d": time: unknown unit "d" in duration "1d"\n')
    expect(get(server, '/api/timeseries?range=soon').body).toBe('invalid range "soon": time: invalid duration "soon"\n')
    expect(get(server, '/api/topology?namespace=all&protocol=udp', unreachable).status).toBe(400)
  })

  it('never reads a file outside the scenario for a crafted source', () => {
    const server = createFixtureServer()

    for (const url of ['/api/timeseries?source=./../../../package', '/api/topology?source=../../../package']) {
      expect([url, get(server, url).status]).toEqual([url, 400])
    }
  })

  it('spends no flaky turn on a request the backend would reject', () => {
    const server = createFixtureServer()
    const flaky = page('?fixture=flaky')
    get(server, '/api/topology?protocol=udp', flaky)
    get(server, '/api/topology?source=linkerd', flaky)
    const statuses = Array.from({ length: 5 }, () => get(server, '/api/topology?namespace=all', flaky).status)

    expect(statuses).toEqual([200, 200, 502, 502, 502])
  })

  it('serves every endpoint, for every source it lists, in every scenario with data', () => {
    const server = createFixtureServer()
    for (const scenario of ['big', 'empty', 'flaky', 'istio-only', 'istio-problems', 'small']) {
      const referer = page(`?fixture=${scenario}`)
      const { sources } = get(server, '/api/sources', referer).json()
      const urls = ['/api/config', '/api/namespaces', '/api/protocols']
      for (const source of ['beyla', ...sources]) urls.push(`/api/topology?namespace=all&source=${source}`, `/api/timeseries?source=${source}`)
      for (const url of urls) {
        // A fresh server each time, so flaky's failures don't count here.
        const res = get(createFixtureServer(), url, referer)
        expect([scenario, url, res.status]).toEqual([scenario, url, 200])
        expect(() => res.json()).not.toThrow()
      }
    }
  })

  it('answers 500 naming the file when a scenario lacks one, or has one that is not JSON', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kubelynx-fixtures-'))
    try {
      mkdirSync(join(dir, 'scenarios', 'small'), { recursive: true })
      mkdirSync(join(dir, 'shared'))
      writeFileSync(join(dir, 'scenarios', 'small', 'namespaces.json'), '{"namespaces": [')
      const server = createFixtureServer(dir)

      expect(get(server, '/api/sources')).toMatchObject({ status: 500, body: expect.stringContaining('sources.json') })
      expect(get(server, '/api/namespaces')).toMatchObject({
        status: 500,
        body: expect.stringContaining('scenarios/small/namespaces.json'),
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
