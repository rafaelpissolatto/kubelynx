import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SourceSelector } from './SourceSelector'

const chips = () =>
  screen.queryAllByRole('button').map((chip) => `${chip.textContent}${chip.getAttribute('aria-pressed') === 'true' ? '*' : ''}`)

describe('SourceSelector', () => {
  it.each<[string, string[], string, string[]]>([
    ['nothing before the sources are known', [], '', []],
    ['nothing when no source has data', [], 'beyla', []],
    ['nothing when the only source is active', ['istio'], 'istio', []],
    ['both sources', ['beyla', 'istio'], 'istio', ['Beyla', 'Istio*']],
    ['an active source without data, marked', ['istio'], 'beyla', ['Beyla (no data)*', 'Istio']],
    // The URL can hold anything; only the way out is shown.
    ['the only source when the active one is unknown', ['istio'], 'linkerd', ['Istio']],
  ])('shows %s', (_what, sources, selected, expected) => {
    render(<SourceSelector sources={sources} selected={selected} onChange={() => {}} />)
    expect(chips()).toEqual(expected)
  })

  it('switches to the source with data', async () => {
    const onChange = vi.fn()
    render(<SourceSelector sources={['istio']} selected="beyla" onChange={onChange} />)
    await userEvent.click(screen.getByRole('button', { name: 'Istio' }))
    expect(onChange).toHaveBeenCalledWith('istio')
  })
})
