import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadFocusDepth, saveFocusDepth } from './focusDepth'

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('focus depth persistence', () => {
  it('defaults to one hop each way', () => {
    expect(loadFocusDepth()).toEqual({ upstream: 1, downstream: 1 })
  })

  it('round-trips every depth', () => {
    saveFocusDepth({ upstream: 'all', downstream: 2 })
    expect(loadFocusDepth()).toEqual({ upstream: 'all', downstream: 2 })
  })

  it('falls back per direction on a stored value it does not recognize', () => {
    localStorage.setItem('kubelynx.focusDepth', JSON.stringify({ upstream: 7, downstream: 'all' }))
    expect(loadFocusDepth()).toEqual({ upstream: 1, downstream: 'all' })
    localStorage.setItem('kubelynx.focusDepth', '{not json')
    expect(loadFocusDepth()).toEqual({ upstream: 1, downstream: 1 })
  })

  it('falls back to the default when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(() => saveFocusDepth({ upstream: 2, downstream: 2 })).not.toThrow()
    expect(loadFocusDepth()).toEqual({ upstream: 1, downstream: 1 })
  })
})
