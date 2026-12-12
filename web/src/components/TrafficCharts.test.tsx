import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TrafficCharts } from './TrafficCharts'

const response = {
  source: 'beyla',
  range: '15m',
  step: 15,
  start: 1700000000,
  end: 1700000900,
  series: [
    {
      id: 'bytes',
      label: 'Bytes',
      unit: 'bytes_per_second',
      points: [{ time: 1700000000, value: 1024 }],
    },
  ],
}

function okResponse(body: unknown) {
  return Promise.resolve({ ok: true, json: async () => body } as Response)
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

afterEach(() => {
  setVisibility('visible')
  vi.unstubAllGlobals()
})

describe('TrafficCharts', () => {
  it('loads the traffic history and draws one chart per series', async () => {
    const fetchMock = vi.fn(() => okResponse(response))
    vi.stubGlobal('fetch', fetchMock)
    render(<TrafficCharts source="beyla" refreshIntervalMs={15000} paused={false} />)

    expect(await screen.findByRole('img', { name: /Bytes: 1\.0 KB\/s latest/ })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/timeseries?source=beyla&range=15m')
  })

  it('says when the source has no series rather than drawing nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(() => okResponse({ ...response, series: [] })))
    render(<TrafficCharts source="beyla" refreshIntervalMs={15000} paused={false} />)

    expect(await screen.findByText('No traffic history for this source.')).toBeInTheDocument()
  })

  it('shows a failed first load and retries it', async () => {
    const user = userEvent.setup({ delay: null })
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(
        Promise.resolve({ ok: false, status: 502, statusText: 'Bad Gateway', text: async () => 'boom' } as Response),
      )
      .mockImplementation(() => okResponse(response))
    vi.stubGlobal('fetch', fetchMock)
    render(<TrafficCharts source="beyla" refreshIntervalMs={15000} paused={false} />)

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load traffic history. boom")
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('img', { name: /Bytes/ })).toBeInTheDocument()
  })

  it("doesn't refetch when the browser tab is hidden, and refreshes when it's shown", async () => {
    const fetchMock = vi.fn(() => okResponse(response))
    vi.stubGlobal('fetch', fetchMock)
    render(<TrafficCharts source="beyla" refreshIntervalMs={15000} paused={false} />)
    await screen.findByRole('img', { name: /Bytes/ })

    setVisibility('hidden')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    setVisibility('visible')
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  })
})
