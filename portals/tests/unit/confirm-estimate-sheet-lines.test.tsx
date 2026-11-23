/**
 * Review of Step 10 (§8.16), F88 — the confirm-estimate sheet sends the lines reception ticked.
 *
 * The sheet lets reception untick estimate lines and says "Unchecked items split into a new draft
 * estimate", but it never sent the selection, so the server issued every line and the patient was
 * invoiced for the unticked ones. It now sends `acceptedLineItemIds` (the server's split is pinned
 * in backend `worklist-confirm-split.test.ts`).
 *
 * The sheet is real; its network calls, the method picker and the receipt printer are stubbed.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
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
import { confirmEstimate } from '@/lib/actions/worklist'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

/** The active doctors the server lists for a doctor select (a redacted row: no payout details). */
const DIRECTORY = [
  { id: 'sp-mensah', name: 'Dr. Mensah', isActive: true },
  { id: 'sp-boateng', name: 'Dr. Boateng', isActive: true },
]

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (url: string) =>
    url.includes('/ledger')
      ? { success: true, data: { walletBalance: 0 } }
      : {
          success: true,
          data: {
            lines: [
              {
                id: 'l1',
                description: 'Scaling',
                quantity: 1,
                lineTotal: 30000,
                specialistId: 'sp-mensah',
              },
              {
                id: 'l2',
                description: 'Whitening',
                quantity: 1,
                lineTotal: 20000,
                specialistId: 'sp-mensah',
              },
            ],
          },
        }) as never)
  vi.mocked(confirmEstimate).mockResolvedValue({
    success: true,
    data: { invoiceId: 'inv-1', paymentId: 'pay-1' },
  })
  vi.mocked(listSpecialistDirectory).mockResolvedValue({
    success: true,
    data: DIRECTORY,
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

async function submit() {
  const button = screen.getByRole('button', { name: /confirm & accept payment/i })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
}

describe('the lines reception ticked', () => {
  it('are sent, so an unticked line is not invoiced', async () => {
    mount()
    await screen.findByText('Whitening')
    fireEvent.click(lineBox('Whitening'))
    await submit()

    await waitFor(() => expect(confirmEstimate).toHaveBeenCalledTimes(1))
    const [, payments, opts] = vi.mocked(confirmEstimate).mock.calls[0]
    expect(opts).toMatchObject({ acceptedLineItemIds: ['l1'] })
    // The payment offered is the ticked lines' total.
    expect(payments).toEqual([expect.objectContaining({ amount: 30000 })])
  })

  it('leave an amount reception typed alone', async () => {
    mount()
    await screen.findByText('Whitening')
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '100' } })
    fireEvent.click(lineBox('Whitening'))
    await submit()

    await waitFor(() => expect(confirmEstimate).toHaveBeenCalledTimes(1))
    expect(vi.mocked(confirmEstimate).mock.calls[0][1]).toEqual([
      expect.objectContaining({ amount: 10000 }),
    ])
  })

  it('are all sent when every line is ticked', async () => {
    mount()
    await screen.findByText('Whitening')
    await submit()

    await waitFor(() => expect(confirmEstimate).toHaveBeenCalledTimes(1))
    expect(vi.mocked(confirmEstimate).mock.calls[0][2]).toMatchObject({
      acceptedLineItemIds: ['l1', 'l2'],
    })
  })
})

