import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_DISPLAY_OPTIONS } from '../lib/displayOptions'
import { IssuesSummary } from './IssuesSummary'
import { DisplayMenu } from './DisplayMenu'

describe('IssuesSummary', () => {
  it('shows each count as a button with an accessible name', () => {
    render(
      <IssuesSummary
        summary={{ erroring: 3, plaintext: 1, worstSeverity: 'warning' }}
        active={null}
        onToggle={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: '3 flows with errors' })).toHaveTextContent('3 erroring')
    expect(screen.getByRole('button', { name: '1 plaintext or mixed mTLS flow' })).toHaveTextContent('1 plaintext')
  })

  it('toggles the filter for the count clicked and marks the active one pressed', async () => {
    const user = userEvent.setup({ delay: null })
    const onToggle = vi.fn()
    render(
      <IssuesSummary
        summary={{ erroring: 2, plaintext: 4, worstSeverity: 'critical' }}
        active="plaintext"
        onToggle={onToggle}
      />,
    )
    expect(screen.getByRole('button', { name: /plaintext/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /errors/ })).toHaveAttribute('aria-pressed', 'false')
    await user.click(screen.getByRole('button', { name: /errors/ }))
    expect(onToggle).toHaveBeenCalledWith('erroring')
  })

  it('leaves a zero count out', () => {
    render(
      <IssuesSummary summary={{ erroring: 0, plaintext: 2, worstSeverity: null }} active={null} onToggle={vi.fn()} />,
    )
    expect(screen.queryByRole('button', { name: /errors/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /plaintext/ })).toBeInTheDocument()
  })

  it('keeps an active count that dropped to zero, so its filter can still be cleared', () => {
    render(
      <IssuesSummary summary={{ erroring: 0, plaintext: 2, worstSeverity: null }} active="erroring" onToggle={vi.fn()} />,
    )
    expect(screen.getByRole('button', { name: '0 flows with errors' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('says "No issues" when nothing is wrong', () => {
    render(
      <IssuesSummary summary={{ erroring: 0, plaintext: 0, worstSeverity: null }} active={null} onToggle={vi.fn()} />,
    )
    expect(screen.getByText('No issues')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('renders nothing for a source that observes neither (Beyla)', () => {
    const { container } = render(
      <IssuesSummary
        summary={{ erroring: null, plaintext: null, worstSeverity: null }}
        active={null}
        onToggle={vi.fn()}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })
})

describe('DisplayMenu: Show only problems', () => {
  it('turns the problems view on', async () => {
    const user = userEvent.setup({ delay: null })
    const onChange = vi.fn()
    render(<DisplayMenu drawnFlows={1} autoAnimation options={DEFAULT_DISPLAY_OPTIONS} onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: /Display/ }))
    const group = screen.getByRole('group', { name: 'Show only problems' })
    await user.click(group.querySelector('button[aria-pressed="false"]')!)
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_DISPLAY_OPTIONS, problemsOnly: true })
  })
})
