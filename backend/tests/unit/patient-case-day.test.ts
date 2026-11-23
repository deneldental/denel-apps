/**
 * Task 8.15, fix round 1 (M5, M6, M7) — the clinic's day, as `patient-case-service` reads it, and the
 * per-patient turn it takes. DB-free.
 *
 *  - `clinicDayOf` / `clinicDayBounds` decide which case belongs to which visit's day, so the edges of the
 *    day are pinned here: the last and the first millisecond either side of midnight in Accra (UTC+0), and a
 *    server running in another zone gives the same day.
 *  - `visitClinicDay` is the one place the visit's day is worked out for the two callers that join a plan
 *    to the visit's case (the confirm and `/from-invoice`).
 *  - `takeTurnOnPatientCases` is a transaction-scoped lock: a caller that hands it the database loses the
 *    lock the moment the statement ends, so it is refused, as `invoiceAndPay` refuses it.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  attachPlanToVisitCase,
  clinicDayBounds,
  clinicDayOf,
  openCaseOrReuseToday,
  takeTurnOnPatientCases,
  visitClinicDay,
} from '../../src/lib/patient-case-service'
import { inServerZone } from './_server-zone'

// Zones that disagree with Accra about the calendar day around 00:00 UTC (+14, -12, and two in between).
const OTHER_ZONES = ['Pacific/Kiritimati', 'Etc/GMT+12', 'America/New_York', 'Asia/Kolkata']

/**
 * Servers whose own day is NOT Accra's, each with an instant on which the two differ: 23:30 UTC on the 14th is
 * still the 14th in Accra (UTC+0) and already the 15th in Auckland (UTC+13); 00:30 UTC on the 14th is the 14th
 * in Accra and still the 13th in Los Angeles (UTC-8).
 */
const FAR_SERVERS = [
  {
    zone: 'Pacific/Auckland',
    instant: '2026-11-14T23:30:00.000Z',
    accra: '2026-11-14',
    there: '2026-11-15',
  },
  {
    zone: 'America/Los_Angeles',
    instant: '2026-11-14T00:30:00.000Z',
    accra: '2026-11-14',
    there: '2026-11-13',
  },
] as const

/**
 * Load `patient-case-service` as a server that STARTED in `zone` loads it. The module builds its day formatter
 * once, when it is imported, so changing the zone after the import changes nothing for it (and this machine
 * runs in UTC, which is Accra's own zone): the zone is set first and the module is imported afresh under it
 * (`vi.resetModules()` and a dynamic import, inside `inServerZone`, which puts the zone back). The check
 * first proves that the zone really changed and that the instant really is another day there, so the test
 * cannot pass for the wrong reason.
 */
async function inFreshServer<T>(
  server: (typeof FAR_SERVERS)[number],
  check: (service: typeof import('../../src/lib/patient-case-service')) => T | Promise<T>
): Promise<T> {
  return inServerZone(server.zone, async () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(server.zone)
    const theirDay = new Intl.DateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(server.instant))
    expect(theirDay, `${server.zone} reads ${server.instant} as another day than Accra`).toBe(
      server.there
    )
    vi.resetModules()
    return check(await import('../../src/lib/patient-case-service'))
  })
}

describe('clinicDayOf', () => {
  it('names the Accra day at the last and the first millisecond either side of midnight', () => {
    expect(clinicDayOf(new Date('2026-11-13T23:59:59.999Z'))).toBe('2026-11-13')
    expect(clinicDayOf(new Date('2026-11-14T00:00:00.000Z'))).toBe('2026-11-14')
    // The turn of a month, of a year, and a leap day.
    expect(clinicDayOf(new Date('2026-11-30T23:59:59.999Z'))).toBe('2026-11-30')
    expect(clinicDayOf(new Date('2026-12-01T00:00:00.000Z'))).toBe('2026-12-01')
    expect(clinicDayOf(new Date('2026-12-31T23:59:59.999Z'))).toBe('2026-12-31')
    expect(clinicDayOf(new Date('2027-01-01T00:00:00.000Z'))).toBe('2027-01-01')
    expect(clinicDayOf(new Date('2028-02-29T23:59:59.999Z'))).toBe('2028-02-29')
  })

  it('answers the Accra day when the server itself runs in a zone where it is another day', async () => {
    for (const server of FAR_SERVERS) {
      await inFreshServer(server, ({ clinicDayOf: loadedInThatZone }) => {
        expect(loadedInThatZone(new Date(server.instant))).toBe(server.accra)
        // …and either side of Accra's own midnight, from there.
        expect(loadedInThatZone(new Date('2026-11-13T23:59:59.999Z'))).toBe('2026-11-13')
        expect(loadedInThatZone(new Date('2026-11-14T00:00:00.000Z'))).toBe('2026-11-14')
      })
    }
  })
})

