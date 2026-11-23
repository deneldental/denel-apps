/**
 * Both "Schedule a Reminder" screens refuse a time in the past and show the server's reason (fix
 * batch F2b, UX-27).
 *
 * CRM → Scheduled reminders and Appointments → Reminders → Schedule a Reminder answered every
 * failure with "Failed to schedule reminder", though the server may say why, and neither refused a
 * time that has already gone, which the patient chart's dialog did: a reminder set for last Tuesday
 * is never sent. Now a past time is refused where it is typed (a message under Send At, the box
 * marked invalid), and a refused save says what the server said.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' }),
}))
vi.mock('@/shared/components/patient-picker', () => ({
  PatientPicker: ({ onChange }: { onChange: (id: string, p: unknown) => void }) => (
    <button type="button" onClick={() => onChange('p1', { id: 'p1', name: 'Ama Mensah' })}>
      Pick Ama
    </button>
  ),
}))

import { toast } from 'sonner'
import { nextPreArrivalAppointment } from '@/features/appointments/next-appointment'
import { ScheduleSheet } from '@/features/appointments/pages/reminders'
import { ScheduledRemindersTab } from '@/features/crm/components/scheduled-reminders-tab'
import { api } from '@/lib/api-client'
import {
  appointmentLookupFrom,
  isInThePast,
  NEXT_APPOINTMENT_UNREAD_NOTE,
  noUpcomingAppointmentMessage,
  PAST_TIME_MESSAGE,
  SEND_AT_HINT,
  scheduleFailureMessage,
} from '@/shared/utils/schedule-reminder'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const SAFE = {
  id: 't-safe',
  name: 'Appointment — Reminder',
  messageTemplate: 'Hi {FIRSTNAME}, see you on {date}',
}
/** A text that names no date or time: it needs no appointment (Task 8.9). */
const PLAIN = {
  id: 't-plain',
  name: 'Check-up nudge',
  messageTemplate: 'Hi {firstName}, time for your check-up at {clinicName}.',
}

/**
 * What GET /api/appointments answers for the patient (Task 8.9: the Schedule form looks up their next
 * visit). A Tuesday evening: "Tue, 10 Nov at 7:50 pm".
 */
const state = vi.hoisted(() => ({
  appointments: [] as unknown[],
  /** True: the lookup fails (the server could not answer). */
  lookupFails: false,
}))
const NEXT_VISIT = { id: 'a-1', date: '2099-11-10T19:50:00.000Z', status: 'scheduled' }

beforeEach(() => {
  state.appointments = [NEXT_VISIT]
  state.lookupFails = false
  vi.mocked(api.get).mockImplementation((async (url: string) => {
    if (url.includes('reminder-templates')) return { success: true, data: [SAFE] }
    // The Schedule a Reminder form's lookup of the patient's next appointment.
    if (url.startsWith('/api/appointments'))
      return state.lookupFails
        ? { success: false, error: 'The server did not answer' }
        : { success: true, data: state.appointments }
    if (url.startsWith('/api/scheduled-reminders')) return { success: true, data: [] }
    return { success: false, error: `unexpected GET ${url}` }
  }) as never)
  vi.mocked(api.post).mockResolvedValue({ success: true } as never)
})
afterEach(() => vi.resetAllMocks())

