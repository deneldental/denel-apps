/**
 * Task 8.22-A (P2-201, fix round 1 review I-2 and M-4) — a REVIEWED bell alert stays quiet after the page is
 * reloaded; one nobody has reviewed comes back.
 *
 * `AppointmentAlertMonitor` remembered the visits it had already toasted in a module-level Set, which a page
 * reload empties: every "Appointment in ~30 min" alert came back each time the page was reloaded while the
 * visit was still inside its window (and a stuck Check In, P2-200, made the front desk reload often). The first
 * fix wrote the keys (`<visit id>@<time>`) to the tab's sessionStorage when the alert was RAISED, so a reload
 * while an alert was still on screen dropped a notice nobody had seen. Now:
 *
 *  - the page keeps what it has RAISED in memory (so the minute poll and every re-run of the monitor's effect
 *    raise a visit once), and that goes with the page: a reload brings an unreviewed alert back;
 *  - the tab's sessionStorage holds what was REVIEWED, written when the Reviewed button is pressed (or the
 *    toast is dismissed), read once when the page loads: a reload in the same tab does not ring it again, a new
 *    tab or a new sign-in starts fresh, and a browser that blocks storage still gets its alerts;
 *  - a key for a visit more than a day gone is dropped when the next one is written.
 *
 * A reload is simulated by clearing the module registry and importing the monitor again: its module state is
 * new, the tab's storage is not. The clock is fake because the alerts are switched on by a timer, and it is set
 * to the day of the test visits because old keys are pruned against it.
 */
import { act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: [], isLoading: false, error: null }),
}))
type Payload = {
  isAdmin: boolean
  roleId?: string | null
  scopes: string[]
  accessibleModules: string[]
} | null
const session = vi.hoisted(() => ({ payload: null as Payload }))
vi.mock('@/lib/permissions-context', () => ({ usePermissions: () => session.payload }))
vi.mock('@/lib/actions/settings', () => ({ getAppointmentAlertConfig: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { warning: vi.fn() } }))

import { renderWithRouter } from './_test-utils'

/** The morning of the test visits: a visit at 10:30 is half an hour away. */
const MORNING = '2026-11-13T10:00:00.000Z'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(MORNING))
  session.payload = {
    isAdmin: false,
    roleId: 'receptionist',
    scopes: ['portal'],
    accessibleModules: [],
  }
  sessionStorage.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  sessionStorage.clear()
})

/** One visit about to start, as `GET /api/appointments/upcoming-alerts` lists it. */
function alertFor(id: string, date = '2026-11-13T10:30:00.000Z') {
  return {
    id,
    date,
    type: 'check_up',
    patientName: 'Efua Dankwah',
    patientId: '#FDM000042',
    doctorName: 'Mensah',
  }
}

/**
 * A page load: the portal's modules are evaluated again, so the monitor and everything it keeps in memory are
 * new. The tab's storage stays, and so do the mocks (they are the same objects, cleared at the start of a load).
 */
async function loadPage(
  alerts: Array<ReturnType<typeof alertFor>>,
  soundDataUrl: string | null = null
) {
  vi.resetModules()
  const { AppointmentAlertMonitor } = await import(
    '@/features/appointments/components/appointment-alert-monitor'
  )
  const { toast } = await import('sonner')
  const { api } = await import('@/lib/api-client')
  const { getAppointmentAlertConfig } = await import('@/lib/actions/settings')
  // The mocks are the same objects on every load (only the portal's own modules are evaluated again), so
  // what a page did is what happened since this line.
  vi.mocked(toast.warning).mockClear()
  vi.mocked(api.get).mockClear()
  vi.mocked(getAppointmentAlertConfig).mockResolvedValue({
    success: true,
    data: { durationMinutes: 30, soundDataUrl, soundName: null },
  } as never)
  vi.mocked(api.get).mockResolvedValue({ success: true, data: alerts } as never)

  const view = renderWithRouter(<AppointmentAlertMonitor />)
  // One act per step: the alerts are switched on five seconds after the monitor appears, the read is asked
  // then, and its answer reaches the screen on the query client's own timer.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000)
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  return { toast, api, view, Monitor: AppointmentAlertMonitor }
}

