/**
 * Task 8.22-E-7 (P2-225) — an activity is completed WITH its label: who it was for and what it was.
 *
 * The Completed tab lists `activity_completions`, whose `label` is "display snapshot at completion time"; the
 * card sent none, so every completed row read only its type ("Reminder"), with no patient and no job. Done on a
 * reminder, Contacted on a recare and Done on an overdue payment now send what the pending row showed:
 * "<patient> — <job>".
 *
 * The card is real; the network, the toasts and the Completed tab are stubbed.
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
import type {
  ActionItemsData,
  OverduePaymentPlan,
  RecareDueItem,
  Reminder,
} from '@/features/dashboard/types'
import { completeActivity } from '@/lib/actions/activities'
import { sendPaymentReminder } from '@/lib/actions/reminders'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const reminder = (over: Partial<Reminder> = {}): Reminder => ({
  id: 'rem-1',
  patientId: 'pat-1',
  title: 'LC-000002 · Zirconia crown → Dispatched',
  reminderDate: '2026-11-25T00:00:00.000Z',
  status: 'pending',
  assignedToId: null,
  patient: { id: 'pat-1', name: 'Akosua Boateng', phone: null, patientId: 'FD-1' },
  ...over,
})

const recall = (over: Partial<RecareDueItem> = {}): RecareDueItem => ({
  id: 'rc-1',
  patientId: 'pat-2',
  recallReason: 'Six-month check-up',
  recallDueDate: '2026-11-20T00:00:00.000Z',
  status: 'pending',
  contactedAt: null,
  patient: { id: 'pat-2', name: 'Ama Mensah', phone: '0240000001', patientId: 'FD-2' },
  ...over,
})

const overdue = (): OverduePaymentPlan =>
  ({
    id: 'plan-1',
    patient: {
      id: 'pat-3',
      name: 'Kojo Mensimah',
      phone: '0240000009',
      guardianPhone: null,
      isChild: false,
    },
    totalAmount: 100_000,
    amountPerInstallment: 10_000,
    paymentFrequency: 'monthly',
    startDate: '2026-08-01T00:00:00.000Z',
    payments: [],
    overdueAmount: 15_000,
  }) as OverduePaymentPlan

function mount(
  data: Partial<ActionItemsData>,
  overduePayments: OverduePaymentPlan[] = []
): { onReload: ReturnType<typeof vi.fn> } {
  const onReload = vi.fn()
  renderWithRouter(
    <ActionItemsCard
      overduePayments={overduePayments}
      data={{ recalls: [], reminders: [], unconfirmedAppts: [], ...data }}
      loading={false}
      onReload={onReload}
    />
  )
  return { onReload }
}

beforeEach(() => {
  vi.mocked(api.patch).mockResolvedValue({ success: true, data: {} } as never)
  vi.mocked(sendPaymentReminder).mockResolvedValue({ success: true })
})
afterEach(() => vi.resetAllMocks())

describe('Done on a reminder', () => {
  it('sends the patient and the reminder’s title as the label', async () => {
    mount({ reminders: [reminder()] })

    fireEvent.click(screen.getByRole('button', { name: /done/i }))

    await waitFor(() => expect(completeActivity).toHaveBeenCalledTimes(1))
    expect(completeActivity).toHaveBeenCalledWith({
      activityType: 'patient_reminder',
      refId: 'rem-1',
      label: 'Akosua Boateng — LC-000002 · Zirconia crown → Dispatched',
    })
  })

  it('names the doctor, for a reminder that is for a specialist', async () => {
    mount({
      reminders: [
        reminder({
          title: 'Review the lab results',
          patientId: null,
          patient: null,
          targetType: 'specialist',
          targetSpecialist: { id: 'sp-1', name: 'Dr. Elorm', contactPhone: null },
        }),
      ],
    })

    fireEvent.click(screen.getByRole('button', { name: /done/i }))

    await waitFor(() => expect(completeActivity).toHaveBeenCalledTimes(1))
    expect(vi.mocked(completeActivity).mock.calls[0][0].label).toBe(
      'Dr. Elorm — Review the lab results'
    )
  })

  it('sends the title alone for a reminder that is for nobody in particular', async () => {
    mount({ reminders: [reminder({ patientId: null, patient: null, title: 'Order gloves' })] })

    fireEvent.click(screen.getByRole('button', { name: /done/i }))

    await waitFor(() => expect(completeActivity).toHaveBeenCalledTimes(1))
    expect(vi.mocked(completeActivity).mock.calls[0][0].label).toBe('Order gloves')
  })

  it('logs nothing when the reminder could not be completed', async () => {
    vi.mocked(api.patch).mockResolvedValue({ success: false, error: 'nope' } as never)
    mount({ reminders: [reminder()] })

    fireEvent.click(screen.getByRole('button', { name: /done/i }))

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(completeActivity).not.toHaveBeenCalled()
  })
})

describe('Contacted on a recare', () => {
  async function contact(item: RecareDueItem) {
    mount({ recalls: [item] })
    fireEvent.click(screen.getByRole('button', { name: /contacted/i }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: /mark contacted/i }))
    await waitFor(() => expect(completeActivity).toHaveBeenCalledTimes(1))
  }

  it('sends the patient and the reason for the recall as the label', async () => {
    await contact(recall())

    expect(completeActivity).toHaveBeenCalledWith({
      activityType: 'recare',
      refId: 'rc-1',
      label: 'Ama Mensah — Six-month check-up',
    })
  })

  it('says "Recare follow-up" for a recall with no stated reason', async () => {
    await contact(recall({ recallReason: null }))

    expect(vi.mocked(completeActivity).mock.calls[0][0].label).toBe('Ama Mensah — Recare follow-up')
  })
})

describe('Done on an overdue payment (after the reminder was sent)', () => {
  it('sends the patient and "Overdue payment" as the label', async () => {
    mount({}, [overdue()])

    fireEvent.click((await screen.findAllByRole('button', { name: /remind/i }))[0])
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: /send sms/i })
    )
    fireEvent.click(await screen.findByRole('button', { name: /done/i }))

    await waitFor(() => expect(completeActivity).toHaveBeenCalledTimes(1))
    expect(completeActivity).toHaveBeenCalledWith({
      activityType: 'overdue',
      refId: 'plan-1',
      label: 'Kojo Mensimah — Overdue payment',
    })
  })
})
