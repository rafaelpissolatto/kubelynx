import { describe, expect, it } from 'vitest'
import type { Flow } from './topology'
import {
  DEFAULT_ERROR_THRESHOLDS,
  errorLegendSeverities,
  errorPercent,
  errorPercentText,
  errorRateText,
  errorSeverity,
  formatErrorPercent,
  outcomeRows,
  sortFlows,
} from './flowErrors'

const flow = (target: string, rate: number, extra: Partial<Flow> = {}): Flow => ({
  source: 'mesh-frontend/frontend',
  target: `mesh-backend/${target}`,
  protocol: 'http',
  rate,
  metric: 'requests',
  query: 'q',
  ...extra,
})

const healthy = flow('healthy', 10, { errorRate: 0, outcomes: { '2xx': 10 } })
const warning = flow('warning', 10, { errorRate: 0.2, outcomes: { '2xx': 9.8, '5xx': 0.2 } })
const critical = flow('critical', 4, { errorRate: 1, outcomes: { '2xx': 3, grpc_error: 0.5, no_response: 0.5 } })
const tcp = flow('db', 2048, { protocol: 'tcp', metric: 'bytes' })

describe('errorPercent', () => {
  it('is errorRate over rate, as a percentage', () => {
    expect(errorPercent(warning)).toBeCloseTo(2)
    expect(errorPercent(critical)).toBe(25)
  })

  it('is 0 for a healthy L7 flow', () => {
    expect(errorPercent(healthy)).toBe(0)
  })

  it('is null for a flow without outcomes (TCP, Beyla), never 0', () => {
    expect(errorPercent(tcp)).toBeNull()
  })

  it('is 0 for an idle L7 flow rather than NaN', () => {
    expect(errorPercent(flow('idle', 0, { errorRate: 0, outcomes: { '2xx': 0 } }))).toBe(0)
  })

  it('treats a missing errorRate next to outcomes as 0', () => {
    expect(errorPercent(flow('x', 5, { outcomes: { '2xx': 5 } }))).toBe(0)
  })
})

describe('errorSeverity', () => {
  it('uses the default 1 % warning and 5 % critical thresholds', () => {
    expect(errorSeverity(healthy, DEFAULT_ERROR_THRESHOLDS)).toBeNull()
    expect(errorSeverity(warning, DEFAULT_ERROR_THRESHOLDS)).toBe('warning')
    expect(errorSeverity(critical, DEFAULT_ERROR_THRESHOLDS)).toBe('critical')
    expect(errorSeverity(tcp, DEFAULT_ERROR_THRESHOLDS)).toBeNull()
  })

  it('is inclusive at each threshold', () => {
    const thresholds = { warnPercent: 2, criticalPercent: 25 }
    expect(errorSeverity(flow('a', 100, { errorRate: 2, outcomes: { '5xx': 2 } }), thresholds)).toBe('warning')
    expect(errorSeverity(critical, thresholds)).toBe('critical')
    expect(errorSeverity(flow('b', 100, { errorRate: 1.99, outcomes: { '5xx': 1.99 } }), thresholds)).toBeNull()
  })

  it('follows configured thresholds', () => {
    expect(errorSeverity(warning, { warnPercent: 3, criticalPercent: 10 })).toBeNull()
  })
})

describe('formatting', () => {
  it('formats error percentages', () => {
    expect(formatErrorPercent(0)).toBe('0 %')
    expect(formatErrorPercent(0.04)).toBe('<0.1 %')
    expect(formatErrorPercent(4.123)).toBe('4.1 %')
    expect(formatErrorPercent(100)).toBe('100.0 %')
  })

  it('says n/a for a flow without outcomes', () => {
    expect(errorPercentText(tcp)).toBe('n/a')
    expect(errorRateText(tcp)).toBe('n/a')
    expect(errorPercentText(healthy)).toBe('0 %')
    expect(errorRateText(healthy)).toBe('0')
    expect(errorRateText(warning)).toBe('0.20')
    expect(errorRateText(flow('slow', 1000, { errorRate: 0.004, outcomes: { '5xx': 0.004 } }))).toBe('<0.01')
    expect(errorRateText(flow('busy', 1000, { errorRate: 123.4, outcomes: { '5xx': 123.4 } }))).toBe('123')
  })
})

describe('outcomeRows', () => {
  it('lists classes in a fixed order, flagging errors', () => {
    const rows = outcomeRows(flow('x', 10, { errorRate: 2, outcomes: { no_response: 1, '2xx': 6, '4xx': 1, '5xx': 1, mystery: 1 } }))
    expect(rows.map((r) => [r.label, r.rate, r.error])).toEqual([
      ['2xx', 6, false],
      ['4xx', 1, false],
      ['5xx', 1, true],
      ['no response', 1, true],
      ['mystery', 1, false],
    ])
  })

  it('labels gRPC errors', () => {
    expect(outcomeRows(critical).map((r) => r.label)).toEqual(['2xx', 'gRPC error', 'no response'])
  })

  it('is empty without outcomes', () => {
    expect(outcomeRows(tcp)).toEqual([])
  })
})

describe('errorLegendSeverities', () => {
  it('lists only the severities drawn, warning first', () => {
    expect(errorLegendSeverities([critical, healthy, undefined, warning], DEFAULT_ERROR_THRESHOLDS)).toEqual(['warning', 'critical'])
    expect(errorLegendSeverities([healthy, tcp], DEFAULT_ERROR_THRESHOLDS)).toEqual([])
  })
})

describe('sortFlows', () => {
  const flows = [tcp, healthy, warning, critical]
  const targets = (list: Flow[]) => list.map((f) => f.target.split('/')[1])

  it('sorts by rate descending by default', () => {
    expect(targets(sortFlows(flows, 'rate', 'desc'))).toEqual(['db', 'healthy', 'warning', 'critical'])
  })

  it('puts the worst error % first, n/a last', () => {
    expect(targets(sortFlows(flows, 'errorPercent', 'desc'))).toEqual(['critical', 'warning', 'healthy', 'db'])
  })

  it('keeps n/a last when ascending too', () => {
    expect(targets(sortFlows(flows, 'errorPercent', 'asc'))).toEqual(['healthy', 'warning', 'critical', 'db'])
  })

  it('sorts by errors per second', () => {
    expect(targets(sortFlows(flows, 'errorRate', 'desc'))).toEqual(['critical', 'warning', 'healthy', 'db'])
  })

  it('does not mutate its input', () => {
    sortFlows(flows, 'errorPercent', 'desc')
    expect(targets(flows)).toEqual(['db', 'healthy', 'warning', 'critical'])
  })
})