/** What the monitor handed sonner for the n-th toast it raised: the Reviewed button's handler and `onDismiss`. */
type RaisedToast = { action: { label: string; onClick: () => void }; onDismiss: () => void }
function raised(toast: { warning: unknown }, n = 0): RaisedToast {
  return (
    vi.mocked(toast.warning as (...args: unknown[]) => unknown).mock.calls[n] as unknown[]
  )[1] as RaisedToast
}

/** The person presses Reviewed on the n-th toast of the page. */
function pressReviewed(toast: { warning: unknown }, n = 0) {
  act(() => {
    raised(toast, n).action.onClick()
  })
}

/** Sonner reports the n-th toast dismissed (it does so for a swipe, the close button and `toast.dismiss`). */
function dismissed(toast: { warning: unknown }, n = 0) {
  act(() => {
    raised(toast, n).onDismiss()
  })
}

/** Everything the page keeps in this tab's storage, as one string: a test does not depend on the key's name. */
function storedInTab(): string {
  return Object.keys(sessionStorage)
    .map((key) => `${key}=${sessionStorage.getItem(key)}`)
    .join('\n')
}

describe('an alert nobody has reviewed comes back after a reload (review I-2)', () => {
  it('the first load rings for the visit and writes nothing to the tab: it has not been reviewed', async () => {
    const { toast } = await loadPage([alertFor('visit-1')])

    expect(toast.warning).toHaveBeenCalledTimes(1)
    expect(storedInTab()).toBe('')
  })

  it('a reload while the alert was still on screen, with Reviewed not pressed, rings it again', async () => {
    await loadPage([alertFor('visit-2')])

    const reloaded = await loadPage([alertFor('visit-2')])

    expect(reloaded.toast.warning).toHaveBeenCalledTimes(1)
  })

  it('and again after the next reload, for as long as nobody presses Reviewed', async () => {
    await loadPage([alertFor('visit-2b')])
    await loadPage([alertFor('visit-2b')])

    const third = await loadPage([alertFor('visit-2b')])

    expect(third.toast.warning).toHaveBeenCalledTimes(1)
  })
})

