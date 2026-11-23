/**
 * The appointment alert toast names the visit's type as the clinic wrote it (Task 8.8, P2-07).
 *
 * `AppointmentAlertMonitor` sits in the dashboard layout of every signed-in portal user. Five seconds after
 * it mounts it asks for the visits that start within the alert window and puts a persistent warning toast
 * up for each one: "10:30 AM with Dr. Mensah · <type>". `appointments.type` holds the type's NAME (its
 * lowercase slug, `check_up`), so the toast used to say "check_up". It now says the display name the clinic
 * set up ("Check-up"), or the name made readable ("Root canal") when there is no row — never the slug.
 *
 * The monitor is real, with the real type-label hook over a stubbed lookup. The clock is fake because the
 * alerts are switched on by a timer; the module remembers the visits it has already toasted, so each test
 * uses a visit of its own.
 */
import { act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const lookup = vi.hoisted(() => ({
  rows: [] as Array<{ name: string; displayName: string | null }>,
  /** The `enabled` option every read of the appointment types was made with. */
  enabledSeen: [] as boolean[],
}))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: (_type: string, options?: { enabled?: boolean }) => {
    lookup.enabledSeen.push(options?.enabled ?? true)
    return { rows: lookup.rows, isLoading: false, error: null }
  },
}))
// Who is signed in (Task 8.18, P2-130): the bell is for the receptionist role and nobody else. The monitor
// sits inside the layout's `PermissionsProvider`, so it reads that payload (`null` until the layout has
// loaded it) and asks the server for nothing of its own.
type Payload = {
  isAdmin: boolean
  roleId?: string | null
  scopes: string[]
  accessibleModules: string[]
} | null
const session = vi.hoisted(() => ({ payload: null as Payload }))
vi.mock('@/lib/permissions-context', () => ({ usePermissions: () => session.payload }))
const payloadOf = (roleId: string | null, isAdmin = false): Payload => ({
  isAdmin,
  roleId,
  scopes: ['portal'],
  accessibleModules: [],
})
vi.mock('@/lib/actions/settings', () => ({ getAppointmentAlertConfig: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { warning: vi.fn() } }))

import { AppointmentAlertMonitor } from '@/features/appointments/components/appointment-alert-monitor'
import { getAppointmentAlertConfig } from '@/lib/actions/settings'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const { toast } = await import('sonner')

beforeEach(() => {
  // Fake timers break testing-library's `findBy*` polling, so nothing here uses it: the clock is moved by
  // hand and the toast is read directly.
  vi.useFakeTimers()
  vi.mocked(getAppointmentAlertConfig).mockResolvedValue({
    success: true,
    data: { durationMinutes: 30, soundDataUrl: null, soundName: null },
  } as never)
  // Everyone below is the receptionist unless a test says otherwise.
  session.payload = payloadOf('receptionist')
})
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  lookup.rows = []
  lookup.enabledSeen = []
})

/** One visit about to start, as `GET /api/appointments/upcoming-alerts` lists it. */
function alertFor(id: string, type: string, doctorName: string | null = 'Mensah') {
  return {
    id,
    date: '2026-11-13T10:30:00.000Z',
    type,
    patientName: 'Efua Dankwah',
    patientId: '#FDM000042',
    doctorName,
  }
}

/** Mount the monitor, let the five-second delay pass, and let the answers reach the screen. */
async function mountWith(alert: ReturnType<typeof alertFor>) {
  vi.mocked(api.get).mockResolvedValue({ success: true, data: [alert] } as never)
  renderWithRouter(<AppointmentAlertMonitor />)
  // One act per step: React draws what a step changed when its act ends, and the next step starts from there.
  // The alerts are switched on five seconds after the monitor appears…
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000)
  })
  // …the read is asked then, and its answer reaches the screen on the query client's own timer.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

/** What the one toast said under its title. */
function toastedDescription(): string {
  expect(toast.warning).toHaveBeenCalledTimes(1)
  const [, options] = vi.mocked(toast.warning).mock.calls[0] as [string, { description: string }]
  return options.description
}

describe('the appointment alert toast (P2-07)', () => {
  it("the alert toast names the visit's type as the clinic wrote it", async () => {
    lookup.rows = [{ name: 'check_up', displayName: 'Check-up' }]

    await mountWith(alertFor('alert-check-up', 'check_up'))

    expect(api.get).toHaveBeenCalledWith('/api/appointments/upcoming-alerts?minutes=30')
    const description = toastedDescription()
    expect(description).toContain('with Dr. Mensah · Check-up')
    expect(description).not.toContain('check_up')
    expect(description).not.toContain('Check up')
    expect(vi.mocked(toast.warning).mock.calls[0][0]).toBe('Appointment in ~30 min — Efua Dankwah')
  })

  it('a type with no lookup row reads as its readable name, never the slug', async () => {
    lookup.rows = [{ name: 'check_up', displayName: 'Check-up' }]

    await mountWith(alertFor('alert-root-canal', 'root_canal'))

    const description = toastedDescription()
    expect(description).toContain('with Dr. Mensah · Root canal')
    expect(description).not.toContain('root_canal')
  })
})

