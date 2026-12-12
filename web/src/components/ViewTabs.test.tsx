import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ViewTabs } from './ViewTabs'

describe('ViewTabs', () => {
  it('renders a tablist with the selected tab marked and only it in the tab order', () => {
    render(<ViewTabs active="graph" onChange={vi.fn()} />)
    expect(screen.getByRole('tablist', { name: 'Views' })).toBeInTheDocument()
    const overview = screen.getByRole('tab', { name: 'Overview' })
    const graph = screen.getByRole('tab', { name: 'Graph' })
    expect(overview).toHaveAttribute('aria-selected', 'false')
    expect(overview).toHaveAttribute('tabindex', '-1')
    expect(graph).toHaveAttribute('aria-selected', 'true')
    expect(graph).toHaveAttribute('tabindex', '0')
    expect(overview).toHaveAttribute('aria-controls', 'view-panel-overview')
  })

  it('switches view when a tab is clicked', async () => {
    const user = userEvent.setup({ delay: null })
    const onChange = vi.fn()
    render(<ViewTabs active="graph" onChange={onChange} />)
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    expect(onChange).toHaveBeenCalledWith('overview')
  })

  it('moves and selects with the arrow keys, and jumps with Home and End', async () => {
    const user = userEvent.setup({ delay: null })
    const onChange = vi.fn()
    render(<ViewTabs active="graph" onChange={onChange} />)
    const graph = screen.getByRole('tab', { name: 'Graph' })
    graph.focus()

    await user.keyboard('{ArrowRight}')
    expect(onChange).toHaveBeenLastCalledWith('overview')
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus()

    await user.keyboard('{Home}')
    expect(onChange).toHaveBeenLastCalledWith('overview')

    await user.keyboard('{End}')
    expect(onChange).toHaveBeenLastCalledWith('graph')

    await user.keyboard('{ArrowLeft}')
    expect(onChange).toHaveBeenLastCalledWith('overview')
  })

  it('leaves unrelated keys alone', async () => {
    const user = userEvent.setup({ delay: null })
    const onChange = vi.fn()
    render(<ViewTabs active="graph" onChange={onChange} />)
    screen.getByRole('tab', { name: 'Graph' }).focus()
    await user.keyboard('{ArrowDown}')
    expect(onChange).not.toHaveBeenCalled()
  })
})
