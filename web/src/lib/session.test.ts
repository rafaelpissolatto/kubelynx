import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { allowedSelection, checkSession, claimSavedLayouts, NO_SIGN_IN, type Me } from './session'
import {
  loadCollapsedNamespaces,
  loadNodePositions,
  saveBandShape,
  saveCollapsedNamespaces,
  saveEdgeRoutes,
  saveNodePositions,
} from './nodePositions'

const me = (user: string): Me => ({ mode: 'proxy', user, limited: true, hasNamespaces: true, teams: ['a'] })
const answer = (res: Partial<Response>) => vi.stubGlobal('fetch', vi.fn(async () => res as Response))

afterEach(() => vi.unstubAllGlobals())

describe('checkSession', () => {
  it('returns who the user is', async () => {
    answer({ ok: true, status: 200, json: async () => me('ana') })
    expect(await checkSession()).toEqual({ status: 'known', me: me('ana') })
  })

  it.each([
        ['a redirect to a sign-in page', { status: 0, type: 'opaqueredirect' as const }, 'intercepted'],
    ['a 403 sign-in page', { status: 403 }, 'intercepted'],
    ['a sign-in page', { ok: true, status: 200, json: async () => JSON.parse('<html>') }, 'intercepted'],
    ['a 502', { ok: false, status: 502 }, 'unavailable'],
  ])('tells %s apart', async (_name, res, status) => {
    answer(res)
    expect(await checkSession()).toEqual({ status })
  })

  it.each([['oidc', true], [null, false]])('knows from a 401 whether it can sign in there (%s)', async (header, canSignIn) => {
    answer({ status: 401, headers: new Headers(header ? { 'KubeLynx-Sign-In': header } : {}) })
    expect(await checkSession()).toEqual({ status: 'signed-out', canSignIn })
  })

  it('reports a network failure as unavailable, not as signed out', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('failed'))))
    expect(await checkSession()).toEqual({ status: 'unavailable' })
  })
})

describe('claimSavedLayouts', () => {
  beforeEach(() => {
    localStorage.clear()
    claimSavedLayouts(NO_SIGN_IN)
    saveNodePositions('payments|auto', { 'payments/api': { x: 1, y: 2 } })
    saveEdgeRoutes('payments|auto', new Map())
    saveBandShape('payments', 'rows2')
    saveCollapsedNamespaces('payments', new Set(['payments']))
  })

  it("leaves nothing with another user's names in it", () => {
    claimSavedLayouts(me('ana'))
    saveNodePositions('payments|auto', { 'payments/api': { x: 1, y: 2 } })
    localStorage.setItem('kubelynx.theme', 'light')

    claimSavedLayouts(me('bo'))

    expect(JSON.stringify({ ...localStorage })).not.toContain('payments')
    expect(localStorage.getItem('kubelynx.theme')).toBe('light')
  })

  it("keeps the same user's layouts", () => {
    claimSavedLayouts(me('ana'))
    saveNodePositions('payments|auto', { 'payments/api': { x: 1, y: 2 } })
    claimSavedLayouts(me('ana'))
    expect(loadNodePositions('payments|auto')).toEqual({ 'payments/api': { x: 1, y: 2 } })
  })

  it.each([
    ['signs out', () => localStorage.removeItem('kubelynx.layoutOwner')],
    ['is replaced by another', () => localStorage.setItem('kubelynx.layoutOwner', 'bo')],
  ])('saves nothing more once the user %s, even in another tab', (_name, inAnotherTab) => {
    claimSavedLayouts(me('ana'))
    inAnotherTab()

    saveNodePositions('payments|auto', { 'payments/api': { x: 1, y: 2 } })
    saveEdgeRoutes('payments|auto', new Map())
    saveBandShape('payments', 'rows2')
    saveCollapsedNamespaces('payments', new Set(['payments']))

    expect(JSON.stringify({ ...localStorage })).not.toContain('payments')
  })

  it('touches nothing with sign-in off', () => {
    const before = { ...localStorage }
    claimSavedLayouts(NO_SIGN_IN)
    expect({ ...localStorage }).toEqual(before)
    expect(loadCollapsedNamespaces('payments')).toEqual(new Set(['payments']))
  })
})

describe('allowedSelection', () => {
  it('keeps what the user can see, else opens on their first namespace', () => {
    expect(allowedSelection(['b', 'x'], ['a', 'b'], 'all')).toEqual(['b'])
    expect(allowedSelection(['default'], ['a', 'b'], 'all')).toEqual(['a'])
    expect(allowedSelection(['default'], [], 'all')).toEqual(['all'])
  })
})