/** A `datetime-local` value, as the box holds it, `days` from now. */
function localValue(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

describe('the helpers', () => {
  it('a time that has gone, or is now, is in the past; a later one is not', () => {
    const now = new Date('2026-10-30T10:00:00')
    expect(isInThePast('2026-10-30T09:59', now)).toBe(true)
    expect(isInThePast('2026-10-30T10:00', now)).toBe(true)
    expect(isInThePast('2026-10-30T10:01', now)).toBe(false)
    expect(isInThePast('2026-11-02T08:00', now)).toBe(false)
  })

  it('a box left empty or half typed is not "in the past" (another check speaks for it)', () => {
    expect(isInThePast('')).toBe(false)
    expect(isInThePast('not a time')).toBe(false)
  })

  it('says why in one sentence', () => {
    expect(PAST_TIME_MESSAGE).toBe(
      'Choose a time in the future. A reminder cannot be sent in the past.'
    )
  })

  it('shows the server’s reason when there is one, and a plain sentence when there is not', () => {
    expect(scheduleFailureMessage('That patient has asked not to be contacted.')).toBe(
      'Could not schedule the reminder: That patient has asked not to be contacted.'
    )
    expect(scheduleFailureMessage(undefined)).toBe(
      'Could not schedule the reminder. Check your connection and try again.'
    )
    expect(scheduleFailureMessage('   ')).toBe(
      'Could not schedule the reminder. Check your connection and try again.'
    )
  })
})

/** The two screens, each opened on its form; both have the same fields. */
const SCREENS = [
  {
    name: 'CRM → Scheduled reminders',
    // The CRM tab does not look the patient's visit up.
    waitsForAppointment: false,
    open: async () => {
      renderWithRouter(<ScheduledRemindersTab />)
      fireEvent.click(await screen.findByRole('button', { name: /Schedule Reminder/ }))
      return screen.findByRole('dialog')
    },
  },
  {
    name: 'Appointments → Reminders → Schedule a Reminder',
    // This one does (Task 8.9): the Schedule button waits for the answer when the text names a date.
    waitsForAppointment: true,
    open: async () => {
      renderWithRouter(
        <ScheduleSheet
          open
          onOpenChange={() => {}}
          templates={[SAFE] as never}
          onCreated={() => {}}
        />
      )
      return screen.findByRole('dialog')
    },
  },
]

describe.each(SCREENS)('$name', ({ open, waitsForAppointment }) => {
  /** Fill patient and template, then the time; press Schedule. */
  async function fillAndSchedule(sheet: HTMLElement, when: string) {
    fireEvent.click(within(sheet).getByRole('button', { name: 'Pick Ama' }))
    fireEvent.click(within(sheet).getByRole('combobox'))
    fireEvent.click(await screen.findByRole('option', { name: /Appointment — Reminder/ }))
    if (waitsForAppointment) await within(sheet).findByText(/Next appointment:/)
    fireEvent.change(within(sheet).getByLabelText('Send At'), { target: { value: when } })
    // A new time looks the visit up again, from that time (fix round 1): the button waits for the answer.
    if (waitsForAppointment) await within(sheet).findByText(/Next appointment:/)
    fireEvent.click(
      within(sheet).getAllByRole('button', { name: 'Schedule Reminder' }).at(-1) as HTMLElement
    )
  }

  it('refuses a time in the past where it was typed, and sends nothing', async () => {
    const sheet = await open()

    await fillAndSchedule(sheet, localValue(-2))

    const alert = await within(sheet).findByRole('alert')
    expect(alert).toHaveTextContent(PAST_TIME_MESSAGE)
    const box = within(sheet).getByLabelText('Send At')
    expect(box).toHaveAttribute('aria-invalid', 'true')
    expect(box.getAttribute('aria-describedby')).toBe(alert.id)
    expect(api.post).not.toHaveBeenCalled()
    // The problem is shown once, beside the box: not also as a toast.
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('the problem is in the readable error colour and clears when the time is changed', async () => {
    const sheet = await open()
    await fillAndSchedule(sheet, localValue(-2))
    const alert = await within(sheet).findByRole('alert')
    expect(alert).toHaveClass('text-destructive-text')

    fireEvent.change(within(sheet).getByLabelText('Send At'), { target: { value: localValue(3) } })

    expect(within(sheet).queryByRole('alert')).toBeNull()
    expect(within(sheet).getByLabelText('Send At')).not.toHaveAttribute('aria-invalid')
  })

  it('accepts a time in the future', async () => {
    const sheet = await open()
    const when = localValue(3)

    await fillAndSchedule(sheet, when)

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.post).mock.calls[0][0]).toBe('/api/scheduled-reminders')
    expect(vi.mocked(api.post).mock.calls[0][1]).toMatchObject({ scheduledAt: when })
    expect(within(sheet).queryByRole('alert')).toBeNull()
  })

  it('shows the server’s reason when it refuses, not "Failed to schedule reminder"', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: false,
      error: 'That patient has asked not to be contacted.',
    } as never)
    const sheet = await open()

    await fillAndSchedule(sheet, localValue(3))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Could not schedule the reminder: That patient has asked not to be contacted.'
      )
    )
    expect(toast.error).not.toHaveBeenCalledWith('Failed to schedule reminder')
  })

  it('and a plain sentence when the server gave none', async () => {
    vi.mocked(api.post).mockResolvedValue({ success: false } as never)
    const sheet = await open()

    await fillAndSchedule(sheet, localValue(3))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Could not schedule the reminder. Check your connection and try again.'
      )
    )
  })
})