describe('a reviewed alert does not come back after a reload (P2-201)', () => {
  it('pressing Reviewed remembers the visit in the tab', async () => {
    const { toast } = await loadPage([alertFor('visit-3')])

    pressReviewed(toast)

    expect(storedInTab()).toContain('visit-3@2026-11-13T10:30:00.000Z')
  })

  it('a reload in the same tab, with the visit still inside its window, then rings nothing', async () => {
    const first = await loadPage([alertFor('visit-4')])
    pressReviewed(first.toast)

    const reloaded = await loadPage([alertFor('visit-4')])

    // The page asked for the alerts again, and heard nothing for the one that was reviewed.
    expect(reloaded.api.get).toHaveBeenCalled()
    expect(reloaded.toast.warning).not.toHaveBeenCalled()
  })

  it('a toast dismissed some other way (sonner reports it dismissed) is remembered too', async () => {
    const first = await loadPage([alertFor('visit-5')])
    dismissed(first.toast)

    expect(storedInTab()).toContain('visit-5@')
    const reloaded = await loadPage([alertFor('visit-5')])

    expect(reloaded.toast.warning).not.toHaveBeenCalled()
  })

  // Re-review M-i: writing the same key twice leaves the same list in storage, so what a stored list shows
  // cannot tell a second write from none. The writes themselves are counted.
  it('Reviewed and the dismissal that follows it (sonner may report both) write the visit once', async () => {
    const first = await loadPage([alertFor('visit-6')])
    const write = vi.spyOn(Storage.prototype, 'setItem')

    pressReviewed(first.toast)
    dismissed(first.toast)

    expect(write).toHaveBeenCalledTimes(1)
    const stored = Object.keys(sessionStorage).map((key) =>
      JSON.parse(sessionStorage.getItem(key) ?? '[]')
    )
    expect(stored).toHaveLength(1)
    expect(stored[0]).toEqual(['visit-6@2026-11-13T10:30:00.000Z'])
  })

  // The same guard keeps the count of alerts still waiting: a toast reported twice is one alert reviewed, not
  // two, or the bell's sound would stop while the next alert is still on screen.
  it('a toast reported twice (Reviewed, then the dismissal) leaves the sound ringing for another alert', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const { toast, view } = await loadPage(
      [alertFor('visit-6b'), alertFor('visit-6c', '2026-11-13T10:45:00.000Z')],
      'https://files.test/ring.mp3'
    )
    expect(toast.warning).toHaveBeenCalledTimes(2)
    expect(play).toHaveBeenCalledTimes(2)
    expect(pause).not.toHaveBeenCalled()

    // The first alert is reviewed, and sonner reports the same toast dismissed as well.
    pressReviewed(toast, 0)
    dismissed(toast, 0)

    // The second alert is still waiting: the sound goes on.
    expect(pause).not.toHaveBeenCalled()

    // The last alert is reviewed: now it stops, once.
    pressReviewed(toast, 1)
    expect(pause).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('a visit that was moved is a new alert: the new time rings, after a reload too', async () => {
    const first = await loadPage([alertFor('visit-7', '2026-11-13T10:30:00.000Z')])
    pressReviewed(first.toast)

    const reloaded = await loadPage([alertFor('visit-7', '2026-11-13T11:30:00.000Z')])

    expect(reloaded.toast.warning).toHaveBeenCalledTimes(1)
  })

  it('only the visits not yet reviewed ring: a reload brings a second visit, and only that one', async () => {
    const first = await loadPage([alertFor('visit-8')])
    pressReviewed(first.toast)

    const reloaded = await loadPage([alertFor('visit-8'), alertFor('visit-9')])

    expect(reloaded.toast.warning).toHaveBeenCalledTimes(1)
    // The second visit was raised and not reviewed: it is in memory for this page, not in the tab.
    expect(storedInTab()).toContain('visit-8@')
    expect(storedInTab()).not.toContain('visit-9@')
  })

  it('a new tab starts fresh: with nothing stored a reviewed visit rings again', async () => {
    const first = await loadPage([alertFor('visit-10')])
    pressReviewed(first.toast)
    sessionStorage.clear()

    const newTab = await loadPage([alertFor('visit-10')])

    expect(newTab.toast.warning).toHaveBeenCalledTimes(1)
  })
})

describe('the poll in one page raises a visit once (P2-201)', () => {
  it('an alert nobody has reviewed is not raised again by the next poll', async () => {
    const { toast, api } = await loadPage([alertFor('visit-11')])
    expect(toast.warning).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60_000)
    })

    expect(vi.mocked(api.get).mock.calls.length).toBeGreaterThan(1)
    expect(toast.warning).toHaveBeenCalledTimes(1)
  })

  // The monitor's effect runs again whenever what the toast says is worked out anew (the visit types arrive,
  // the alert window is re-read), with the same list of alerts. What the page has RAISED is what stops those
  // runs from putting an alert nobody has reviewed on screen a second time.
  it('a re-render that runs the monitor’s effect again raises nothing a second time', async () => {
    const { toast, view, Monitor } = await loadPage([alertFor('visit-11b')])
    expect(toast.warning).toHaveBeenCalledTimes(1)

    await act(async () => {
      view.rerender(<Monitor />)
    })
    await act(async () => {
      view.rerender(<Monitor />)
    })

    expect(toast.warning).toHaveBeenCalledTimes(1)
  })

  it('and neither is one that was reviewed', async () => {
    const { toast } = await loadPage([alertFor('visit-12')])
    pressReviewed(toast)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60_000)
    })

    expect(toast.warning).toHaveBeenCalledTimes(1)
  })
})

