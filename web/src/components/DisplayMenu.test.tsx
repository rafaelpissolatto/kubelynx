import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { DEFAULT_DISPLAY_OPTIONS } from '../lib/displayOptions'
import { DisplayMenu } from './DisplayMenu'

it('states when automatic traffic animation is off, and lets the user turn it on', async () => {
  const user = userEvent.setup({ delay: null })
  const onChange = vi.fn()
  const { rerender } = render(<DisplayMenu options={DEFAULT_DISPLAY_OPTIONS} drawnFlows={12} autoAnimation onChange={onChange} />)
  await user.click(screen.getByRole('button', { name: /Display/ }))
  expect(screen.getByText(/12 drawn now: on\./)).toBeInTheDocument()

  rerender(<DisplayMenu options={DEFAULT_DISPLAY_OPTIONS} drawnFlows={1438} autoAnimation={false} onChange={onChange} />)
  expect(screen.getByText(/off above 300 flows.*1438 drawn now: off\./)).toBeInTheDocument()

  const choice = within(screen.getByRole('group', { name: 'Traffic animation' }))
  expect(choice.getByRole('button', { name: 'Auto' })).toHaveAttribute('aria-pressed', 'true')
  await user.click(choice.getByRole('button', { name: 'On' }))
  expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_DISPLAY_OPTIONS, trafficAnimation: 'on' })
})

it('says nothing about the current state when the user chose On or Off', async () => {
  const user = userEvent.setup({ delay: null })
  const options = { ...DEFAULT_DISPLAY_OPTIONS, trafficAnimation: 'off' as const }
  render(<DisplayMenu options={options} drawnFlows={8} autoAnimation onChange={vi.fn()} />)
  await user.click(screen.getByRole('button', { name: /Display/ }))
  expect(screen.getByText(/off above 300 flows/)).toBeInTheDocument()
  expect(screen.queryByText(/drawn now/)).not.toBeInTheDocument()
})
