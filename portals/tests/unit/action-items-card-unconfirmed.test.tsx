/**
 * Task 8.21-C (P2-174) — the Activities card's Send SMS for an unconfirmed visit.
 *
 * The press sent the confirmation at once and the row kept its button unchanged, so a second press texted
 * the patient again (`send-confirmation` has no cooldown). A visit's confirmation that was already sent
 * (`confirmationSentAt` on the appointment the list returns) now shows on the row ("Sent 10:15"), and a
 * press asks first: "A confirmation was already sent at 10:15. Send it again?" with Cancel and "Send
 * again". A visit never texted is unchanged: no marker, no question.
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
import type { AppointmentRow } from '@/features/dashboard/types'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')

/** Midday on the clinic's 24 November: "today" for the card. */
const NOW = '2026-11-24T12:00:00.000Z'

function appointment(over: Record<string, unknown> = {}): AppointmentRow {
  return {
    id: 'appt-1',
    date: '2026-11-25T09:00:00.000Z',
    status: 'scheduled',
    confirmationResponse: null,
    patient: { id: 'pat-1', name: 'Ama Mensah', phone: '0240000001' },
    ...over,
  } as AppointmentRow
}

function mount(appts: AppointmentRow[]) {
  const onReload = vi.fn()
  renderWithRouter(
    <ActionItemsCard
      data={{ recalls: [], reminders: [], unconfirmedAppts: appts }}
      loading={false}
      onReload={onReload}
    />
  )
  return { onReload }
}

const sendButton = () => screen.getByRole('button', { name: /send sms/i })
const posts = () => vi.mocked(api.post).mock.calls

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  vi.mocked(api.post).mockResolvedValue({ success: true, data: {} } as never)
})
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('an unconfirmed visit nobody has texted yet', () => {
  it('shows no "Sent" marker, and a press sends at once, with no question', async () => {
    const { onReload } = mount([appointment()])

    expect(screen.queryByText(/^Sent /)).not.toBeInTheDocument()
    fireEvent.click(sendButton())

    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0][0]).toBe('/api/appointment-workflow/appt-1/send-confirmation')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Confirmation SMS sent'))
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['null', null],
    ['an empty string', ''],
    ['text that is no date', 'not a date'],
  ])('treats a confirmationSentAt of %s as never sent', async (_what, confirmationSentAt) => {
    mount([appointment({ confirmationSentAt })])

    expect(screen.queryByText(/^Sent /)).not.toBeInTheDocument()
    fireEvent.click(sendButton())

    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('an unconfirmed visit whose confirmation was already sent', () => {
  const sentToday = () => appointment({ confirmationSentAt: '2026-11-24T10:15:00.000Z' })

  it('shows when it was sent, as the clinic reads the time ("Sent 10:15")', () => {
    mount([sentToday()])

    expect(screen.getByText('Sent 10:15')).toBeInTheDocument()
    // The button is still there: sending it again is allowed, after a question.
    expect(sendButton()).toBeInTheDocument()
  })

  it('writes the day too when it was sent on another day', () => {
    mount([appointment({ confirmationSentAt: '2026-11-23T10:15:00.000Z' })])

    expect(screen.getByText('Sent 23 Nov 10:15')).toBeInTheDocument()
    expect(screen.queryByText('Sent 10:15')).not.toBeInTheDocument()
  })

  it('asks first, naming the time, and sends nothing while the question is open', async () => {
    mount([sentToday()])

    fireEvent.click(sendButton())

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText('A confirmation was already sent at 10:15. Send it again?')
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Send again' })).toBeInTheDocument()
    expect(posts()).toHaveLength(0)
  })

  // Fix round 1 (review): sending a text again is a question, not a deletion; a red "destructive" confirm
  // button would read as a warning about losing something.
  it('the question is a plain one: its confirm button is not the destructive red', async () => {
    mount([sentToday()])

    fireEvent.click(sendButton())

    const dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole('button', { name: 'Send again' })
    expect(confirm.className).not.toMatch(/destructive/)
    expect(within(dialog).queryByText(/cannot be undone/i)).not.toBeInTheDocument()
  })

  it('Cancel sends nothing, and the row is as it was', async () => {
    const { onReload } = mount([sentToday()])

    fireEvent.click(sendButton())
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' })
    )

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(posts()).toHaveLength(0)
    expect(toast.success).not.toHaveBeenCalled()
    expect(onReload).not.toHaveBeenCalled()
    expect(screen.getByText('Sent 10:15')).toBeInTheDocument()
  })

  it('"Send again" sends once, says so, and reloads the list', async () => {
    const { onReload } = mount([sentToday()])

    fireEvent.click(sendButton())
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Send again' })
    )

    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0][0]).toBe('/api/appointment-workflow/appt-1/send-confirmation')
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Confirmation SMS sent'))
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('a Cancel and a later "Send again" still send exactly once', async () => {
    mount([sentToday()])

    fireEvent.click(sendButton())
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' })
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(posts()).toHaveLength(0)

    fireEvent.click(sendButton())
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Send again' })
    )

    await waitFor(() => expect(posts()).toHaveLength(1))
  })

  it('asks about the visit that was texted and not about the one that was not', async () => {
    mount([
      appointment({ id: 'appt-1', confirmationSentAt: '2026-11-24T10:15:00.000Z' }),
      appointment({
        id: 'appt-2',
        patient: { id: 'pat-2', name: 'Kofi Boateng', phone: '0240000002' },
      }),
    ])

    const row = (name: string) =>
      screen.getByRole('link', { name }).closest('.rounded-md') as HTMLElement

    // Kofi was never texted: his Send SMS goes straight out.
    fireEvent.click(within(row('Kofi Boateng')).getByRole('button', { name: /send sms/i }))
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0][0]).toBe('/api/appointment-workflow/appt-2/send-confirmation')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // Ama was: hers asks.
    fireEvent.click(within(row('Ama Mensah')).getByRole('button', { name: /send sms/i }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(posts()).toHaveLength(1)
  })
})
