/**
 * Task 8.21-C (P2-164, P2-169) — two things the Confirm estimate sheet says.
 *
 * P2-164: with "Take payment now" unticked the sheet said "treatment stays blocked until a payment or a
 * payment plan is recorded". The treatment gate ships in `log` mode and never blocks, so the sentence was
 * false there. It now says what is true in both modes: the invoice stays unpaid.
 *
 * P2-169: "Visit frequency" (Single visit / Multiple visits) is asked of the doctor and stored on the
 * estimate (`invoices.visit_frequency`); reception's sheet shows it read-only, near the items.
 *
 * The sheet is real; its network calls, the method picker and the receipt printer are stubbed.
 */
import { fireEvent, screen } from '@testing-library/react'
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

/** `GET /api/invoices/:id`: the invoice row carries `visitFrequency` beside its lines. */
function serveInvoice(extra: Record<string, unknown> = {}) {
  vi.mocked(api.get).mockImplementation((async (url: string) =>
    url.includes('/ledger')
      ? { success: true, data: { walletBalance: 0 } }
      : {
          success: true,
          data: {
            lines: [{ id: 'l1', description: 'Scaling', quantity: 1, lineTotal: 30000 }],
            ...extra,
          },
        }) as never)
}

beforeEach(() => {
  serveInvoice({ visitFrequency: 'single' })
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
      estimateTotal={30000}
      estimateInvoiceId="inv-1"
      open
      onOpenChange={() => {}}
      onConfirmed={() => {}}
    />
  )
}

describe('the Confirm estimate sheet — collect later (P2-164)', () => {
  it('says the invoice stays unpaid, not that treatment is blocked', async () => {
    mount()
    await screen.findByText('Scaling')
    fireEvent.click(screen.getByText('Take payment now'))

    expect(
      screen.getByText(
        'Issue now, collect later — the invoice stays unpaid until a payment or a payment plan is recorded.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByText(/treatment stays blocked/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/blocked/i)).not.toBeInTheDocument()
  })

  it('keeps the short hint while a payment is being taken', async () => {
    mount()
    await screen.findByText('Scaling')

    expect(screen.getByText('Uncheck to issue and collect later.')).toBeInTheDocument()
    expect(screen.queryByText(/the invoice stays unpaid/i)).not.toBeInTheDocument()
  })
})

describe('the Confirm estimate sheet — the doctor’s visit frequency (P2-169)', () => {
  it('shows "Visits: Multiple visits" for an estimate marked multiple', async () => {
    serveInvoice({ visitFrequency: 'multiple' })
    mount()
    await screen.findByText('Scaling')

    expect(screen.getByText('Visits: Multiple visits')).toBeInTheDocument()
    expect(screen.queryByText('Visits: Single visit')).not.toBeInTheDocument()
  })

  it('shows "Visits: Single visit" for an estimate marked single', async () => {
    serveInvoice({ visitFrequency: 'single' })
    mount()
    await screen.findByText('Scaling')

    expect(screen.getByText('Visits: Single visit')).toBeInTheDocument()
    expect(screen.queryByText('Visits: Multiple visits')).not.toBeInTheDocument()
  })

  it('draws no line for a payload that carries no frequency', async () => {
    serveInvoice({ visitFrequency: undefined })
    mount()
    await screen.findByText('Scaling')
    expect(screen.queryByText(/^Visits:/)).not.toBeInTheDocument()
  })

  it('draws no line for an unknown value', async () => {
    serveInvoice({ visitFrequency: 'fortnightly' })
    mount()
    await screen.findByText('Scaling')
    expect(screen.queryByText(/^Visits:/)).not.toBeInTheDocument()
  })
})
