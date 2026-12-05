import { beforeEach, describe, expect, it } from 'vitest'
import { loadCollapsedNamespaces, saveCollapsedNamespaces } from './nodePositions'

describe('collapsed namespaces persistence', () => {
  beforeEach(() => localStorage.clear())

  it('round-trips per namespace scope', () => {
    saveCollapsedNamespaces('all', new Set(['shop', 'db']))
    saveCollapsedNamespaces('shop,web', new Set(['web']))
    expect([...loadCollapsedNamespaces('all')].sort()).toEqual(['db', 'shop'])
    expect([...loadCollapsedNamespaces('shop,web')]).toEqual(['web'])
    expect(loadCollapsedNamespaces('other').size).toBe(0)
  })

  it('forgets a scope once nothing in it is collapsed', () => {
    saveCollapsedNamespaces('all', new Set(['shop']))
    saveCollapsedNamespaces('all', new Set())
    expect(loadCollapsedNamespaces('all').size).toBe(0)
    expect(localStorage.length).toBe(0)
  })

  it('ignores malformed stored values', () => {
    localStorage.setItem('kubelynx.collapsedNamespaces.all', '{"shop":true}')
    expect(loadCollapsedNamespaces('all').size).toBe(0)
    localStorage.setItem('kubelynx.collapsedNamespaces.all', '["shop",3,null]')
    expect([...loadCollapsedNamespaces('all')]).toEqual(['shop'])
    localStorage.setItem('kubelynx.collapsedNamespaces.all', 'not json')
    expect(loadCollapsedNamespaces('all').size).toBe(0)
  })
})