// ── Task 8.9 (P2-37, P2-38): the form says which appointment the reminder will name ─────────────────
//
// A patient reminder's {date} and {time} are the patient's NEXT appointment, looked up when it is sent
// (they used to be the moment it was sent, so "see you Tue 10 Nov at 7:00 pm" went out for a visit that
// was never booked). The form reads the patient's appointments, shows the next one under the picker,
// previews the text with it, and — for a text that names a date or a time and a patient with none —
// says why it cannot be scheduled instead of letting the scheduler fail it at its time.
describe('Appointments → Reminders → Schedule a Reminder — the next appointment (Task 8.9)', () => {
  async function openSheet(templates: unknown[] = [SAFE]) {
    renderWithRouter(
      <ScheduleSheet
        open
        onOpenChange={() => {}}
        templates={templates as never}
        onCreated={() => {}}
      />
    )
    return screen.findByRole('dialog')
  }

  async function pick(sheet: HTMLElement, templateName: RegExp = /Appointment — Reminder/) {
    fireEvent.click(within(sheet).getByRole('button', { name: 'Pick Ama' }))
    fireEvent.click(within(sheet).getByRole('combobox'))
    fireEvent.click(await screen.findByRole('option', { name: templateName }))
  }

  const appointmentReads = () =>
    vi
      .mocked(api.get)
      .mock.calls.map(([url]) => String(url))
      .filter((u) => u.startsWith('/api/appointments'))

  it('shows the next appointment and previews it', async () => {
    const sheet = await openSheet()

    await pick(sheet)

    expect(
      await within(sheet).findByText('Next appointment: Tue, 10 Nov at 7:50 pm')
    ).toBeInTheDocument()
    // The preview is what the scheduler will send: the visit, not a send time (none is chosen yet).
    expect(within(sheet).getByText('Hi Ama, see you on Tue, 10 Nov')).toBeInTheDocument()
    // It asked for this patient's visits from now on, ten at most.
    const [read] = appointmentReads()
    expect(read).toContain('patientId=p1')
    expect(read).toContain('limit=10')
    expect(read).toMatch(/from=\d{4}-\d{2}-\d{2}T/)
    // And the button is free.
    expect(within(sheet).getByRole('button', { name: 'Schedule Reminder' })).toBeEnabled()
  })

  it('takes the first visit the patient has not yet arrived for, whatever else is booked', async () => {
    state.appointments = [
      { id: 'a-0', date: '2099-11-09T08:00:00.000Z', status: 'cancelled' },
      { id: 'a-1', date: '2099-11-10T19:50:00.000Z', status: 'confirmed' },
      { id: 'a-2', date: '2099-11-20T09:00:00.000Z', status: 'scheduled' },
    ]
    const sheet = await openSheet()

    await pick(sheet)

    expect(
      await within(sheet).findByText('Next appointment: Tue, 10 Nov at 7:50 pm')
    ).toBeInTheDocument()
  })

  // The scheduler fills {date} / {time} from the first visit after the moment it SENDS, so the form looks
  // from the Send At chosen (fix round 1: review Minor 1), and from now while none is chosen.
  const fromOf = (url: string) =>
    new Date(new URL(url, 'http://localhost').searchParams.get('from') as string)

  it('the next appointment is looked up from the chosen Send At', async () => {
    const sheet = await openSheet()
    await pick(sheet)
    await within(sheet).findByText(/Next appointment:/)

    // No time chosen yet: from now.
    expect(appointmentReads()).toHaveLength(1)
    expect(Math.abs(fromOf(appointmentReads()[0]).getTime() - Date.now())).toBeLessThan(60_000)

    // A time chosen: from that time. A changed time looks again, from the new one.
    const chosen = localValue(20)
    fireEvent.change(within(sheet).getByLabelText('Send At'), { target: { value: chosen } })
    await waitFor(() => expect(appointmentReads()).toHaveLength(2))
    expect(fromOf(appointmentReads()[1])).toEqual(new Date(chosen))
    await within(sheet).findByText(/Next appointment:/)

    const later = localValue(40)
    fireEvent.change(within(sheet).getByLabelText('Send At'), { target: { value: later } })
    await waitFor(() => expect(appointmentReads()).toHaveLength(3))
    expect(fromOf(appointmentReads()[2])).toEqual(new Date(later))
    await within(sheet).findByText(/Next appointment:/)

    // The box emptied (or left half typed, which the browser reports as empty): from now again.
    fireEvent.change(within(sheet).getByLabelText('Send At'), { target: { value: '' } })
    await waitFor(() => expect(appointmentReads()).toHaveLength(4))
    expect(Math.abs(fromOf(appointmentReads()[3]).getTime() - Date.now())).toBeLessThan(60_000)
  })

  it('a time that has already gone is looked up from now, never earlier', async () => {
    const sheet = await openSheet()
    await pick(sheet)
    await within(sheet).findByText(/Next appointment:/)

    fireEvent.change(within(sheet).getByLabelText('Send At'), { target: { value: localValue(-3) } })

    // Nothing new to look up: it is still "from now", and the form says the time has gone only when saving.
    expect(appointmentReads()).toHaveLength(1)
    expect(within(sheet).getByText(/Next appointment:/)).toBeInTheDocument()
  })

  it('the preview names the visit after the chosen Send At, not an earlier one', async () => {
    state.appointments = [
      { id: 'a-1', date: '2099-11-10T19:50:00.000Z', status: 'scheduled' },
      { id: 'a-2', date: '2099-11-20T09:00:00.000Z', status: 'scheduled' },
    ]
    const sheet = await openSheet()
    await pick(sheet)

    // No time chosen yet: the first visit.
    expect(
      await within(sheet).findByText('Next appointment: Tue, 10 Nov at 7:50 pm')
    ).toBeInTheDocument()
    expect(within(sheet).getByText('Hi Ama, see you on Tue, 10 Nov')).toBeInTheDocument()

    // It goes out on the 15th: it will name the 20th.
    fireEvent.change(within(sheet).getByLabelText('Send At'), {
      target: { value: '2099-11-15T08:00' },
    })
    expect(
      await within(sheet).findByText('Next appointment: Fri, 20 Nov at 9:00 am')
    ).toBeInTheDocument()
    expect(within(sheet).getByText('Hi Ama, see you on Fri, 20 Nov')).toBeInTheDocument()
    expect(within(sheet).queryByText(/Tue, 10 Nov/)).not.toBeInTheDocument()
  })

  it("a Send At after the patient's only visit says there is no appointment to name, and an earlier one lifts it", async () => {
    state.appointments = [{ id: 'a-1', date: '2099-11-10T19:50:00.000Z', status: 'scheduled' }]
    const sheet = await openSheet()
    await pick(sheet)
    await within(sheet).findByText('Next appointment: Tue, 10 Nov at 7:50 pm')

    fireEvent.change(within(sheet).getByLabelText('Send At'), {
      target: { value: '2099-12-01T08:00' },
    })

    const problem = await within(sheet).findByText(/has no upcoming appointment/)
    expect(problem).toHaveClass('text-destructive-text')
    expect(within(sheet).getByRole('button', { name: 'Schedule Reminder' })).toBeDisabled()
    expect(within(sheet).queryByText(/Next appointment:/)).not.toBeInTheDocument()

    fireEvent.change(within(sheet).getByLabelText('Send At'), {
      target: { value: '2099-11-05T08:00' },
    })

    expect(
      await within(sheet).findByText('Next appointment: Tue, 10 Nov at 7:50 pm')
    ).toBeInTheDocument()
    expect(within(sheet).queryByText(/has no upcoming appointment/)).not.toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Schedule Reminder' })).toBeEnabled()
  })

  it('disables Schedule with the sentence when there is none', async () => {
    state.appointments = []
    const sheet = await openSheet()

    await pick(sheet)

    const problem = await within(sheet).findByText(/has no upcoming appointment/)
    expect(problem).toHaveTextContent(
      'Ama Mensah has no upcoming appointment, so a reminder that mentions one cannot be scheduled. Book the visit first, or choose another text.'
    )
    // The readable error colour, said where the person looks, once.
    expect(problem).toHaveClass('text-destructive-text')
    expect(within(sheet).getByRole('button', { name: 'Schedule Reminder' })).toBeDisabled()
    expect(within(sheet).queryByText(/Next appointment:/)).not.toBeInTheDocument()
    // A time can still be typed: it is the text that is the problem, and the sentence says so.
    fireEvent.change(within(sheet).getByLabelText('Send At'), { target: { value: localValue(3) } })
    expect(within(sheet).getByRole('button', { name: 'Schedule Reminder' })).toBeDisabled()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('a text that names no date or time needs no appointment: it is not looked for, and Schedule is free', async () => {
    state.appointments = []
    const sheet = await openSheet([SAFE, PLAIN])

    await pick(sheet, /Check-up nudge/)

    await within(sheet).findByText('Hi Ama, time for your check-up at Smile Dental.')
    expect(within(sheet).queryByText(/Next appointment:/)).not.toBeInTheDocument()
    expect(within(sheet).queryByText(/has no upcoming appointment/)).not.toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Schedule Reminder' })).toBeEnabled()
    expect(appointmentReads()).toEqual([])
  })

  it('choosing another text, for a patient with none, lifts the block', async () => {
    state.appointments = []
    const sheet = await openSheet([SAFE, PLAIN])
    await pick(sheet)
    await within(sheet).findByText(/has no upcoming appointment/)

    fireEvent.click(within(sheet).getByRole('combobox'))
    fireEvent.click(await screen.findByRole('option', { name: /Check-up nudge/ }))

    expect(within(sheet).queryByText(/has no upcoming appointment/)).not.toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Schedule Reminder' })).toBeEnabled()
  })

  it('while the next appointment is being looked up, Schedule is off and says so', async () => {
    // A lookup that has not answered yet.
    const original = vi.mocked(api.get).getMockImplementation() as (url: string) => Promise<unknown>
    vi.mocked(api.get).mockImplementation(((url: string) =>
      url.startsWith('/api/appointments') ? new Promise(() => undefined) : original(url)) as never)
    const sheet = await openSheet()

    await pick(sheet)

    expect(await within(sheet).findByText('Looking up the next appointment…')).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Schedule Reminder' })).toBeDisabled()
    expect(within(sheet).queryByText(/has no upcoming appointment/)).not.toBeInTheDocument()
  })

  it('a lookup that cannot be answered does not block the save: the server checks it, and says so', async () => {
    state.lookupFails = true
    const sheet = await openSheet()

    await pick(sheet)

    expect(await within(sheet).findByText(NEXT_APPOINTMENT_UNREAD_NOTE)).toBeInTheDocument()
    expect(within(sheet).queryByText(/Next appointment:/)).not.toBeInTheDocument()
    expect(within(sheet).queryByText(/has no upcoming appointment/)).not.toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Schedule Reminder' })).toBeEnabled()
  })

  it('the hint says first quarter-hour at or after', async () => {
    const sheet = await openSheet()

    expect(within(sheet).getByText(SEND_AT_HINT)).toBeInTheDocument()
    expect(SEND_AT_HINT).toBe(
      'Reminders go out at the first quarter-hour (:00, :15, :30, :45) at or after this time, so up to 15 minutes late, never early.'
    )
    // It is the Send At box's own description.
    const box = within(sheet).getByLabelText('Send At')
    expect(box.getAttribute('aria-describedby')).toContain(within(sheet).getByText(SEND_AT_HINT).id)
  })

  it('a refused save shows the server’s sentence (the server checks the appointment too)', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: false,
      error:
        'Ama Mensah has no upcoming appointment, so a reminder that mentions one cannot be scheduled. Book the visit first, or choose another text.',
    } as never)
    const sheet = await openSheet()
    await pick(sheet)
    await within(sheet).findByText(/Next appointment:/)
    fireEvent.change(within(sheet).getByLabelText('Send At'), { target: { value: localValue(3) } })
    // The new time is looked up again, from that time: the button is free once the answer is in.
    await within(sheet).findByText(/Next appointment:/)

    fireEvent.click(within(sheet).getByRole('button', { name: 'Schedule Reminder' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining('has no upcoming appointment, so a reminder that mentions one')
      )
    )
  })
})

