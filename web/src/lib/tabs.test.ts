import { describe, expect, it } from 'vitest'
import { VIEW_TABS, tabIndexForKey, viewPanelId, viewTabId } from './tabs'

describe('tabIndexForKey', () => {
  it('moves right and wraps, moves left and wraps', () => {
    expect(tabIndexForKey('ArrowRight', 0, 2)).toBe(1)
    expect(tabIndexForKey('ArrowRight', 1, 2)).toBe(0)
    expect(tabIndexForKey('ArrowLeft', 0, 2)).toBe(1)
    expect(tabIndexForKey('ArrowLeft', 1, 2)).toBe(0)
  })

  it('jumps to the ends with Home and End', () => {
    expect(tabIndexForKey('Home', 1, 2)).toBe(0)
    expect(tabIndexForKey('End', 0, 2)).toBe(1)
  })

  it('ignores keys that are not part of the tablist model', () => {
    expect(tabIndexForKey('ArrowDown', 0, 2)).toBeNull()
    expect(tabIndexForKey('Enter', 0, 2)).toBeNull()
    expect(tabIndexForKey('Tab', 0, 2)).toBeNull()
  })

  it('returns null when there are no tabs', () => {
    expect(tabIndexForKey('ArrowRight', 0, 0)).toBeNull()
  })
})

describe('tab ids', () => {
  it('are stable and distinct per tab and per panel', () => {
    expect(VIEW_TABS.map((tab) => tab.id)).toEqual(['overview', 'graph'])
    expect(viewTabId('graph')).toBe('view-tab-graph')
    expect(viewPanelId('overview')).toBe('view-panel-overview')
  })
})
