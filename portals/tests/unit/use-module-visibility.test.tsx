/**
 * `useModuleVisibility` asks for `settings/kv/module_visibility` — a session-guarded read — so a
 * page that does not know yet whether anyone is signed in must be able to hold the request back
 * (walk problem P1-01: the sign-in page showed a red 401 for it). The shell passes `enabled` once
 * the session is known; everything that calls it with no argument still asks at once.
 */
import { waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))

import { api } from '@/lib/api-client'
import { useModuleVisibility } from '@/shared/hooks/use-module-visibility'
import { renderWithRouter, settled } from './_test-utils'

const mockApiGet = vi.mocked(api.get)
const PATH = '/api/settings/kv/module_visibility'

function Probe({ enabled }: { enabled?: boolean }) {
  const { hiddenIds, loaded } = useModuleVisibility(enabled)
  return (
    <>
      <p data-testid="hidden">{[...hiddenIds].sort().join(',')}</p>
      <p data-testid="loaded">{String(loaded)}</p>
    </>
  )
}

/** Let any request the first render started come back before looking. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

afterEach(() => vi.clearAllMocks())

describe('useModuleVisibility', () => {
  it('does not ask while disabled', async () => {
    mockApiGet.mockResolvedValue({ success: true, data: { labs: false } })
    renderWithRouter(<Probe enabled={false} />)

    await settle()

    expect(mockApiGet).not.toHaveBeenCalled()
  })

  it('asks once enabled, and hides what the admin switched off', async () => {
    mockApiGet.mockResolvedValue({ success: true, data: { labs: false, xrays: true } })
    const { rerender, getByTestId } = renderWithRouter(<Probe enabled={false} />)
    await settle()
    expect(mockApiGet).not.toHaveBeenCalled()

    rerender(<Probe enabled />)

    await waitFor(() => expect(getByTestId('hidden')).toHaveTextContent('labs'))
    expect(mockApiGet).toHaveBeenCalledWith(PATH)
    expect(mockApiGet).toHaveBeenCalledTimes(1)
  })

  it('asks at once when nobody says otherwise', async () => {
    mockApiGet.mockResolvedValue({ success: true, data: null })
    renderWithRouter(<Probe />)

    await waitFor(() => expect(mockApiGet).toHaveBeenCalledWith(PATH))
  })

  // Task 8.11: "nothing is hidden" and "the setting has not been read yet" look the same in `hiddenIds`
  // (an empty set). The Insurance card and method fail closed until the setting is known, so they ask
  // whether it has been read: `loaded`.
  it('says it has loaded only once the setting was read: not while disabled, loading or failed', async () => {
    // Disabled: nothing asked, so nothing is known.
    mockApiGet.mockResolvedValue({ success: true, data: { labs: false } })
    const disabled = renderWithRouter(<Probe enabled={false} />)
    await settle()
    expect(disabled.getByTestId('loaded')).toHaveTextContent('false')
    disabled.unmount()

    // Loading: the request is on its way.
    mockApiGet.mockReturnValue(new Promise(() => {}))
    const loading = renderWithRouter(<Probe />)
    await waitFor(() => expect(mockApiGet).toHaveBeenCalledWith(PATH))
    await settle()
    expect(loading.getByTestId('loaded')).toHaveTextContent('false')
    loading.unmount()

    // Failed: it could not be read, which is not the same as nothing being hidden. `settled` waits INSIDE
    // act for the answer to come back and be drawn (the error state lands in the same breath, so no stray
    // update is reported); it waits for every promise the mock ever returned, including the request above
    // that never answers, so the mock starts from nothing.
    mockApiGet.mockReset()
    mockApiGet.mockResolvedValue({ success: false, error: 'Network error' })
    const failed = renderWithRouter(<Probe />)
    await settled(failed.queryClient, mockApiGet)
    expect(failed.getByTestId('loaded')).toHaveTextContent('false')
    expect(failed.getByTestId('hidden')).toBeEmptyDOMElement()
    failed.unmount()

    // Read: loaded, whether the clinic hides something or has never saved the setting at all.
    mockApiGet.mockResolvedValue({ success: true, data: { labs: false } })
    const read = renderWithRouter(<Probe />)
    await waitFor(() => expect(read.getByTestId('loaded')).toHaveTextContent('true'))
    expect(read.getByTestId('hidden')).toHaveTextContent('labs')
    read.unmount()

    mockApiGet.mockResolvedValue({ success: true, data: null })
    const neverSaved = renderWithRouter(<Probe />)
    await waitFor(() => expect(neverSaved.getByTestId('loaded')).toHaveTextContent('true'))
    expect(neverSaved.getByTestId('hidden')).toBeEmptyDOMElement()
  })
})