describe('the helpers of the next appointment (Task 8.9)', () => {
  const now = new Date('2026-11-10T10:00:00Z')

  it('nextPreArrivalAppointment is the earliest visit after now that the patient has not arrived for', () => {
    expect(
      nextPreArrivalAppointment(
        [
          { date: '2026-11-20T09:00:00Z', status: 'scheduled' },
          { date: '2026-11-12T09:00:00Z', status: 'confirmed' },
          { date: '2026-11-15T09:00:00Z', status: 'scheduled' },
        ],
        now
      )
    ).toEqual(new Date('2026-11-12T09:00:00Z'))
  })

  it('skips a visit that has gone, was cancelled or missed, is under way or is done', () => {
    expect(
      nextPreArrivalAppointment(
        [
          { date: '2026-11-09T09:00:00Z', status: 'scheduled' },
          { date: '2026-11-10T09:00:00Z', status: 'scheduled' },
          { date: '2026-11-11T09:00:00Z', status: 'cancelled' },
          { date: '2026-11-11T10:00:00Z', status: 'no_show' },
          { date: '2026-11-11T11:00:00Z', status: 'completed' },
          { date: '2026-11-11T12:00:00Z', status: 'checked_in' },
          { date: '2026-11-11T13:00:00Z', status: 'in_chair' },
          { date: '2026-11-13T09:00:00Z', status: 'rescheduled' },
        ],
        now
      )
    ).toEqual(new Date('2026-11-13T09:00:00Z'))
  })

  it('a visit with no status is a scheduled one, as the calendar reads it; the legacy statuses count', () => {
    expect(nextPreArrivalAppointment([{ date: '2026-11-12T09:00:00Z' }], now)).toEqual(
      new Date('2026-11-12T09:00:00Z')
    )
    expect(
      nextPreArrivalAppointment([{ date: new Date('2026-11-12T09:00:00Z'), status: 'booked' }], now)
    ).toEqual(new Date('2026-11-12T09:00:00Z'))
  })

  it('none, or a date that is not one: null', () => {
    expect(nextPreArrivalAppointment([], now)).toBeNull()
    expect(nextPreArrivalAppointment(undefined, now)).toBeNull()
    expect(nextPreArrivalAppointment([{ date: 'not a date', status: 'scheduled' }], now)).toBeNull()
  })

  it('says the same sentence the server does', () => {
    expect(noUpcomingAppointmentMessage('Ama Mensah')).toBe(
      'Ama Mensah has no upcoming appointment, so a reminder that mentions one cannot be scheduled. Book the visit first, or choose another text.'
    )
  })

  it('appointmentLookupFrom is the Send At while it is a whole time later than now, and null (from now) otherwise', () => {
    const local = new Date('2026-11-10T10:00:00')
    expect(appointmentLookupFrom('2026-11-12T08:00', local)).toEqual(new Date('2026-11-12T08:00'))
    expect(appointmentLookupFrom('2026-11-12T08:00:30', local)).toEqual(
      new Date('2026-11-12T08:00:30')
    )
    // A time that has gone, or is now; an empty, half-typed or unreadable box: from now.
    for (const value of [
      '2026-11-10T09:59',
      '2026-11-10T10:00',
      '',
      '2026-11-1',
      '2026-11-12T08',
      'not a time',
      '2026-13-45T25:61',
    ]) {
      expect(appointmentLookupFrom(value, local), value).toBeNull()
    }
  })
})
