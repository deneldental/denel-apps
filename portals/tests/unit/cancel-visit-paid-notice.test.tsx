/**
 * Task 8.1 — cancelling a visit that was paid for says so.
 * See project-docs/production-walkthrough/register.md (P2-15).
 *
 * Cancelling a visit changes its status and nothing else: what the patient paid for it (the fee taken
 * at check-in, say) stays posted, its invoice stays paid and the income stays booked. Nothing on the
 * screen said so, so a receptionist could cancel a paid visit believing the money went back. Both
 * cancel dialogs (Activity's, and the inline one on Scheduling's Today column) now read what was paid
 * for the visit when they open, and say it when it is more than nothing.
 *
 * The figure comes from `GET /api/appointment-workflow/:id/paid-total`, which answers 403 for someone who
 * may not read payments (a doctor): they get no notice, never a notice of zero. A read that fails any
 * other way says nothing either: the notice is a help, not a claim.
 *
 * The dialogs are real; only the read is stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/worklist', () => ({ getVisitPaidTotal: vi.fn() }))

import { CancelVisitDialog } from '@/features/activity/components/cancel-visit-dialog'
import { getVisitPaidTotal } from '@/lib/actions/worklist'
import { formatCurrency } from '@/shared/utils/currency'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter, settled } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.resetAllMocks())

/** What the server answers for a visit that was paid `paidTotal` pesewas. */
const paid = (paidTotal: unknown) => ({ success: true, data: { paidTotal } }) as never

const SENTENCE = (amount: number) =>
  `${formatCurrency(amount)} was paid for this visit. Cancelling does not return it: reverse the payment in Payments & Ledger, or ask an administrator for a refund.`

function mount(extra: Record<string, unknown> = {}) {
  const onOpenChange = vi.fn()
  const onConfirm = vi.fn().mockResolvedValue(undefined)
  const props = {
    onOpenChange,
    onConfirm,
    patientName: 'Ama Mensah',
    appointmentId: 'appt-1',
    ...extra,
  }
  const view = renderWithRouter(<CancelVisitDialog open {...props} />)
  return {
    onOpenChange,
    onConfirm,
    queryClient: view.queryClient,
    setOpen: (open: boolean) => view.rerender(<CancelVisitDialog {...props} open={open} />),
  }
}

describe('the Activity cancel dialog', () => {
  it('say the fee was paid when visitPaidTotal > 0', async () => {
    vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(10000))
    mount()

    expect(await screen.findByText(SENTENCE(10000))).toBeInTheDocument()
    expect(getVisitPaidTotal).toHaveBeenCalledWith('appt-1')
  })

  it('writes the amount as money, whatever its size', async () => {
    vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(123456))
    mount()

    expect(await screen.findByText(SENTENCE(123456))).toBeInTheDocument()
  })

  it.each([
    ['nothing was paid', paid(0)],
    ['the answer has no figure', { success: true, data: {} } as never],
    ['the figure is not a number', paid('a lot')],
    ['the figure is negative', paid(-100)],
  ])('says nothing when %s', async (_what, answer) => {
    vi.mocked(getVisitPaidTotal).mockResolvedValue(answer)
    const { queryClient } = mount()
    await settled(queryClient, getVisitPaidTotal)

    expect(screen.queryByText(/was paid for this visit/i)).not.toBeInTheDocument()
  })

  it('says nothing for someone who may not read payments (403), and still lets the visit be cancelled', async () => {
    vi.mocked(getVisitPaidTotal).mockResolvedValue({
      success: false,
      error: 'Unauthorized',
    } as never)
    const { onConfirm, queryClient } = mount()
    await settled(queryClient, getVisitPaidTotal)

    expect(screen.queryByText(/was paid for this visit/i)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Visit' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
  })

  it('says nothing, and breaks nothing, when the read fails some other way', async () => {
    vi.mocked(getVisitPaidTotal).mockRejectedValue(new Error('network'))
    const { queryClient } = mount()
    await settled(queryClient, getVisitPaidTotal)

    expect(screen.queryByText(/was paid for this visit/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel Visit' })).toBeEnabled()
  })

  it('does not stand in the way of cancelling: the notice is shown and the visit can still be cancelled', async () => {
    vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(10000))
    const { onConfirm, onOpenChange } = mount()
    await screen.findByText(SENTENCE(10000))

    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: 'Patient left' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Visit' }))

    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith('Patient left'))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('reads nothing without a visit to read it for', async () => {
    mount({ appointmentId: undefined })
    await screen.findByRole('dialog')

    expect(getVisitPaidTotal).not.toHaveBeenCalled()
    expect(screen.queryByText(/was paid for this visit/i)).not.toBeInTheDocument()
  })

  it('reads it when the dialog opens, not before', async () => {
    vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(10000))
    const { setOpen } = mount()
    setOpen(false)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    vi.mocked(getVisitPaidTotal).mockClear()

    setOpen(true)

    expect(await screen.findByText(SENTENCE(10000))).toBeInTheDocument()
    expect(getVisitPaidTotal).toHaveBeenCalledTimes(1)
  })

  it('keeps what it always said about the worklist and the reason', async () => {
    vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(0))
    mount()

    expect(await screen.findByText(/remove it from the active worklist/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keep Visit' })).toBeInTheDocument()
  })
})
