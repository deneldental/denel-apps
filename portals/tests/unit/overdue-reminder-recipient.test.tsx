/**
 * Task 8.22-E-3 (P2-221) — the overdue reminder's question names who will READ the text.
 *
 * Overview -> Activities -> an Overdue row -> Remind opened "The following SMS will be sent to Kojo
 * Mensimah" (the child) while the text beneath greets the guardian ("Dear Abena Mensimah ... for Kojo") and
 * goes to the guardian's number. The appointment reminder's question already says it the right way
 * ("Abena Mensimah (guardian of Kojo)", `reminderRecipient`); this question now uses the same rule and the
 * same words. An adult is named as before.
 *
 * The card is real; the network, the toasts and the Completed tab are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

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
import type { OverduePaymentPlan } from '@/features/dashboard/types'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.resetAllMocks())

const EMPTY_DATA = { recalls: [], reminders: [], unconfirmedAppts: [] }

type PlanPatient = Partial<OverduePaymentPlan['patient']> & { name: string }

function overdue(patient: PlanPatient): OverduePaymentPlan {
  return {
    id: 'plan-1',
    patient: { id: 'pat-1', phone: null, guardianPhone: null, isChild: false, ...patient },
    totalAmount: 100_000,
    amountPerInstallment: 10_000,
    paymentFrequency: 'monthly',
    startDate: '2026-08-01T00:00:00.000Z',
    payments: [],
    overdueAmount: 15_000,
  }
}

/** Open the question for one overdue plan and return the sentence that says who is texted. */
async function whoIsTexted(patient: PlanPatient): Promise<HTMLElement> {
  renderWithRouter(
    <ActionItemsCard
      overduePayments={[overdue(patient)]}
      data={EMPTY_DATA as never}
      loading={false}
      onReload={vi.fn()}
    />
  )
  fireEvent.click((await screen.findAllByRole('button', { name: /remind/i }))[0])
  const dialog = await screen.findByRole('dialog')
  const sentence = dialog.querySelector('p')
  if (!sentence) throw new Error('the question has no description')
  return sentence as HTMLElement
}

describe('the overdue reminder question (P2-221)', () => {
  it('names the guardian, and whose account it is, for a child reached through a guardian', async () => {
    const sentence = await whoIsTexted({
      name: 'Kojo Mensimah',
      isChild: true,
      guardianName: 'Abena Mensimah',
      guardianPhone: '0200000002',
    })

    expect(sentence).toHaveTextContent('will be sent to Abena Mensimah (guardian of Kojo)')
    // The child alone is not who reads it.
    expect(sentence).not.toHaveTextContent('will be sent to Kojo Mensimah')
  })

  it('says "Parent/Guardian" for a child whose guardian has no stored name', async () => {
    const sentence = await whoIsTexted({
      name: 'Kojo Mensimah',
      isChild: true,
      guardianPhone: '0200000002',
    })

    expect(sentence).toHaveTextContent('will be sent to Parent/Guardian (guardian of Kojo)')
  })

  it('names the patient, as before, for an adult', async () => {
    const sentence = await whoIsTexted({ name: 'Ama Mensah', phone: '0240000001' })

    expect(sentence).toHaveTextContent('will be sent to Ama Mensah.')
    expect(sentence).not.toHaveTextContent(/guardian/i)
  })

  it('names the child, with no guardian line, when the child is reached on their own number', async () => {
    // A child with no guardian number is texted at their own number: nobody else reads it.
    const sentence = await whoIsTexted({
      name: 'Kojo Mensimah',
      phone: '0240000009',
      isChild: true,
      guardianName: 'Abena Mensimah',
      guardianPhone: null,
    })

    expect(sentence).toHaveTextContent('will be sent to Kojo Mensimah.')
    expect(sentence).not.toHaveTextContent(/guardian/i)
  })

  it('still says the reminder cannot be sent again for 24 hours', async () => {
    const sentence = await whoIsTexted({ name: 'Ama Mensah', phone: '0240000001' })

    expect(sentence).toHaveTextContent("You won't be able to resend for 24 hours.")
  })
})

// Fix round 1 (M-4). The card kept a second copy of "whose number is texted" for the 24-hour cooldown
// (`isChild && guardianPhone`, spaces and all) beside `reminderRecipient`, the rule the question above and the
// server's `contactPhoneOf` follow (a child's guardian when the guardian has a number, else the patient's own,
// each with the spaces round it taken off). For a whitespace-only guardian number the two disagreed: the
// question named the child and the server texted the child's own number, while the cooldown looked up the blank
// guardian number, found no earlier reminder and offered Remind again. Now there is one rule, and the number it
// gives is also the key `GET /api/reminders/payment/cooldown-status` answers under (the route trims what it is
// sent).
describe('the number the overdue row looks up for its 24-hour cooldown (M-4)', () => {
  const twoHoursAgo = () => new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()

  /** Draw the card for one overdue plan; the server answers that `lastSentMap` was texted two hours ago. */
  function showRow(patient: PlanPatient, lastSentMap: Record<string, string | null>) {
    vi.mocked(api.get).mockResolvedValue({
      success: true,
      data: { lastSentMap, cooldownHours: 24 },
    } as never)
    renderWithRouter(
      <ActionItemsCard
        overduePayments={[overdue(patient)]}
        data={EMPTY_DATA as never}
        loading={false}
        onReload={vi.fn()}
      />
    )
  }

  /** The numbers the card asked the cooldown read about. */
  function askedAbout(): string {
    const url = String(vi.mocked(api.get).mock.calls[0]?.[0] ?? '')
    return decodeURIComponent(url.split('phones=')[1] ?? '')
  }

  it('a child whose guardian number is only spaces is looked up on the child’s own number, the one that is texted', async () => {
    showRow(
      {
        name: 'Kojo Mensimah',
        phone: '0240000009',
        isChild: true,
        guardianName: 'Abena Mensimah',
        guardianPhone: '   ',
      },
      { '0240000009': twoHoursAgo() }
    )

    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(askedAbout()).toBe('0240000009')
    // The reminder that went to that number two hours ago is found: no Remind, the cooldown shows.
    expect(await screen.findByRole('button', { name: '2h ago' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Remind' })).not.toBeInTheDocument()
  })

  it('a number with spaces round it is looked up trimmed, as the server keys its answer', async () => {
    showRow({ name: 'Ama Mensah', phone: '  0240000001  ' }, { '0240000001': twoHoursAgo() })

    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(askedAbout()).toBe('0240000001')
    expect(await screen.findByRole('button', { name: '2h ago' })).toBeDisabled()
  })

  it('a child whose guardian has a number is looked up on the guardian’s number, not the child’s own', async () => {
    showRow(
      {
        name: 'Kojo Mensimah',
        phone: '0240000009',
        isChild: true,
        guardianName: 'Abena Mensimah',
        guardianPhone: ' 0200000002 ',
      },
      { '0200000002': twoHoursAgo() }
    )

    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(askedAbout()).toBe('0200000002')
    expect(await screen.findByRole('button', { name: '2h ago' })).toBeDisabled()
  })

  it('offers Remind when nobody was texted at that number', async () => {
    showRow({ name: 'Ama Mensah', phone: '0240000001' }, { '0240000001': null })

    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(await screen.findByRole('button', { name: 'Remind' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: /h ago/i })).not.toBeInTheDocument()
  })
})