// Task 8.3 (P2-16, owner answer 4): the doctor each estimate line was given (the visit's doctor) can be
// changed or removed by reception when confirming. Only the lines whose doctor was changed are sent
// (`lineDoctors`, line id → specialist id, null = no doctor); the server applies them before the invoice
// is issued, so the commission accrues for the doctor the line has then. A price never moves.
describe('the doctor of each line', () => {
  const doctorSelect = (service: string) =>
    screen.getByRole('combobox', { name: `Doctor for ${service}` })

  async function choose(service: string, option: string | RegExp) {
    fireEvent.click(doctorSelect(service))
    fireEvent.click(await screen.findByRole('option', { name: option }))
  }

  it('shows the doctor each line has', async () => {
    mount()
    await screen.findByText('Whitening')

    expect(within(doctorSelect('Scaling')).getByText('Dr. Mensah')).toBeInTheDocument()
    expect(within(doctorSelect('Whitening')).getByText('Dr. Mensah')).toBeInTheDocument()
  })

  it("changing one line's doctor sends lineDoctors for that line only", async () => {
    mount()
    await screen.findByText('Whitening')

    await choose('Whitening', 'Dr. Boateng')
    await submit()

    await waitFor(() => expect(confirmEstimate).toHaveBeenCalledTimes(1))
    const [, , opts] = vi.mocked(confirmEstimate).mock.calls[0]
    expect(opts).toMatchObject({ lineDoctors: { l2: 'sp-boateng' } })
    // The other line, which was not touched, is not in it.
    expect(Object.keys((opts as { lineDoctors: object }).lineDoctors)).toEqual(['l2'])
  })

  it('sends null for a line whose doctor was taken off', async () => {
    mount()
    await screen.findByText('Whitening')

    await choose('Scaling', /no doctor/i)
    await submit()

    await waitFor(() => expect(confirmEstimate).toHaveBeenCalledTimes(1))
    expect(vi.mocked(confirmEstimate).mock.calls[0][2]).toMatchObject({
      lineDoctors: { l1: null },
    })
  })

  it('sends no lineDoctors at all when no doctor was changed', async () => {
    mount()
    await screen.findByText('Whitening')

    await submit()

    await waitFor(() => expect(confirmEstimate).toHaveBeenCalledTimes(1))
    expect(vi.mocked(confirmEstimate).mock.calls[0][2]).not.toHaveProperty('lineDoctors')
  })

  it('sends nothing for a line put back on the doctor it had', async () => {
    mount()
    await screen.findByText('Whitening')

    await choose('Whitening', 'Dr. Boateng')
    await choose('Whitening', 'Dr. Mensah')
    await submit()

    await waitFor(() => expect(confirmEstimate).toHaveBeenCalledTimes(1))
    expect(vi.mocked(confirmEstimate).mock.calls[0][2]).not.toHaveProperty('lineDoctors')
  })

  it('sends nothing for a changed line that was then unticked: it is split off as it was', async () => {
    mount()
    await screen.findByText('Whitening')

    await choose('Whitening', 'Dr. Boateng')
    fireEvent.click(lineBox('Whitening'))
    await submit()

    await waitFor(() => expect(confirmEstimate).toHaveBeenCalledTimes(1))
    const [, , opts] = vi.mocked(confirmEstimate).mock.calls[0]
    expect(opts).toMatchObject({ acceptedLineItemIds: ['l1'] })
    expect(opts).not.toHaveProperty('lineDoctors')
  })

  it('still shows a line whose doctor is no longer in the list', async () => {
    vi.mocked(listSpecialistDirectory).mockResolvedValue({
      success: true,
      data: [DIRECTORY[1]],
      error: undefined,
    } as never)
    mount()
    await screen.findByText('Whitening')

    // The select says something rather than standing blank; nothing is sent for it unless it is changed.
    expect(doctorSelect('Scaling')).not.toBeEmptyDOMElement()
    await submit()
    await waitFor(() => expect(confirmEstimate).toHaveBeenCalledTimes(1))
    expect(vi.mocked(confirmEstimate).mock.calls[0][2]).not.toHaveProperty('lineDoctors')
  })
})

// Task 8.6 (P2-22): the doctor's note on the estimate is the invoice's `internalNote`, kept apart from its
// description (which a statement prints). Reception reads it before confirming; it is never sent anywhere.
describe('the doctor’s note', () => {
  const withNote = (internalNote: string | null) =>
    vi.mocked(api.get).mockImplementation((async (url: string) =>
      url.includes('/ledger')
        ? { success: true, data: { walletBalance: 0 } }
        : {
            success: true,
            data: {
              internalNote,
              lines: [
                {
                  id: 'l1',
                  description: 'Scaling',
                  quantity: 1,
                  lineTotal: 30000,
                  specialistId: 'sp-mensah',
                },
              ],
            },
          }) as never)

  it("the estimate view and the confirm sheet draw 'Note from the doctor' (the confirm sheet)", async () => {
    withNote('Anxious patient, offer sedation')
    mount()

    expect(await screen.findByText('Note from the doctor')).toBeInTheDocument()
    expect(screen.getByText('Anxious patient, offer sedation')).toBeInTheDocument()
    // The lines are still there to tick.
    expect(screen.getByText('Scaling')).toBeInTheDocument()
  })

  it.each([
    ['no note', null],
    ['a note of spaces', '   '],
  ])('draws no note box for %s', async (_what, note) => {
    withNote(note)
    mount()

    await screen.findByText('Scaling')
    expect(screen.queryByText('Note from the doctor')).not.toBeInTheDocument()
  })

  it('does not send the note back when the estimate is confirmed', async () => {
    withNote('Anxious patient, offer sedation')
    mount()
    await screen.findByText('Scaling')
    await submit()

    await waitFor(() => expect(confirmEstimate).toHaveBeenCalledTimes(1))
    expect(JSON.stringify(vi.mocked(confirmEstimate).mock.calls[0])).not.toContain('Anxious')
  })
})
