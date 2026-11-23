/**
 * Walk P1-11 — appointment reminders are set up in one place.
 *
 * Settings → CRM → Automations had two switches ("24 Hours Prior", "2 Hours Prior") and a reminder
 * template that kept two global stages of Scheduling → Appointment Reminders in step behind the
 * administrator's back: the same reminder was configured in two places, and a save on either
 * screen could change what the other showed. The card now points to Scheduling, and the policies
 * it saves no longer carry the three fields.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), put: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { CrmAutomationsSection } from '@/features/settings/components/crm-automations-section'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

/** A value saved before the change: it still carries the three reminder fields. */
const STORED = {
  reminder24h: true,
  reminder2h: true,
  reminderTemplate: 'Hello {patientName}, see you on {appointmentDate}',
  birthdayGreetings: true,
  birthdaySendTime: '09:00',
  birthdayTemplate: 'Happy Birthday {firstName}!',
  recallCheckupMonths: 6,
  recallPerioMonths: 3,
  recallScalingMonths: 6,
  quietHoursEnabled: true,
  quietHoursStart: '20:00',
  quietHoursEnd: '08:00',
}

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (url: string) => {
    if (url === '/api/settings/kv/crm:automation_policies') return { success: true, data: STORED }
    if (url === '/api/settings/kv/reminder_payment_cooldown_hours')
      return { success: true, data: '24' }
    return { success: false, error: `unexpected GET ${url}` }
  }) as never)
  vi.mocked(api.put).mockResolvedValue({ success: true } as never)
})
afterEach(() => vi.resetAllMocks())

async function renderLoaded() {
  renderWithRouter(<CrmAutomationsSection />)
  // Save stays disabled until both stored values have loaded.
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Save CRM policies' })).toBeEnabled()
  )
}

describe('Settings → CRM → Automations', () => {
  it('has no 24 Hours Prior / 2 Hours Prior switch and no reminder template box', async () => {
    await renderLoaded()

    expect(screen.queryByText(/24 Hours Prior/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/2 Hours Prior/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/Reminder Message Template/i)).not.toBeInTheDocument()
    // What is left: the birthday switch and the quiet-hours switch.
    expect(screen.getAllByRole('switch')).toHaveLength(2)
  })

  it('links to Scheduling → Reminders (the tab is labelled "Reminders")', async () => {
    await renderLoaded()

    expect(
      screen.getByText(/Appointment reminders are set up in/i).textContent?.replace(/\s+/g, ' ')
    ).toBe('Appointment reminders are set up in Scheduling → Reminders, in one place.')
    expect(screen.getByRole('link', { name: 'Scheduling → Reminders' })).toHaveAttribute(
      'href',
      '/settings/scheduling?section=appointment-reminders'
    )
  })

  // Fix batch F1, UX-19: "Tags" is a developer word; the same idea is "details" everywhere else.
  it('calls the greeting’s fillable words "details", not "tags"', async () => {
    await renderLoaded()

    const hint = screen.getByText('Details you can use:').parentElement as HTMLElement
    for (const token of ['{firstName}', '{patientName}', '{clinicName}'])
      expect(within(hint).getByText(token)).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/Tags:/)
  })

  // Found in the browser re-check (2026-11-09, audit UX-23 left over): the guardrails card talked
  // about "the payment-reminder route" and "the first scheduler run".
  it('explains the cooldown and the quiet hours in words a clinic owner uses', async () => {
    await renderLoaded()

    const text = screen
      .getByText(/stops a patient getting a second payment reminder/i)
      .textContent?.replace(/\s+/g, ' ')
    expect(text).toBe(
      'The cooldown stops a patient getting a second payment reminder too soon. Quiet hours hold every queued text (birthday, follow-up, recare, custom) until just after the quiet window ends; appointment reminders are never held.'
    )
    expect(document.body).not.toHaveTextContent(/\broute\b|scheduler/i)
  })

  // Fix batch F1, UX-36: the birthday switch and the three recall-month boxes had no name.
  it('names the birthday switch and the three recall boxes', async () => {
    await renderLoaded()

    expect(screen.getByRole('switch', { name: 'Queue Birthday SMS' })).toBeChecked()
    expect(screen.getByRole('spinbutton', { name: 'Routine Dental Checkup' })).toHaveValue(6)
    expect(screen.getByRole('spinbutton', { name: 'Scaling & Polishing' })).toHaveValue(6)
    expect(screen.getByRole('spinbutton', { name: 'Perio Maintenance' })).toHaveValue(3)
    // The unit is read with the box.
    const checkup = screen.getByRole('spinbutton', { name: 'Routine Dental Checkup' })
    expect(
      document.getElementById(checkup.getAttribute('aria-describedby') as string)
    ).toHaveTextContent('months')
  })

  it('saves the policies without the old reminder fields', async () => {
    await renderLoaded()
    fireEvent.click(screen.getByRole('button', { name: 'Save CRM policies' }))

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/api/settings/kv/crm:automation_policies', {
        value: expect.objectContaining({ birthdayGreetings: true, quietHoursEnd: '08:00' }),
      })
    )
    const saved = vi
      .mocked(api.put)
      .mock.calls.find(([url]) => url === '/api/settings/kv/crm:automation_policies')?.[1] as {
      value: Record<string, unknown>
    }
    for (const field of ['reminder24h', 'reminder2h', 'reminderTemplate'])
      expect(saved.value, field).not.toHaveProperty(field)
  })
})
