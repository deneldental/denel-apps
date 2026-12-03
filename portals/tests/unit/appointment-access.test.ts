/**
 * Task 8.22-C-2 (P2-208) — who may do what to a visit, decided in ONE place.
 *
 * Appointment Details decided it inline (the past-day lock, the close-out view of yesterday's visit for
 * everyone but an administrator, and `actionsFor`), and reception's Activity list now needs the same
 * answer for its "Mark completed" button: a copy of the rule would drift. `appointmentAccess`
 * (`features/appointments/appointment-access.ts`) is that one answer, and both screens ask it.
 *
 * `actions` is what the visit offers THIS viewer: `actionsFor` once the lock is taken into account (a
 * locked visit offers nothing; the close-out view offers only what `actionsFor` gives it).
 *
 * The helper is pure; the last block reads the two screens' source to keep the rule from being copied back.
 */
import { describe, expect, it } from 'vitest'
import { appointmentAccess } from '@/features/appointments/appointment-access'
import { readPortalSource, withoutComments } from './_source-scan'

const DAY = 24 * 60 * 60 * 1000
/** Noon, `offsetDays` from today (the dialog's own tests use the same helper). */
function at(offsetDays: number): Date {
  const d = new Date()
  d.setHours(12, 0, 0, 0)
  return new Date(d.getTime() + offsetDays * DAY)
}
/** Today, already begun: a moment after this morning's midnight. */
function startedToday(): Date {
  const d = new Date()
  d.setHours(0, 0, 0, 1)
  return d
}

const NOBODY_ACTS = {
  checkIn: false,
  reschedule: false,
  sendReminder: false,
  noShow: false,
  cancel: false,
  seat: false,
  complete: false,
}

describe('today’s visit (not past)', () => {
  it('in the chair: Mark completed is offered to everyone, nothing is locked', () => {
    for (const isAdmin of [false, true]) {
      const access = appointmentAccess({ status: 'in_chair', date: startedToday() }, { isAdmin })
      expect(access).toMatchObject({
        isPast: false,
        lockedForRole: false,
        adminCanOverridePast: false,
        closeOutOnly: false,
      })
      expect(access.actions.complete).toBe(true)
    }
  })

  it('only checked in: seat or cancel, and no Mark completed', () => {
    const { actions } = appointmentAccess({ status: 'checked_in', date: startedToday() }, {})
    expect(actions).toMatchObject({ seat: true, cancel: true, complete: false })
  })

  it.each([
    'scheduled',
    'confirmed',
    'rescheduled',
  ])('%s: the booking actions, and no Mark completed', (status) => {
    const { actions } = appointmentAccess({ status, date: startedToday() }, {})
    expect(actions).toMatchObject({
      checkIn: true,
      reschedule: true,
      cancel: true,
      complete: false,
    })
  })

  it('a visit with no status counts as scheduled, as the calendar does', () => {
    const { actions } = appointmentAccess({ status: null, date: startedToday() }, {})
    expect(actions).toMatchObject({ checkIn: true, complete: false })
  })

  it('a completed visit is locked for a non-administrator and offers nothing to anyone', () => {
    const visit = { status: 'completed', date: startedToday() }
    const nonAdmin = appointmentAccess(visit, { isAdmin: false })
    expect(nonAdmin.lockedForRole).toBe(true)
    expect(nonAdmin.actions).toEqual(NOBODY_ACTS)
    const admin = appointmentAccess(visit, { isAdmin: true })
    expect(admin.lockedForRole).toBe(false)
    expect(admin.actions).toEqual(NOBODY_ACTS)
  })
})

describe('yesterday’s visit', () => {
  it('a non-administrator may only close it out: complete for a visit that was here, no-show for one that never arrived', () => {
    for (const status of ['checked_in', 'in_chair']) {
      const access = appointmentAccess({ status, date: at(-1) }, { isAdmin: false })
      expect(access).toMatchObject({ isPast: true, lockedForRole: true, closeOutOnly: true })
      expect(access.actions).toEqual({ ...NOBODY_ACTS, complete: true })
    }
    const never = appointmentAccess({ status: 'scheduled', date: at(-1) }, { isAdmin: false })
    expect(never.closeOutOnly).toBe(true)
    expect(never.actions).toEqual({ ...NOBODY_ACTS, noShow: true })
  })

  it('an administrator may change it, with a reason: Mark completed for the chair, not for checked in', () => {
    const inChair = appointmentAccess({ status: 'in_chair', date: at(-1) }, { isAdmin: true })
    expect(inChair).toMatchObject({
      isPast: true,
      lockedForRole: false,
      adminCanOverridePast: true,
      closeOutOnly: false,
    })
    expect(inChair.actions.complete).toBe(true)
    const checkedIn = appointmentAccess({ status: 'checked_in', date: at(-1) }, { isAdmin: true })
    expect(checkedIn.actions.complete).toBe(false)
  })
})

