import { describe, expect, it } from 'vitest'
import { flowId } from './topology'
import {
  addressSearch,
  hasViewParams,
  parseRefreshInterval,
  parseViewUrl,
  resolveSelection,
  serialiseViewUrl,
  shareableSearch,
  type ViewState,
} from './viewUrl'

const DEFAULTS: ViewState = {
  namespaces: ['default'],
  protocol: 'all',
  source: '',
  tab: 'graph',
  workload: null,
  flow: null,
  focus: { upstream: 1, downstream: 1 },
  problemsOnly: false,
  problemFilter: null,
}

const write = (view: Partial<ViewState>, search = '') => serialiseViewUrl({ ...DEFAULTS, ...view }, search, '')

describe('view URL', () => {
  it('reads defaults from an empty URL and writes none', () => {
    expect(parseViewUrl('')).toEqual(DEFAULTS)
    expect(write({})).toBe('')
  })

  it.each<[string, Partial<ViewState>]>([
    ['?namespace=shop,payments', { namespaces: ['shop', 'payments'] }],
    ['?protocol=http', { protocol: 'http' }],
    ['?source=istio', { source: 'istio' }],
    ['?tab=overview', { tab: 'overview' }],
    ['?workload=shop/cart', { workload: 'shop/cart' }],
    ['?workload=shop/cart&focus=2,all', { workload: 'shop/cart', focus: { upstream: 2, downstream: 'all' } }],
    ['?workload=shop/cart&focus=off', { workload: 'shop/cart', focus: 'off' }],
    ['?problems=1&issues=plaintext', { problemsOnly: true, problemFilter: 'plaintext' }],
  ])('round-trips %s', (search, view) => {
    expect(write(view)).toBe(search)
    expect(parseViewUrl(search)).toEqual({ ...DEFAULTS, ...view })
  })

  const flow = { source: 'shop/web', target: 'shop/cart', rate: 1, metric: 'requests' as const, query: '' }
  it.each([
    ['?flow=shop/web,shop/cart', flowId(flow)],
    ['?flow=shop/web,shop/cart,http', flowId({ ...flow, protocol: 'http' })],
    ['?flow=shop/web,shop/cart,http,8080', flowId({ ...flow, protocol: 'http', port: '8080' })],
    ['?flow=shop/web,shop/cart,,8080', flowId({ ...flow, port: '8080' })],
    ['?flow=shop/*,shop/cart,,,requests', flowId({ ...flow, source: 'shop/*', underlying: [] } as typeof flow)],
  ])('round-trips the flow in %s', (search, id) => {
    expect(write({ flow: id })).toBe(search)
    expect(parseViewUrl(search).flow).toBe(id)
  })

  it('escapes what a query string needs escaped', () => {
    const workload = `shop/a&b=c #%'+?é`
    const search = write({ workload })
    expect(new URL(search, 'http://test').search).toBe(search)
    expect(parseViewUrl(search).workload).toBe(workload)
  })

  it('writes focus only with a workload', () => {
    expect(write({ focus: 'off' })).toBe('')
  })

  // Istio stays explicit even as the default (issue #145): that default
  // changes once the cluster gains Beyla, and a link must not.
  it.each([
    ['beyla', 'beyla', ''],
    ['istio', 'beyla', '?source=istio'],
    ['istio', 'istio', '?source=istio'],
    ['beyla', 'istio', '?source=beyla'],
    // Not known yet, or /api/sources failed.
    ['', '', ''],
    ['istio', '', '?source=istio'],
    ['beyla', '', '?source=beyla'],
  ])('writes source "%s" with default "%s" as "%s"', (source, defaultSource, search) => {
    expect(serialiseViewUrl({ ...DEFAULTS, source }, '', defaultSource)).toBe(search)
  })

  it('keeps other parameters exactly as written and replaces its own', () => {
    const search = '?fixture=istio-problems&namespace=old&namespace=older&x=%2F&flag&refreshInterval=5000'
    expect(write({ namespaces: ['shop'] }, search)).toBe(
      '?fixture=istio-problems&x=%2F&flag&refreshInterval=5000&namespace=shop',
    )
  })

  it.each([
    ['blank or repeated namespaces', '?namespace=,%20,default,default'],
    ['a control character', '?workload=shop/a%00b&protocol=ht%0Atp'],
    ['a bidi override', '?workload=shop/%E2%80%AEtrac'],
    ['an endless value', `?workload=${'a'.repeat(5000)}&source=${'b'.repeat(5000)}`],
    ['unknown choices', '?tab=admin&focus=3,1&problems=yes&issues=constructor'],
    ['half a focus', '?focus=2'],
    ['too long a focus', '?focus=2,2,2'],
    ['a flow with one end', '?flow=shop/web'],
    ['a flow with too many fields', '?flow=a,b,c,d,e,f'],
    ["a flow that forges the ID's delimiters", '?flow=a->b|x,c'],
    ['malformed escapes', '?tab=%E0%A4%A'],
  ])('falls back to defaults for %s', (_what, search) => {
    expect(parseViewUrl(search)).toEqual(DEFAULTS)
  })

  it("tells a URL that describes a view from one that doesn't", () => {
    expect(hasViewParams('?fixture=small&refreshInterval=1000')).toBe(false)
    expect(hasViewParams('?fixture=small&tab=graph')).toBe(true)
  })

  it('names the namespace in a shared link only when nothing else would', () => {
    expect(shareableSearch(DEFAULTS, '', '')).toBe('?namespace=default')
    expect(shareableSearch(DEFAULTS, '?fixture=small', '')).toBe('?fixture=small&namespace=default')
    expect(shareableSearch({ ...DEFAULTS, source: 'istio' }, '', '')).toBe('?source=istio')
  })
})

describe('addressSearch', () => {
  it.each([
    ['', DEFAULTS, false],
    ['?namespace=default', DEFAULTS, true],
    ['?source=istio', { ...DEFAULTS, source: 'istio' }, true],
    ['?problems=1', { ...DEFAULTS, problemsOnly: true }, true],
    ['?problems=1', { ...DEFAULTS, problemsOnly: true }, false],
  ])('is "%s"', (search, view, savedProblemsOnly) => {
    expect(addressSearch(view, '', '', savedProblemsOnly)).toBe(search)
  })
})

describe('parseRefreshInterval', () => {
  it.each([
    ['', null],
    ['?refreshInterval=abc', null],
    ['?refreshInterval=-5', null],
    ['?refreshInterval=5000', 5000],
    ['?refreshInterval=1', 1000],
    ['?refreshInterval=Infinity', 2 ** 31 - 1],
  ])('%s is %s', (search, ms) => {
    expect(parseRefreshInterval(search)).toBe(ms)
  })
})

describe('resolveSelection', () => {
  const known = (id: string) => id === 'here'
  it.each([
    [{ workload: 'here', flow: 'here' }, { workload: 'here', flow: 'here', notice: null }],
    [{ workload: null, flow: null }, { workload: null, flow: null, notice: null }],
    [
      { workload: 'here', flow: 'gone' },
      { workload: 'here', flow: null, notice: 'Linked flow not found in this graph' },
    ],
    [
      { workload: 'gone', flow: null },
      { workload: null, flow: null, notice: 'Linked workload not found in this graph' },
    ],
  ])('keeps what the graph has of %j', (wanted, resolved) => {
    expect(resolveSelection(wanted, known, known)).toEqual(resolved)
  })
})