describe('clinicDayBounds', () => {
  const belongs = (instant: string, day: string) => {
    const { start, end } = clinicDayBounds(day)
    const t = new Date(instant).getTime()
    return t >= start.getTime() && t < end.getTime()
  }

  it('is the 24 hours of the Accra day, midnight to midnight', () => {
    const { start, end } = clinicDayBounds('2026-11-14')
    expect(start.toISOString()).toBe('2026-11-14T00:00:00.000Z')
    expect(end.toISOString()).toBe('2026-11-15T00:00:00.000Z')
  })

  it('holds the first millisecond of the day and not the first of the next', () => {
    expect(belongs('2026-11-14T00:00:00.000Z', '2026-11-14')).toBe(true)
    expect(belongs('2026-11-14T23:59:59.999Z', '2026-11-14')).toBe(true)
    expect(belongs('2026-11-15T00:00:00.000Z', '2026-11-14')).toBe(false)
    expect(belongs('2026-11-13T23:59:59.999Z', '2026-11-14')).toBe(false)
  })

  it('is the same whatever zone the server runs in, and whatever the clock says', async () => {
    for (const zone of OTHER_ZONES) {
      await inServerZone(zone, () => {
        const { start, end } = clinicDayBounds('2026-11-14')
        expect(start.toISOString()).toBe('2026-11-14T00:00:00.000Z')
        expect(end.toISOString()).toBe('2026-11-15T00:00:00.000Z')
      })
    }
  })

  it('cover exactly the Accra day of an instant, whatever zone the server itself runs in', async () => {
    for (const server of FAR_SERVERS) {
      await inFreshServer(server, ({ clinicDayOf: dayOf, clinicDayBounds: boundsOf }) => {
        const { start, end } = boundsOf(dayOf(new Date(server.instant)))
        const t = new Date(server.instant).getTime()

        // Midnight to midnight of Accra's day, with the instant inside it.
        expect(start.toISOString()).toBe(`${server.accra}T00:00:00.000Z`)
        expect(end.getTime() - start.getTime()).toBe(24 * 60 * 60 * 1000)
        expect(t >= start.getTime() && t < end.getTime()).toBe(true)
      })
    }
  })

  it('follows a day-name to the next one across a month end', () => {
    const { start, end } = clinicDayBounds('2026-12-31')
    expect(start.toISOString()).toBe('2026-12-31T00:00:00.000Z')
    expect(end.toISOString()).toBe('2027-01-01T00:00:00.000Z')
  })
})

/** A database stand-in whose `select().from().where().limit()` answers `rows`. */
function dbAnswering(rows: Array<{ date: Date }>) {
  const select = vi.fn(() => ({ from: () => ({ where: () => ({ limit: async () => rows }) }) }))
  return { db: { select } as never, select }
}

describe('visitClinicDay', () => {
  const FALLBACK = new Date('2026-11-14T10:00:00.000Z')

  it('is the clinic day of the visit the estimate is for', async () => {
    const { db } = dbAnswering([{ date: new Date('2026-11-12T23:59:59.999Z') }])
    expect(await visitClinicDay(db, 'appointment-1', FALLBACK)).toBe('2026-11-12')
  })

  it('is the day of the fallback when there is no visit, and asks nothing', async () => {
    const { db, select } = dbAnswering([])
    expect(await visitClinicDay(db, null, FALLBACK)).toBe('2026-11-14')
    expect(await visitClinicDay(db, undefined, FALLBACK)).toBe('2026-11-14')
    expect(select).not.toHaveBeenCalled()
  })

  it('is the day of the fallback when the visit cannot be found', async () => {
    const { db } = dbAnswering([])
    expect(await visitClinicDay(db, 'appointment-gone', FALLBACK)).toBe('2026-11-14')
  })
})

describe('the per-patient turn', () => {
  it('is refused when handed the database instead of a transaction', async () => {
    const pool = { execute: vi.fn() }

    await expect(takeTurnOnPatientCases(pool as never, 'patient-1')).rejects.toThrow(
      /inside a transaction/
    )
    expect(pool.execute).not.toHaveBeenCalled()
  })

  it('takes the advisory lock on a transaction handle', async () => {
    const tx = { rollback: vi.fn(), execute: vi.fn(async () => undefined) }

    await takeTurnOnPatientCases(tx as never, 'patient-1')

    expect(tx.execute).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(tx.execute.mock.calls[0])).toContain('pg_advisory_xact_lock')
  })

  it('both doors refuse the database before they read or write anything', async () => {
    const pool = { execute: vi.fn(), select: vi.fn(), insert: vi.fn(), transaction: vi.fn() }

    await expect(
      attachPlanToVisitCase(pool as never, {
        planId: 'plan-1',
        patientId: 'patient-1',
        visitDay: '2026-11-14',
      })
    ).rejects.toThrow(/inside a transaction/)
    await expect(openCaseOrReuseToday(pool as never, { patientId: 'patient-1' })).rejects.toThrow(
      /inside a transaction/
    )

    for (const call of Object.values(pool)) expect(call).not.toHaveBeenCalled()
  })
})
