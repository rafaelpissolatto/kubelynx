import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Flow } from '../lib/topology'
import type { FocusDepth } from '../lib/reachability'
import { WorkloadPanel } from './WorkloadPanel'

const flows: Flow[] = [
  { source: 'shop/web', target: 'shop/api', protocol: 'http', port: '80', rate: 2, metric: 'requests', query: '' },
]

function renderPanel(props: {
  focusMode?: boolean
  focusDepth?: FocusDepth
  onFocusDepthChange?: (depth: FocusDepth) => void
}) {
  render(
    <WorkloadPanel
      workloadId="shop/api"
      workload={{ id: 'shop/api', name: 'api', namespace: 'shop' }}
      flows={flows}
      source="istio"
      selectedFlowId={null}
      onSelectFlow={vi.fn()}
      focusMode={props.focusMode ?? true}
      onFocusModeChange={vi.fn()}
      focusDepth={props.focusDepth ?? { upstream: 1, downstream: 1 }}
      onFocusDepthChange={props.onFocusDepthChange ?? vi.fn()}
      focusCounts={{ callers: 4, dependencies: 7 }}
      onClose={vi.fn()}
    />,
  )
}

describe('WorkloadPanel focus depth', () => {
  it('offers a depth per direction, with the current one pressed', () => {
    renderPanel({ focusDepth: { upstream: 'all', downstream: 2 } })
    const callers = screen.getByRole('group', { name: 'Caller depth' })
    const dependencies = screen.getByRole('group', { name: 'Dependency depth' })
    expect(within(callers).getAllByRole('button').map((b) => b.textContent)).toEqual(['1 hop', '2 hops', 'All'])
    expect(within(callers).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(dependencies).getByRole('button', { name: '2 hops' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('changes one direction without touching the other', async () => {
    const user = userEvent.setup({ delay: null })
    const onFocusDepthChange = vi.fn()
    renderPanel({ focusDepth: { upstream: 2, downstream: 1 }, onFocusDepthChange })
    await user.click(within(screen.getByRole('group', { name: 'Dependency depth' })).getByRole('button', { name: 'All' }))
    expect(onFocusDepthChange).toHaveBeenCalledWith({ upstream: 2, downstream: 'all' })
  })

  it('shows how many workloads are lit in each direction', () => {
    renderPanel({})
    expect(screen.getByText('Callers: 4 · Dependencies: 7')).toBeInTheDocument()
  })

  it('hides the depth controls while focus mode is off', () => {
    renderPanel({ focusMode: false })
    expect(screen.queryByRole('group', { name: 'Caller depth' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Callers:/)).not.toBeInTheDocument()
  })
})
