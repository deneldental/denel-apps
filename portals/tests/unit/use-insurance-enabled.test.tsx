/**
 * Task 8.11 (flow 2.19) — `useInsuranceEnabled` is what the Insurance card in Accept Payment and the
 * Insurance payment method ask. Insurance is switched off at the clinic until it is used: the
 * Module Visibility setting (`settings/kv/module_visibility`) holds `{ insurance: false }`, and an
 * administrator switches it back on in Settings with no deploy.
 *
 * It FAILS CLOSED: only a setting that has been read, and does not say `insurance: false`, turns the
 * card and the method on. While the setting is still loading, or when it could not be read, they stay
 * off (a card shown for a moment, then taken away, would be worse than one that appears a moment late).
 * A module is hidden only when its flag is explicitly `false`, so a missing key, or no stored row at
 * all, means on once it has loaded.
 */
import { screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))

import { api } from '@/lib/api-client'
import { useInsuranceEnabled } from '@/shared/hooks/use-insurance-enabled'
import { renderWithRouter, settled } from './_test-utils'

const mockApiGet = vi.mocked(api.get)
const PATH = '/api/settings/kv/module_visibility'

function Probe({ enabled }: { enabled?: boolean }) {
  return <p data-testid="insurance">{String(useInsuranceEnabled(enabled))}</p>
}

/** What a mounted probe says once the setting has been asked for and answered (or has not been, yet). */
const says = () => screen.getByTestId('insurance').textContent

/**
 * Mount a probe against one answer from the server and wait until the setting has been read and drawn.
 * The mock starts from nothing each time: `settled` waits for every promise the mock ever handed out,
 * so the request that never comes back in the first scenario must not be remembered by the next.
 */
async function mountAnswering(answer: unknown) {
  mockApiGet.mockReset()
  mockApiGet.mockResolvedValue(answer as never)
  const view = renderWithRouter(<Probe />)
  await settled(view.queryClient, mockApiGet)
  return view
}

afterEach(() => vi.clearAllMocks())

describe('useInsuranceEnabled', () => {
  it('not loaded and error are off; an explicit false is off; absent is on', async () => {
    // Not loaded: the request is still on its way, and it stays off for as long as that takes.
    mockApiGet.mockReturnValue(new Promise(() => {}))
    const loading = renderWithRouter(<Probe />)
    await waitFor(() => expect(mockApiGet).toHaveBeenCalledWith(PATH))
    expect(says()).toBe('false')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(says()).toBe('false')
    loading.unmount()

    // Error: the setting could not be read.
    const failed = await mountAnswering({ success: false, error: 'Network error' })
    expect(says()).toBe('false')
    failed.unmount()

    // An explicit false: the clinic has switched Insurance off. (Read, drawn, and still off.)
    const off = await mountAnswering({ success: true, data: { insurance: false, labs: true } })
    expect(says()).toBe('false')
    off.unmount()

    // Absent: another module is hidden, this one has no flag, so it is on...
    const absent = await mountAnswering({ success: true, data: { labs: false } })
    await waitFor(() => expect(says()).toBe('true'))
    absent.unmount()

    // ...as is a clinic that has never saved the setting (the server answers null)...
    const neverSaved = await mountAnswering({ success: true, data: null })
    await waitFor(() => expect(says()).toBe('true'))
    neverSaved.unmount()

    // ...and one that switched Insurance on in Settings.
    const on = await mountAnswering({ success: true, data: { insurance: true } })
    await waitFor(() => expect(says()).toBe('true'))
    on.unmount()
  })

  it('does not ask the server while told not to (a picker that never lists Insurance)', async () => {
    mockApiGet.mockResolvedValue({ success: true, data: {} } as never)
    renderWithRouter(<Probe enabled={false} />)

    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(mockApiGet).not.toHaveBeenCalled()
    expect(says()).toBe('false')
  })
})
