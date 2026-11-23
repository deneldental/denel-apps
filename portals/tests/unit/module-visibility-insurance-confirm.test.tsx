/**
 * Task 8.18 (P2-81c) — a warning when Insurance is switched on.
 *
 * The `insurance` payment method posts to GL 1210, an insurer receivable, but "money received" (the day's
 * totals, the digest, the period report, the daily report's till) counts every method except Wallet credit,
 * so with Insurance on a claim is counted as cash in hand before the insurer has paid. The accountant has to
 * decide how a claim is counted first. Turning Insurance from hidden to shown therefore asks first, with the
 * project's confirm dialog; Cancel (or dismissing the dialog) changes and saves nothing, and the switch stays
 * off. Switching Insurance off, and every other module either way, saves at once as before.
 *
 * The section is real; only the network is stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(), put: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { toast } from 'sonner'
import { ModuleVisibilitySection } from '@/features/settings/components/module-visibility-section'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const mockApiGet = vi.mocked(api.get)
const mockApiPut = vi.mocked(api.put)

const TITLE = 'Switch Insurance on?'
const BODY =
  "A payment taken with the Insurance method is counted as money received in the day's totals, although the insurer has not paid yet. Agree with your accountant how insurance claims are counted before you switch this on."
const PUT_PATH = '/api/settings/kv/module_visibility'

beforeEach(() => {
  mockApiPut.mockResolvedValue({ success: true })
})
afterEach(() => vi.clearAllMocks())

/** Render the section with what the clinic has stored, and wait until its switches are live. */
async function mount(stored: Record<string, boolean>) {
  mockApiGet.mockResolvedValue({ success: true, data: stored })
  renderWithRouter(<ModuleVisibilitySection />)
  const insurance = screen.getByRole('switch', { name: /insurance/i })
  await waitFor(() => expect(insurance).not.toBeDisabled())
  return insurance
}

describe('turning Insurance on', () => {
  it('asks first, in plain words, and saves nothing until Switch on is pressed', async () => {
    const insurance = await mount({ insurance: false, labs: false })
    expect(insurance).not.toBeChecked()

    fireEvent.click(insurance)

    expect(await screen.findByText(TITLE)).toBeInTheDocument()
    expect(screen.getByText(BODY)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Switch on' })).toBeInTheDocument()
    expect(mockApiPut).not.toHaveBeenCalled()
    // Nothing has changed on screen either: the switch is still off.
    expect(insurance).not.toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: 'Switch on' }))

    await waitFor(() => expect(mockApiPut).toHaveBeenCalledTimes(1))
    // The whole map is written, the other modules as stored.
    expect(mockApiPut).toHaveBeenCalledWith(PUT_PATH, { value: { insurance: true, labs: false } })
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Insurance shown'))
    await waitFor(() => expect(screen.queryByText(TITLE)).not.toBeInTheDocument())
    expect(insurance).toBeChecked()
  })

  it('Cancel changes and saves nothing: the switch stays off', async () => {
    const insurance = await mount({ insurance: false })

    fireEvent.click(insurance)
    expect(await screen.findByText(TITLE)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(screen.queryByText(TITLE)).not.toBeInTheDocument())
    expect(mockApiPut).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
    expect(insurance).not.toBeChecked()
    expect(insurance).not.toBeDisabled()
  })

  it('dismissing the dialog with Escape is the same as Cancel', async () => {
    const user = userEvent.setup()
    const insurance = await mount({ insurance: false })

    fireEvent.click(insurance)
    expect(await screen.findByText(TITLE)).toBeInTheDocument()
    await user.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByText(TITLE)).not.toBeInTheDocument())
    expect(mockApiPut).not.toHaveBeenCalled()
    expect(insurance).not.toBeChecked()
  })

  it('asks again the next time, after a Cancel', async () => {
    const insurance = await mount({ insurance: false })

    fireEvent.click(insurance)
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByText(TITLE)).not.toBeInTheDocument())
    fireEvent.click(insurance)

    expect(await screen.findByText(TITLE)).toBeInTheDocument()
    expect(mockApiPut).not.toHaveBeenCalled()
  })
})

describe('everything else saves at once, as before', () => {
  it('turning another module on asks nothing', async () => {
    await mount({ insurance: false, labs: false })

    fireEvent.click(screen.getByRole('switch', { name: /^labs$/i }))

    await waitFor(() => expect(mockApiPut).toHaveBeenCalledTimes(1))
    expect(mockApiPut).toHaveBeenCalledWith(PUT_PATH, { value: { insurance: false, labs: true } })
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })

  it('turning Insurance OFF asks nothing', async () => {
    // No row for Insurance means it is shown; the switch turns it off.
    const insurance = await mount({ labs: false })
    expect(insurance).toBeChecked()

    fireEvent.click(insurance)

    await waitFor(() => expect(mockApiPut).toHaveBeenCalledTimes(1))
    expect(mockApiPut).toHaveBeenCalledWith(PUT_PATH, { value: { labs: false, insurance: false } })
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Insurance hidden'))
  })

  it('a module already shown by an explicit true is turned off at once too', async () => {
    const insurance = await mount({ insurance: true })

    fireEvent.click(insurance)

    await waitFor(() => expect(mockApiPut).toHaveBeenCalledTimes(1))
    expect(mockApiPut).toHaveBeenCalledWith(PUT_PATH, { value: { insurance: false } })
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })
})
