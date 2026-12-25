import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { useViewUrl } from './useViewUrl'
import { parseViewUrl, type ViewState } from './viewUrl'

beforeEach(() => {
  localStorage.clear()
  window.history.replaceState(null, '', '/?workload=default/a')
})

describe('useViewUrl', () => {
  it('still adds an entry for a selection made after a popstate that changed nothing', () => {
    const view = parseViewUrl(window.location.search)
    const { rerender } = renderHook((props: { view: ViewState }) => useViewUrl(props.view, '', true, () => {}), {
      initialProps: { view },
    })
    const entries = window.history.length
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

    rerender({ view: { ...view, workload: 'default/b' } })
    expect(window.location.search).toBe('?workload=default/b')
    expect(window.history.length).toBe(entries + 1)
  })
})
