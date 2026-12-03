/**
 * Task 8.1 — the Today column's "Cancel appointment" dialog says what was paid for the visit.
 * See project-docs/production-walkthrough/register.md (P2-15) and `cancel-visit-paid-notice.test.tsx`,
 * which pins the same rule for Activity's dialog.
 *
 * Cancelling changes the appointment's status and nothing else: what was paid for it stays posted. The
 * column's own inline dialog works on appointment rows, which carry no billing data, so it reads what was
 * paid (`GET /api/appointment-workflow/:id/paid-total`) when it opens, and says so when it is more than
 * nothing. Someone who may not read payments gets a 403 and no notice.
 *
 * The column is real; the sheets, the check-in flow's payment sheet and the network are stubbed.
 */
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/features/appointments/components/add-appointment-sheet', () => ({
  AddAppointmentSheet: () => null,
}))
vi.mock('@/features/appointments/components/add-walk-in-sheet', () => ({
  AddWalkInSheet: () => null,
}))
vi.mock('@/features/appointments/components/appointment-action-dialogs', () => ({
  NoPaymentCheckInDialog: () => null,
  RescheduleAppointmentDialog: () => null,
  SendReminderDialog: () => null,
}))
vi.mock('@/features/appointments/components/block-time-sheet', () => ({
  BlockTimeSheet: () => null,
}))
vi.mock('@/features/appointments/components/website-bookings-panel', () => ({
  WebsiteBookingsPanel: () => null,
}))
vi.mock('@/features/payments/components/accept-payment-sheet', () => ({
  AcceptPaymentSheet: () => null,
}))
vi.mock('@/lib/actions/appointments', () => ({
  updateAppointment: vi.fn(),
  checkInAppointment: vi.fn(),
}))
vi.mock('@/lib/actions/worklist', () => ({ getVisitPaidTotal: vi.fn() }))
vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn().mockResolvedValue({ success: true, data: [] }), patch: vi.fn() },
}))
vi.mock('@/lib/permissions-context', () => ({ useCan: vi.fn(() => true) }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { toast } from 'sonner'
import { UpcomingAppointmentsColumn } from '@/features/appointments/components/upcoming-appointments-column'
import { getVisitPaidTotal } from '@/lib/actions/worklist'
import { api } from '@/lib/api-client'
import { formatCurrency } from '@/shared/utils/currency'
import { renderWithRouter, settled } from './_test-utils'

beforeAll(() => {
  // Radix menus lean on pointer-capture, scrolling and ResizeObserver, which jsdom lacks.
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  proto.hasPointerCapture ??= () => false
  proto.setPointerCapture ??= () => {}
  proto.releasePointerCapture ??= () => {}
  proto.scrollIntoView ??= () => {}
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})
afterEach(() => {
  vi.clearAllMocks()
})

/** Later today, so the slot time has not passed whatever time the suite runs. */
function laterToday(): Date {
  const d = new Date()
  d.setHours(23, 59, 0, 0)
  return d
}

const APPOINTMENT = {
  id: 'appt-77',
  patientId: 'pat-77',
  date: laterToday(),
  status: 'scheduled',
  patient: { id: 'pat-77', name: 'Ama Mensah', phone: '+233201234567' },
  doctor: { id: 'doc-1', user: { name: 'Dr. Mensah' } },
}

const SENTENCE = (amount: number) =>
  `${formatCurrency(amount)} was paid for this visit. Cancelling does not return it: reverse the payment in Payments & Ledger, or ask an administrator for a refund.`

const paid = (paidTotal: unknown) => ({ success: true, data: { paidTotal } }) as never

function mount() {
  const onReload = vi.fn()
  const view = renderWithRouter(
    <UpcomingAppointmentsColumn
      appointments={[APPOINTMENT]}
      unavailability={[]}
      onReload={onReload}
    />
  )
  return Object.assign(view, { onReload })
}

/** Open the card's menu and choose "Cancel appointment". */
async function openCancelDialog() {
  await userEvent.click(screen.getByRole('button', { name: 'More options' }))
  await userEvent.click(await screen.findByText('Cancel appointment'))
  await screen.findByRole('dialog')
}

describe('the Today column’s cancel dialog', () => {
  it('say the fee was paid when visitPaidTotal > 0', async () => {
    vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(10000))
    mount()
    await openCancelDialog()

    expect(await screen.findByText(SENTENCE(10000))).toBeInTheDocument()
    expect(getVisitPaidTotal).toHaveBeenCalledWith('appt-77')
  })

  it('reads what was paid when the dialog opens, not while the card is only listed', async () => {
    vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(10000))
    mount()
    expect(getVisitPaidTotal).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'More options' }))
    await screen.findByText('Cancel appointment')
    // Only the menu is open: still nothing asked.
    expect(getVisitPaidTotal).not.toHaveBeenCalled()

    await userEvent.click(screen.getByText('Cancel appointment'))
    await waitFor(() => expect(getVisitPaidTotal).toHaveBeenCalledTimes(1))
  })

  it.each([
    ['nothing was paid', paid(0)],
    ['the viewer may not read payments (403)', { success: false, error: 'Unauthorized' } as never],
  ])('says nothing when %s', async (_what, answer) => {
    vi.mocked(getVisitPaidTotal).mockResolvedValue(answer)
    const { queryClient } = mount()
    await openCancelDialog()
    await settled(queryClient, getVisitPaidTotal)

    expect(screen.queryByText(/was paid for this visit/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel Appointment' })).toBeEnabled()
  })

  it('still cancels the appointment from the dialog', async () => {
    vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(10000))
    vi.mocked(api.patch).mockResolvedValue({ success: true } as never)
    mount()
    await openCancelDialog()
    await screen.findByText(SENTENCE(10000))

    await userEvent.click(screen.getByRole('button', { name: 'Cancel Appointment' }))

    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/api/appointment-workflow/appt-77/transition', {
        action: 'cancel',
      })
    )
  })

  // The dialog is the one the red cross in Appointment Details asks too (Task 8.22-A, P2-202): the column's
  // own behaviour is pinned here so that sharing it changes nothing on the card.
  describe('what the card does with the shared cancel question (P2-202)', () => {
    it('the confirm closes it, says "Appointment cancelled" and reloads the list', async () => {
      vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(0))
      vi.mocked(api.patch).mockResolvedValue({ success: true } as never)
      const { onReload } = mount()
      await openCancelDialog()

      await userEvent.click(screen.getByRole('button', { name: 'Cancel Appointment' }))

      await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1))
      expect(toast.success).toHaveBeenCalledWith('Appointment cancelled')
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    })

    // Review M-7: the card used to show it was busy (its Check In and menu disabled, a spinner) while the cancel
    // was on its way; extracting the dialog dropped that. The dialog tells the card, and the card shows it again.
    it('the card shows it is busy while the cancel is on its way, and is free again once it is done', async () => {
      vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(0))
      let finish: (answer: unknown) => void = () => undefined
      vi.mocked(api.patch).mockReturnValue(
        new Promise((resolve) => {
          finish = resolve
        }) as never
      )
      mount()
      // The card's Check In sits behind the modal dialog, hidden from the accessibility tree: found by its text.
      const checkIn = () => screen.getByText('Check In').closest('button') as HTMLButtonElement
      expect(checkIn()).toBeEnabled()
      await openCancelDialog()

      await userEvent.click(screen.getByRole('button', { name: 'Cancel Appointment' }))

      await waitFor(() => expect(checkIn()).toBeDisabled())
      await act(async () => {
        finish({ success: true })
      })
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(checkIn()).toBeEnabled()
    })

    it('the card is free again after a refused cancel too', async () => {
      vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(0))
      vi.mocked(api.patch).mockResolvedValue({
        success: false,
        error: 'Already cancelled.',
      } as never)
      mount()
      await openCancelDialog()

      await userEvent.click(screen.getByRole('button', { name: 'Cancel Appointment' }))

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Already cancelled.'))
      expect((screen.getByText('Check In').closest('button') as HTMLButtonElement).disabled).toBe(
        false
      )
    })

    it('the typed reason is sent as the note', async () => {
      vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(0))
      vi.mocked(api.patch).mockResolvedValue({ success: true } as never)
      mount()
      await openCancelDialog()
      await userEvent.type(screen.getByLabelText('Reason (optional)'), 'Called to cancel')

      await userEvent.click(screen.getByRole('button', { name: 'Cancel Appointment' }))

      await waitFor(() =>
        expect(api.patch).toHaveBeenCalledWith('/api/appointment-workflow/appt-77/transition', {
          action: 'cancel',
          notes: 'Called to cancel',
        })
      )
    })

    it('Keep closes it and sends nothing', async () => {
      vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(0))
      const { onReload } = mount()
      await openCancelDialog()

      await userEvent.click(screen.getByRole('button', { name: 'Keep' }))

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(api.patch).not.toHaveBeenCalled()
      expect(onReload).not.toHaveBeenCalled()
    })

    it('a refused cancel keeps the question open, says why, and reloads nothing', async () => {
      vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(0))
      vi.mocked(api.patch).mockResolvedValue({
        success: false,
        error: 'Already cancelled.',
      } as never)
      const { onReload } = mount()
      await openCancelDialog()

      await userEvent.click(screen.getByRole('button', { name: 'Cancel Appointment' }))

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Already cancelled.'))
      expect(screen.getByRole('dialog')).toBeInTheDocument()
      expect(onReload).not.toHaveBeenCalled()
    })

    it('what was typed is gone the next time the question opens', async () => {
      vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(0))
      mount()
      await openCancelDialog()
      await userEvent.type(screen.getByLabelText('Reason (optional)'), 'Called to cancel')
      await userEvent.click(screen.getByRole('button', { name: 'Keep' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

      await openCancelDialog()

      expect(screen.getByLabelText('Reason (optional)')).toHaveValue('')
    })
  })

  it('says nothing after the dialog is closed, and reads again the next time it opens', async () => {
    vi.mocked(getVisitPaidTotal).mockResolvedValue(paid(10000))
    mount()
    await openCancelDialog()
    await screen.findByText(SENTENCE(10000))

    await userEvent.click(screen.getByRole('button', { name: 'Keep' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    vi.mocked(getVisitPaidTotal).mockClear()
    await openCancelDialog()
    await screen.findByText(SENTENCE(10000))
    expect(getVisitPaidTotal).toHaveBeenCalledTimes(1)
  })
})
