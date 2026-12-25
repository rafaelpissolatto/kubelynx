import { afterEach, describe, expect, it } from 'vitest'
import {
  animatesTraffic,
  DEFAULT_DISPLAY_OPTIONS,
  edgeLabelText,
  loadDisplayOptions,
  saveDisplayOptions,
} from './displayOptions'
import type { Flow } from './topology'

const KEY = 'kubelynx.display'

afterEach(() => {
  localStorage.clear()
})

describe('display options persistence', () => {
  it('defaults highlightPlaintext to on', () => {
    expect(DEFAULT_DISPLAY_OPTIONS.highlightPlaintext).toBe(true)
    expect(loadDisplayOptions().highlightPlaintext).toBe(true)
  })

  it('round-trips highlightPlaintext under the shared storage key', () => {
    saveDisplayOptions({ ...DEFAULT_DISPLAY_OPTIONS, highlightPlaintext: false })
    expect(JSON.parse(localStorage.getItem(KEY) ?? '{}').highlightPlaintext).toBe(false)
    expect(loadDisplayOptions().highlightPlaintext).toBe(false)
  })

  it('falls back to on when the stored value predates the option', () => {
    localStorage.setItem(KEY, JSON.stringify({ edgeLabels: 'rate', minimap: true }))
    const options = loadDisplayOptions()
    expect(options.highlightPlaintext).toBe(true)
    // The other fields still load: parsing is field by field.
    expect(options.edgeLabels).toBe('rate')
    expect(options.minimap).toBe(true)
  })

  it('falls back to on for a malformed value without discarding the rest', () => {
    localStorage.setItem(KEY, JSON.stringify({ highlightPlaintext: 'no', trafficAnimation: false }))
    const options = loadDisplayOptions()
    expect(options.highlightPlaintext).toBe(true)
    expect(options.trafficAnimation).toBe('off')
  })

  it('returns the defaults for unparseable JSON', () => {
    localStorage.setItem(KEY, '{not json')
    expect(loadDisplayOptions()).toEqual(DEFAULT_DISPLAY_OPTIONS)
  })

  it('defaults "show only problems" to off and persists it', () => {
    expect(loadDisplayOptions().problemsOnly).toBe(false)
    saveDisplayOptions({ ...DEFAULT_DISPLAY_OPTIONS, problemsOnly: true })
    expect(loadDisplayOptions().problemsOnly).toBe(true)
    localStorage.setItem(KEY, JSON.stringify({ problemsOnly: 'yes' }))
    expect(loadDisplayOptions().problemsOnly).toBe(false)
  })
})

describe('traffic animation', () => {
  it('is off by default only above 300 flows', () => {
    expect(animatesTraffic(loadDisplayOptions().trafficAnimation, true)).toBe(true)
    expect(animatesTraffic(loadDisplayOptions().trafficAnimation, false)).toBe(false)
  })

  it('follows an explicit choice at any size, across a reload', () => {
    saveDisplayOptions({ ...DEFAULT_DISPLAY_OPTIONS, trafficAnimation: 'on' })
    expect(animatesTraffic(loadDisplayOptions().trafficAnimation, false)).toBe(true)
    saveDisplayOptions({ ...DEFAULT_DISPLAY_OPTIONS, trafficAnimation: 'off' })
    expect(animatesTraffic(loadDisplayOptions().trafficAnimation, true)).toBe(false)
  })

  it('reads the old on/off setting: off was chosen, on may be just the default', () => {
    localStorage.setItem(KEY, JSON.stringify({ trafficAnimation: true }))
    expect(loadDisplayOptions().trafficAnimation).toBe('auto')
    localStorage.setItem(KEY, JSON.stringify({ trafficAnimation: false }))
    expect(loadDisplayOptions().trafficAnimation).toBe('off')
  })
})

describe('edgeLabelText', () => {
  const base: Flow = { source: 'a/a', target: 'b/b', protocol: 'http', rate: 12.3, metric: 'requests', query: 'q' }

  it('adds the error % to the rate label of a flow with outcomes', () => {
    expect(edgeLabelText({ ...base, errorRate: 0.5043, outcomes: { '2xx': 11.7957, '5xx': 0.5043 } }, 'rate')).toBe(
      '12 req/s · 4.1 % err',
    )
    expect(edgeLabelText({ ...base, errorRate: 0, outcomes: { '2xx': 12.3 } }, 'rate')).toBe('12 req/s · 0 % err')
  })

  it('leaves the rate alone for a flow without outcomes', () => {
    expect(edgeLabelText({ ...base, protocol: 'tcp', metric: 'bytes', rate: 2048 }, 'rate')).toBe('2.0 KB/s')
  })

  it('respects the label mode', () => {
    const flow = { ...base, errorRate: 1, outcomes: { '5xx': 1 } }
    expect(edgeLabelText(flow, 'none')).toBeUndefined()
    expect(edgeLabelText(flow, 'port')).not.toMatch(/err/)
  })
})