describe('an older visit', () => {
  it('is read-only for a non-administrator: locked, no close-out, nothing offered', () => {
    for (const status of ['in_chair', 'checked_in', 'scheduled']) {
      const access = appointmentAccess({ status, date: at(-3) }, { isAdmin: false })
      expect(access).toMatchObject({ isPast: true, lockedForRole: true, closeOutOnly: false })
      expect(access.actions, status).toEqual(NOBODY_ACTS)
    }
  })

  it('an administrator may still complete one in the chair, with a reason', () => {
    const access = appointmentAccess({ status: 'in_chair', date: at(-3) }, { isAdmin: true })
    expect(access).toMatchObject({ lockedForRole: false, adminCanOverridePast: true })
    expect(access.actions.complete).toBe(true)
  })
})

describe('a read-only viewer', () => {
  it('is locked at any date and offered nothing, whoever they are', () => {
    for (const isAdmin of [false, true]) {
      for (const date of [startedToday(), at(-1), at(-3)]) {
        const access = appointmentAccess({ status: 'in_chair', date }, { isAdmin, readOnly: true })
        expect(access.lockedForRole).toBe(true)
        expect(access.adminCanOverridePast).toBe(false)
        expect(access.closeOutOnly).toBe(false)
        expect(access.actions).toEqual(NOBODY_ACTS)
      }
    }
  })
})

describe('the day a visit belongs to', () => {
  it('reads the date as a Date or as the ISO text the lists carry', () => {
    const asDate = appointmentAccess({ status: 'in_chair', date: at(-1) }, {})
    const asText = appointmentAccess({ status: 'in_chair', date: at(-1).toISOString() }, {})
    expect(asText).toEqual(asDate)
  })

  it('counts from the clinic day’s own midnight, with `now` given', () => {
    const now = new Date(2026, 11, 3, 0, 5, 0)
    // One minute before midnight: yesterday, so a non-administrator may still close it out.
    const lateYesterday = appointmentAccess(
      { status: 'in_chair', date: new Date(2026, 11, 2, 23, 59, 0) },
      {},
      now
    )
    expect(lateYesterday).toMatchObject({ isPast: true, closeOutOnly: true })
    // A moment after midnight: today.
    const earlyToday = appointmentAccess(
      { status: 'in_chair', date: new Date(2026, 11, 3, 0, 0, 0, 1) },
      {},
      now
    )
    expect(earlyToday).toMatchObject({ isPast: false, closeOutOnly: false })
    // The day before yesterday is older than the close-out window.
    const older = appointmentAccess(
      { status: 'in_chair', date: new Date(2026, 11, 1, 12, 0, 0) },
      {},
      now
    )
    expect(older).toMatchObject({ isPast: true, lockedForRole: true, closeOutOnly: false })
  })
})

// The rule must not be written twice. Both screens take it from `appointmentAccess` and neither keeps its own
// copy of the pieces it is made of (the close-out view's `isYesterday`, the per-status `actionsFor`).
describe('the rule has one home', () => {
  const SCREENS = [
    'features/appointments/components/appointment-detail-dialog.tsx',
    'features/activity/components/reception-lens.tsx',
  ]

  it.each(SCREENS)('%s asks appointmentAccess', (file) => {
    expect(withoutComments(readPortalSource(file))).toMatch(/\bappointmentAccess\(/)
  })

  it.each(SCREENS)('%s keeps no copy of the rule’s pieces', (file) => {
    const code = withoutComments(readPortalSource(file))
    expect(code).not.toMatch(/\bisYesterday\(/)
    expect(code).not.toMatch(/\bactionsFor\(/)
  })
})