// Fix round 1 (review minor): the toast cut the title off with `replace(/^Dr\.?\s*/i, '')`, so a doctor named
// "Drew Mensah" was announced as "Dr. ew Mensah". The title is put in front by the one word-aware rule the
// server's texts and lists use (`withDoctorTitle`), and a name that already has it keeps it.
describe('the doctor the alert toast names', () => {
  it.each([
    ['Drew Mensah', 'with Dr. Drew Mensah · '],
    ['Dr. Efua Mensah', 'with Dr. Efua Mensah · '],
    ['Dr Kofi Boateng', 'with Dr Kofi Boateng · '],
    ['Mensah', 'with Dr. Mensah · '],
  ])('%s is announced as the doctor', async (name, expected) => {
    await mountWith(alertFor(`alert-doctor-${name}`, 'check_up', name))

    const description = toastedDescription()
    expect(description).toContain(expected)
    expect(description).not.toContain('Dr. ew')
    // Never a title twice.
    expect(description).not.toContain('Dr. Dr. ')
  })

  it('a visit with no doctor named says "doctor"', async () => {
    await mountWith(alertFor('alert-no-doctor', 'check_up', null))

    expect(toastedDescription()).toContain('with doctor · ')
  })
})

// Task 8.18 (P2-130): the bell is for the front desk ("Only Reception, the front desk prepares for
// arrivals"): the receptionist ROLE hears it, an administrator, a doctor and a custom role do not, and
// their browsers do not even ask. Until the layout's permissions have arrived nobody is asked either.
describe('who hears the bell (P2-130)', () => {
  const ALERTS = '/api/appointments/upcoming-alerts'
  const askedForAlerts = () =>
    vi.mocked(api.get).mock.calls.some(([path]) => String(path).startsWith(ALERTS))

  it('the receptionist is asked for the alerts, and the toast rings', async () => {
    await mountWith(alertFor('bell-reception', 'check_up'))

    expect(askedForAlerts()).toBe(true)
    expect(getAppointmentAlertConfig).toHaveBeenCalled()
    expect(toast.warning).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['an administrator', payloadOf('admin', true)],
    ['an administrator who also holds her role', payloadOf('receptionist', true)],
    ['a doctor', payloadOf('doctor')],
    ['a custom role', payloadOf('front_desk_lead')],
    ['a login with no role', payloadOf(null)],
    ['anyone before the layout’s permissions have arrived', null],
  ])('%s hears nothing: no toast, and no request for the alerts, the settings or the types', async (label, who) => {
    session.payload = who

    await mountWith(alertFor(`bell-${label}`, 'check_up'))
    // A minute or two later the poll has not started either.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60_000)
    })

    expect(toast.warning).not.toHaveBeenCalled()
    expect(askedForAlerts()).toBe(false)
    expect(api.get).not.toHaveBeenCalled()
    expect(getAppointmentAlertConfig).not.toHaveBeenCalled()
    // The visit types are read for the toast alone: never asked for anyone who cannot hear it.
    expect(lookup.enabledSeen.length).toBeGreaterThan(0)
    expect(lookup.enabledSeen.every((enabled) => enabled === false)).toBe(true)
  })

  it('does not ring from a list an earlier read left in the cache', async () => {
    // Nothing asks for the alerts for an administrator, but a list may already be cached under the key
    // (the same browser, another role earlier): the toast effect itself does nothing for her.
    session.payload = payloadOf('admin', true)
    const view = renderWithRouter(<AppointmentAlertMonitor />)

    await act(async () => {
      view.queryClient.setQueryData(
        ['appointments', 'upcoming-alerts', 30],
        [alertFor('bell-cached', 'check_up')]
      )
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('starts the bell once the layout’s permissions say receptionist, and not before', async () => {
    session.payload = null
    vi.mocked(api.get).mockResolvedValue({
      success: true,
      data: [alertFor('bell-late', 'check_up')],
    } as never)
    const view = renderWithRouter(<AppointmentAlertMonitor />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(api.get).not.toHaveBeenCalled()
    expect(toast.warning).not.toHaveBeenCalled()

    // Her permissions arrive.
    session.payload = payloadOf('receptionist')
    view.rerender(<AppointmentAlertMonitor />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(askedForAlerts()).toBe(true)
    expect(toast.warning).toHaveBeenCalledTimes(1)
  })
})