describe('a browser that blocks storage still gets its alerts (P2-201)', () => {
  it('reading and writing both throw: the alert rings, once, Reviewed goes through, nothing crashes', async () => {
    const blocked = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError')
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked)

    const { toast } = await loadPage([alertFor('visit-13')])
    pressReviewed(toast)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60_000)
    })

    expect(toast.warning).toHaveBeenCalledTimes(1)
  })

  it('the storage object itself refusing to be touched is no different', async () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError')
    })
    // The browsers that block storage throw on the property, before any method is called.
    expect(() => window.sessionStorage).toThrow()

    const { toast } = await loadPage([alertFor('visit-14')])
    pressReviewed(toast)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60_000)
    })

    expect(toast.warning).toHaveBeenCalledTimes(1)
  })

  it('a stored value that is not a list of keys is ignored', async () => {
    for (const junk of ['{not json', '"a string"', '{"a":1}', '[1,2,3]', 'null']) {
      sessionStorage.clear()
      // Whatever name the page keeps its list under, a mangled value must not stop an alert.
      const first = await loadPage([alertFor('visit-15')])
      pressReviewed(first.toast)
      const [key] = Object.keys(sessionStorage)
      sessionStorage.setItem(key, junk)

      const reloaded = await loadPage([alertFor('visit-15')])

      expect(reloaded.toast.warning, `stored: ${junk}`).toHaveBeenCalledTimes(1)
    }
  })
})

describe('a sign-in or sign-out starts the bell afresh (P2-201)', () => {
  it('forgetting the tab’s alerts (what the sign-in and sign-out paths call) makes the next load ring again', async () => {
    const first = await loadPage([alertFor('visit-16')])
    pressReviewed(first.toast)
    const { clearAlertedAppointments } = await import(
      '@/features/appointments/alerted-appointments'
    )

    clearAlertedAppointments()
    const next = await loadPage([alertFor('visit-16')])

    expect(next.toast.warning).toHaveBeenCalledTimes(1)
  })

  it('forgetting them never fails on a browser that blocks storage: a sign-out must go through', async () => {
    const { markRaised, markReviewed, clearAlertedAppointments, hasAlerted } = await import(
      '@/features/appointments/alerted-appointments'
    )
    markRaised('visit-17@2026-11-13T10:30:00.000Z')
    markReviewed('visit-18@2026-11-13T10:30:00.000Z')
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError')
    })

    expect(() => clearAlertedAppointments()).not.toThrow()
    // What this page load knew, raised and reviewed alike, is forgotten even when the tab's storage could not
    // be touched.
    expect(hasAlerted('visit-17@2026-11-13T10:30:00.000Z')).toBe(false)
    expect(hasAlerted('visit-18@2026-11-13T10:30:00.000Z')).toBe(false)
  })
})

// Review M-4: the list kept growing for the life of the tab, one key per alert reviewed. A key is only useful
// while its visit can still be alerted, so writing one drops every key whose visit is more than a day gone.
describe('old keys are dropped when the next one is written (review M-4)', () => {
  it('a visit more than a day gone leaves the tab when a new alert is reviewed; a recent one stays', async () => {
    // The 13th, at 10:00: two visits are reviewed. One is at 10:30 that day, one is tomorrow afternoon.
    const first = await loadPage([
      alertFor('visit-gone', '2026-11-13T10:30:00.000Z'),
      alertFor('visit-recent', '2026-11-14T12:00:00.000Z'),
    ])
    pressReviewed(first.toast, 0)
    pressReviewed(first.toast, 1)
    expect(storedInTab()).toContain('visit-gone@')
    expect(storedInTab()).toContain('visit-recent@')

    // Two days later, at 09:00 on the 15th: the visit of the 13th is more than a day gone, the one of the 14th
    // at 12:00 is not. A new alert is reviewed.
    vi.setSystemTime(new Date('2026-11-15T09:00:00.000Z'))
    const later = await loadPage([alertFor('visit-new', '2026-11-15T09:30:00.000Z')])
    pressReviewed(later.toast)

    expect(storedInTab()).toContain('visit-new@')
    expect(storedInTab()).toContain('visit-recent@')
    expect(storedInTab()).not.toContain('visit-gone@')
  })

  it('a key that is no time at all is dropped with them, and a mangled list is not a reason to fail', async () => {
    const first = await loadPage([alertFor('visit-19')])
    pressReviewed(first.toast)
    const [key] = Object.keys(sessionStorage)
    sessionStorage.setItem(
      key,
      JSON.stringify(['no-time-here', 'visit-19@2026-11-13T10:30:00.000Z'])
    )

    const reloaded = await loadPage([alertFor('visit-20')])
    pressReviewed(reloaded.toast)

    expect(storedInTab()).not.toContain('no-time-here')
    expect(storedInTab()).toContain('visit-19@')
    expect(storedInTab()).toContain('visit-20@')
  })
})
