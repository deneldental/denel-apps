/**
 * The "Remind" buttons name the patient; the server works out the rest (batch B2, 3-10).
 *
 * `POST /api/reminders/payment` used to take the patient's name, phone and the amount from the
 * browser and state that amount as the debt. It now reads all three itself, so both buttons send the
 * patient's id and nothing else, and the dashboard's "Send payment reminder?" question shows the
 * text the server will send: the patient's whole overdue figure, in GHS, signed with the clinic's
 * Short name.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
vi.mock('@/lib/actions/reminders', () => ({ sendPaymentReminder: vi.fn() }))
vi.mock('@/lib/actions/activities', () => ({ completeActivity: vi.fn() }))
vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' }),
}))
vi.mock('@/lib/api-client', () => ({
  api: {
    get: vi.fn(async () => ({ success: true, data: { lastSentMap: {}, cooldownHours: 24 } })),
    patch: vi.fn(),
    post: vi.fn(),
  },
}))
vi.mock('@/features/dashboard/components/completed-activities-list', () => ({
  CompletedActivitiesList: () => null,
}))

import { ActionItemsCard } from '@/features/dashboard/components/action-items-card'
import { OverduePaymentsCard } from '@/features/dashboard/components/overdue-payments-card'
import type { OverduePaymentPlan } from '@/features/dashboard/types'
import { SendReminderButton } from '@/features/payments/components/send-reminder-button'
import { sendPaymentReminder } from '@/lib/actions/reminders'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')

function plan(id: string, overdueAmount: number, over: Record<string, unknown> = {}) {
  return {
    id,
    patient: {
      id: 'pat-1',
      name: 'Ama Mensah',
      phone: '0240000001',
      guardianPhone: null,
      isChild: false,
    },
    totalAmount: 100_000,
    amountPerInstallment: 10_000,
    paymentFrequency: 'monthly',
    startDate: '2026-08-01T00:00:00.000Z',
    payments: [],
    overdueAmount,
    ...over,
  } as OverduePaymentPlan
}

const EMPTY_DATA = { recalls: [], reminders: [], unconfirmedAppts: [] }

beforeEach(() => {
  vi.mocked(sendPaymentReminder).mockResolvedValue({ success: true })
})
afterEach(() => vi.resetAllMocks())

describe('SendReminderButton', () => {
  it('sends the patient id and nothing else', async () => {
    renderWithRouter(<SendReminderButton patientId="pat-1" />)

    fireEvent.click(screen.getByRole('button', { name: /remind/i }))

    await waitFor(() => expect(sendPaymentReminder).toHaveBeenCalledTimes(1))
    expect(sendPaymentReminder).toHaveBeenCalledWith({ patientId: 'pat-1' })
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
  })

  it('shows the sentence of the server when it refuses', async () => {
    vi.mocked(sendPaymentReminder).mockResolvedValue({
      success: false,
      error: 'A payment reminder was already sent to this patient in the last 24 hours.',
    })
    renderWithRouter(<SendReminderButton patientId="pat-1" />)

    fireEvent.click(screen.getByRole('button', { name: /remind/i }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'A payment reminder was already sent to this patient in the last 24 hours.'
      )
    )
  })
})

describe('the dashboard Overdue Payments card', () => {
  it('hands the Remind button the patient, not the figure', async () => {
    renderWithRouter(<OverduePaymentsCard overduePayments={[plan('a', 20_000)]} />)

    fireEvent.click(screen.getByRole('button', { name: /remind/i }))

    await waitFor(() => expect(sendPaymentReminder).toHaveBeenCalledWith({ patientId: 'pat-1' }))
  })
})

describe('the Activities card — Remind', () => {
  function mount(plans: OverduePaymentPlan[]) {
    return renderWithRouter(
      <ActionItemsCard
        overduePayments={plans}
        data={EMPTY_DATA as never}
        loading={false}
        onReload={vi.fn()}
      />
    )
  }

  it("shows the text the server will send: the patient's whole figure in GHS, signed Smile Dental", async () => {
    // Two plans of one patient: 200.00 and 150.00 overdue. The server states the patient's total.
    mount([plan('a', 20_000), plan('b', 15_000)])

    fireEvent.click((await screen.findAllByRole('button', { name: /remind/i }))[0])

    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(
      'Dear Ama Mensah, this is a gentle reminder about your outstanding payment of GHS 350.00. Please contact Smile Dental to arrange payment. Thank you!'
    )
    expect(dialog.textContent).not.toContain('GH₵')
    expect(dialog.textContent).not.toContain('Smile Dental Clinic')
  })

  // Task 8.9 (P2-25): the reminder goes to the guardian's number, so the question shows it addressed
  // to the guardian, as the server sends it — not "Dear Kojo Mensah" to a parent.
  it('the overdue-payments card previews the guardian-addressed sentence for a child', async () => {
    const child = {
      id: 'pat-2',
      name: 'Kojo Mensah',
      phone: null,
      isChild: true,
      guardianName: 'Abena Mensimah',
      guardianPhone: '0200000002',
    }
    mount([plan('a', 35_000, { patient: child })])

    fireEvent.click((await screen.findAllByRole('button', { name: /remind/i }))[0])

    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'Dear Abena Mensimah, this is a gentle reminder about your outstanding payment of GHS 350.00 for Kojo. Please contact Smile Dental to arrange payment. Thank you!'
    )
  })

  it('a child with no stored guardian name is "Parent/Guardian" in the question too', async () => {
    const child = {
      id: 'pat-2',
      name: 'Kojo Mensah',
      phone: null,
      isChild: true,
      guardianPhone: '0200000002',
    }
    mount([plan('a', 35_000, { patient: child })])

    fireEvent.click((await screen.findAllByRole('button', { name: /remind/i }))[0])

    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'Dear Parent/Guardian, this is a gentle reminder about your outstanding payment of GHS 350.00 for Kojo.'
    )
  })

  it('sends the patient id only, and marks the plan reminded', async () => {
    mount([plan('a', 20_000)])

    fireEvent.click((await screen.findAllByRole('button', { name: /remind/i }))[0])
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: /send sms/i })
    )

    await waitFor(() => expect(sendPaymentReminder).toHaveBeenCalledTimes(1))
    expect(sendPaymentReminder).toHaveBeenCalledWith({ patientId: 'pat-1' })
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Reminder sent'))
  })

  it("shows the server's refusal instead of 'Reminder sent'", async () => {
    vi.mocked(sendPaymentReminder).mockResolvedValue({
      success: false,
      error: 'This patient has nothing outstanding.',
    })
    mount([plan('a', 20_000)])

    fireEvent.click((await screen.findAllByRole('button', { name: /remind/i }))[0])
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: /send sms/i })
    )

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('This patient has nothing outstanding.')
    )
    expect(toast.success).not.toHaveBeenCalled()
  })
})

// Final review R2-5: a plan with nothing overdue (a flexible plan, a plan that is not yet due) was
// listed with "Remind", and the server then refused: "This patient has nothing outstanding." The
// refusal is right; the offer was a dead end. Remind is now off, with the reason in words, when the
// patient's summed overdue figure is nothing.
describe('the Activities card — no Remind when nothing is overdue (R2-5)', () => {
  function mount(plans: OverduePaymentPlan[]) {
    return renderWithRouter(
      <ActionItemsCard
        overduePayments={plans}
        data={EMPTY_DATA as never}
        loading={false}
        onReload={vi.fn()}
      />
    )
  }

  it('is disabled, and says why, for a plan with nothing overdue', async () => {
    mount([plan('a', 0)])

    const remind = (await screen.findAllByRole('button', { name: /remind/i }))[0]
    expect(remind).toBeDisabled()
    expect(screen.getByText('Nothing is overdue yet.')).toBeInTheDocument()
    expect(remind).toHaveAttribute(
      'aria-describedby',
      screen.getByText('Nothing is overdue yet.').id
    )
    fireEvent.click(remind)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(sendPaymentReminder).not.toHaveBeenCalled()
  })

  it('is on when the patient’s other plan has something overdue (the figure is summed per patient)', async () => {
    mount([plan('a', 0), plan('b', 15_000)])

    const buttons = await screen.findAllByRole('button', { name: /remind/i })
    expect(buttons).toHaveLength(2)
    for (const button of buttons) expect(button).toBeEnabled()
    expect(screen.queryByText('Nothing is overdue yet.')).not.toBeInTheDocument()
  })

  it('a plan with something overdue is offered as before', async () => {
    mount([plan('a', 20_000)])

    expect((await screen.findAllByRole('button', { name: /remind/i }))[0]).toBeEnabled()
    expect(screen.queryByText('Nothing is overdue yet.')).not.toBeInTheDocument()
  })

  it('a plan whose figure the server did not give is not offered either', async () => {
    mount([plan('a', 0, { overdueAmount: undefined })])

    expect((await screen.findAllByRole('button', { name: /remind/i }))[0]).toBeDisabled()
  })
})
