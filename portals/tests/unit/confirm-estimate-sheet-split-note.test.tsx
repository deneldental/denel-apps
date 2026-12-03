/**
 * Task 8.22-C-4 (P2-210) — a split confirm hides the remainder, so the sheet says where it goes.
 *
 * Reception can untick a service on the Confirm sheet to issue only part of the estimate. The unticked
 * service becomes a new draft estimate that is invisible on the row and in the ledger while the first
 * invoice is open, and comes back as Confirm & pay once that invoice is paid. A receptionist who splits
 * thought the rest was lost. When the sheet really splits (at least one service ticked and at least one
 * left unticked: that is what it sends as `acceptedLineItemIds`) it now says so, under the list.
 *
 * The sheet is real; its network calls, the method picker and the receipt printer are stubbed.
 */
import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/worklist', () => ({ confirmEstimate: vi.fn() }))
vi.mock('@/lib/actions/specialists', () => ({ listSpecialistDirectory: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('@/shared/components/payment-method-select', () => ({
  PaymentMethodSelect: ({ value }: { value: string }) => <span>{`method ${value}`}</span>,
}))
vi.mock('@/shared/utils/receipt', () => ({ generatePaymentReceipt: vi.fn() }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { ConfirmEstimateSheet } from '@/features/activity/components/confirm-estimate-sheet'
import { listSpecialistDirectory } from '@/lib/actions/specialists'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const SENTENCE =
  "The services you leave unticked stay with the doctor's estimate. They come back here as Confirm & pay once this invoice is paid."

const TWO_LINES = [
  { id: 'l1', description: 'Scaling', quantity: 1, lineTotal: 30000 },
  { id: 'l2', description: 'Whitening', quantity: 1, lineTotal: 20000 },
]

function serve(lines: Array<Record<string, unknown>>) {
  vi.mocked(api.get).mockImplementation((async (url: string) =>
    url.includes('/ledger')
      ? { success: true, data: { walletBalance: 0 } }
      : { success: true, data: { lines } }) as never)
}

beforeEach(() => {
  serve(TWO_LINES)
  vi.mocked(listSpecialistDirectory).mockResolvedValue({
    success: true,
    data: [],
    error: undefined,
  } as never)
})
afterEach(() => vi.resetAllMocks())

function mount() {
  renderWithRouter(
    <ConfirmEstimateSheet
      appointmentId="appt-1"
      patientId="pat-1"
      patientName="Ama Mensah"
      estimateTotal={50000}
      estimateInvoiceId="inv-1"
      open
      onOpenChange={() => {}}
      onConfirmed={() => {}}
    />
  )
}

const lineBox = (name: string) =>
  within(screen.getByText(name).closest('label') as HTMLElement).getByRole('checkbox')

describe('the note under the list of services (P2-210)', () => {
  it('is shown when one of two services is unticked', async () => {
    mount()
    await screen.findByText('Whitening')

    fireEvent.click(lineBox('Whitening'))

    expect(screen.getByText(SENTENCE)).toBeInTheDocument()
  })

  it('is not shown while every service is ticked', async () => {
    mount()
    await screen.findByText('Whitening')

    expect(screen.queryByText(/leave unticked/i)).not.toBeInTheDocument()
  })

  it('goes again when the service is ticked back', async () => {
    mount()
    await screen.findByText('Whitening')

    fireEvent.click(lineBox('Whitening'))
    expect(screen.getByText(SENTENCE)).toBeInTheDocument()
    fireEvent.click(lineBox('Whitening'))

    expect(screen.queryByText(/leave unticked/i)).not.toBeInTheDocument()
  })

  it('is shown for any unticked service, whichever it is', async () => {
    mount()
    await screen.findByText('Whitening')

    fireEvent.click(lineBox('Scaling'))

    expect(screen.getByText(SENTENCE)).toBeInTheDocument()
  })

  it('is not shown when nothing is ticked: nothing would be issued, so nothing is split off', async () => {
    mount()
    await screen.findByText('Whitening')

    fireEvent.click(lineBox('Scaling'))
    fireEvent.click(lineBox('Whitening'))

    expect(screen.queryByText(/leave unticked/i)).not.toBeInTheDocument()
  })

  it('is not shown for an estimate of one service, even with it unticked', async () => {
    serve([TWO_LINES[0]])
    mount()
    await screen.findByText('Scaling')

    expect(screen.queryByText(/leave unticked/i)).not.toBeInTheDocument()
    fireEvent.click(lineBox('Scaling'))
    expect(screen.queryByText(/leave unticked/i)).not.toBeInTheDocument()
  })

  it('is not shown for an estimate whose services could not be listed', async () => {
    serve([])
    mount()
    // The sheet still opens with the estimate's total; there is no list to split.
    expect(await screen.findByText('Invoice total')).toBeInTheDocument()

    expect(screen.queryByText(/leave unticked/i)).not.toBeInTheDocument()
  })

  it('sits under the list of services, before the invoice total', async () => {
    mount()
    await screen.findByText('Whitening')
    fireEvent.click(lineBox('Whitening'))

    const note = screen.getByText(SENTENCE)
    const comesBefore = (earlier: HTMLElement, later: HTMLElement) =>
      Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(comesBefore(screen.getByText('Whitening'), note)).toBe(true)
    expect(comesBefore(note, screen.getByText('Invoice total'))).toBe(true)
  })
})
