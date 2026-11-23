/**
 * Task 8.3 (P2-16, owner answer 4) — whose commission a line carries, and at what rate.
 *
 * The server decides the doctor of every line it prices (an estimate, a walk-in, an invoice reception
 * makes): the browser sends `specialistId` only to override it (omitted = the visit's doctor, `null` =
 * no doctor), and `resolveLineCommission` is the one place that works out the rate:
 *
 *   - a service that earns nothing (the X-ray and lab categories, or `earnsCommission = false`, the
 *     Consultation) keeps the doctor on the line, for the revenue-by-provider figures, at rate 0;
 *   - otherwise the doctor↔service link: "no commission" → 0, its rate → that rate;
 *   - no link (or a link without a rate) → NULL: the engine reads the doctor's default when the invoice is
 *     issued. The default is never copied onto the line (its column is an integer, the default a
 *     numeric(5,2)).
 *
 * DB-free: a fake database answers the few reads the helpers make. The same rules run against real
 * rows in `admin-v1-walk-in`, `service-stepped-pricing`, `worklist-confirm-split` and `visit-invoice`.
 */
import { readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { DB } from '../../src/db'
import {
  resolveSpecialistIdForDoctor,
  resolveSpecialistIdForUser,
} from '../../src/lib/doctor-identity'
import {
  LineDoctorError,
  NO_COMMISSION_CATEGORIES,
  resolveLineCommission,
} from '../../src/lib/line-commission'
import { BACKEND_SRC, codeLines, sourceFiles } from './_source-scan'

type DoctorRow = { userId: string | null; specialistId: string | null }
type LinkRow = { commissionRate: number | null; noCommission: boolean }

/** The reads the helpers make, and nothing else. */
function fakeDb(over: { doctor?: DoctorRow; specialist?: { id: string }; link?: LinkRow } = {}) {
  const doctorsFindFirst = vi.fn().mockResolvedValue(over.doctor)
  const specialistsFindFirst = vi.fn().mockResolvedValue(over.specialist)
  const linkFindFirst = vi.fn().mockResolvedValue(over.link)
  const db = {
    query: {
      doctors: { findFirst: doctorsFindFirst },
      specialists: { findFirst: specialistsFindFirst },
      serviceDoctors: { findFirst: linkFindFirst },
    },
  } as unknown as DB
  return { db, doctorsFindFirst, specialistsFindFirst, linkFindFirst }
}

const VISIT_DOCTOR = '11111111-1111-4111-8111-111111111111'
const CHOSEN = '22222222-2222-4222-8222-222222222222'

const service = (over: Partial<{ category: string; earnsCommission: boolean }> = {}) => ({
  id: '33333333-3333-4333-8333-333333333333',
  category: 'clinic',
  earnsCommission: true,
  ...over,
})

describe('resolveSpecialistIdForDoctor', () => {
  it("resolveSpecialistIdForDoctor — specialist-sourced → its specialist, user-sourced → that user's specialist, neither → null", async () => {
    // Sourced from a specialist: that specialist, with no second look.
    const bySpecialist = fakeDb({ doctor: { userId: null, specialistId: 'sp-1' } })
    expect(await resolveSpecialistIdForDoctor(bySpecialist.db, 'doc-1')).toBe('sp-1')
    expect(bySpecialist.specialistsFindFirst).not.toHaveBeenCalled()

    // Sourced from a login: the specialist that login owns.
    const byUser = fakeDb({
      doctor: { userId: 'user-1', specialistId: null },
      specialist: { id: 'sp-2' },
    })
    expect(await resolveSpecialistIdForDoctor(byUser.db, 'doc-2')).toBe('sp-2')

    // A login that owns no specialist, a row with neither, and no such row: no doctor.
    expect(
      await resolveSpecialistIdForDoctor(
        fakeDb({ doctor: { userId: 'user-9', specialistId: null } }).db,
        'doc-3'
      )
    ).toBeNull()
    expect(
      await resolveSpecialistIdForDoctor(
        fakeDb({ doctor: { userId: null, specialistId: null } }).db,
        'doc-4'
      )
    ).toBeNull()
    expect(await resolveSpecialistIdForDoctor(fakeDb().db, 'doc-5')).toBeNull()
  })

  it('resolveSpecialistIdForUser gives the specialist a login owns, or null', async () => {
    expect(await resolveSpecialistIdForUser(fakeDb({ specialist: { id: 'sp-7' } }).db, 'u')).toBe(
      'sp-7'
    )
    expect(await resolveSpecialistIdForUser(fakeDb().db, 'u')).toBeNull()
  })
})

describe('resolveLineCommission', () => {
  it("resolveLineCommission — omitted chosen = the visit's doctor, rate null", async () => {
    const { db, specialistsFindFirst } = fakeDb()

    expect(
      await resolveLineCommission(db, {
        service: service(),
        chosenSpecialistId: undefined,
        visitSpecialistId: VISIT_DOCTOR,
      })
    ).toEqual({ specialistId: VISIT_DOCTOR, commissionRate: null })
    // The visit's doctor came from the visit: nothing to look up.
    expect(specialistsFindFirst).not.toHaveBeenCalled()
  })

  it('omitted chosen with a visit that has no doctor gives no doctor', async () => {
    expect(
      await resolveLineCommission(fakeDb().db, {
        service: service(),
        chosenSpecialistId: undefined,
        visitSpecialistId: null,
      })
    ).toEqual({ specialistId: null, commissionRate: null })
  })

  it('null chosen = no doctor', async () => {
    const { db, linkFindFirst } = fakeDb({ link: { commissionRate: 25, noCommission: false } })

    expect(
      await resolveLineCommission(db, {
        service: service(),
        chosenSpecialistId: null,
        visitSpecialistId: VISIT_DOCTOR,
      })
    ).toEqual({ specialistId: null, commissionRate: null })
    expect(linkFindFirst).not.toHaveBeenCalled()
  })

  it('a doctor chosen for the line replaces the visit’s doctor', async () => {
    const { db } = fakeDb({ specialist: { id: CHOSEN } })

    expect(
      await resolveLineCommission(db, {
        service: service(),
        chosenSpecialistId: CHOSEN,
        visitSpecialistId: VISIT_DOCTOR,
      })
    ).toEqual({ specialistId: CHOSEN, commissionRate: null })
  })

  it('link rate 25 → 25', async () => {
    const { db } = fakeDb({ link: { commissionRate: 25, noCommission: false } })

    expect(
      await resolveLineCommission(db, {
        service: service(),
        chosenSpecialistId: undefined,
        visitSpecialistId: VISIT_DOCTOR,
      })
    ).toEqual({ specialistId: VISIT_DOCTOR, commissionRate: 25 })
  })

  it('a link without a rate gives null, so the doctor’s default is read when the invoice is issued', async () => {
    const { db } = fakeDb({ link: { commissionRate: null, noCommission: false } })

    expect(
      await resolveLineCommission(db, {
        service: service(),
        chosenSpecialistId: undefined,
        visitSpecialistId: VISIT_DOCTOR,
      })
    ).toEqual({ specialistId: VISIT_DOCTOR, commissionRate: null })
  })

  it('a noCommission link → 0', async () => {
    // Even with a rate on it: the switch beats the rate.
    const { db } = fakeDb({ link: { commissionRate: 25, noCommission: true } })

    expect(
      await resolveLineCommission(db, {
        service: service(),
        chosenSpecialistId: undefined,
        visitSpecialistId: VISIT_DOCTOR,
      })
    ).toEqual({ specialistId: VISIT_DOCTOR, commissionRate: 0 })
  })

  it('earnsCommission=false keeps the doctor, rate 0', async () => {
    // A link with a rate does not bring commission back: the service itself earns nothing.
    const { db, linkFindFirst } = fakeDb({ link: { commissionRate: 25, noCommission: false } })

    expect(
      await resolveLineCommission(db, {
        service: service({ earnsCommission: false }),
        chosenSpecialistId: undefined,
        visitSpecialistId: VISIT_DOCTOR,
      })
    ).toEqual({ specialistId: VISIT_DOCTOR, commissionRate: 0 })
    expect(linkFindFirst).not.toHaveBeenCalled()
  })

  it('category xray with earnsCommission=true → 0', async () => {
    expect(NO_COMMISSION_CATEGORIES).toEqual(['xray', 'lab'])
    for (const category of NO_COMMISSION_CATEGORIES) {
      expect(
        await resolveLineCommission(fakeDb().db, {
          service: service({ category, earnsCommission: true }),
          chosenSpecialistId: undefined,
          visitSpecialistId: VISIT_DOCTOR,
        }),
        category
      ).toEqual({ specialistId: VISIT_DOCTOR, commissionRate: 0 })
    }
    // Any other category is not caught by the rule.
    for (const category of ['clinic', 'insurance']) {
      expect(
        (
          await resolveLineCommission(fakeDb().db, {
            service: service({ category }),
            chosenSpecialistId: undefined,
            visitSpecialistId: VISIT_DOCTOR,
          })
        ).commissionRate,
        category
      ).toBeNull()
    }
  })

  it('a service that earns nothing and a line with no doctor gives no doctor, rate null', async () => {
    expect(
      await resolveLineCommission(fakeDb().db, {
        service: service({ earnsCommission: false }),
        chosenSpecialistId: null,
        visitSpecialistId: VISIT_DOCTOR,
      })
    ).toEqual({ specialistId: null, commissionRate: null })
  })

  it('a line with no catalogue service has no link to read: the default applies', async () => {
    const { db, linkFindFirst } = fakeDb({ link: { commissionRate: 25, noCommission: false } })

    expect(
      await resolveLineCommission(db, {
        service: { id: null, category: 'clinic', earnsCommission: true },
        chosenSpecialistId: undefined,
        visitSpecialistId: VISIT_DOCTOR,
      })
    ).toEqual({ specialistId: VISIT_DOCTOR, commissionRate: null })
    expect(linkFindFirst).not.toHaveBeenCalled()
  })

  it('an unknown chosen id is refused with a sentence', async () => {
    // No such specialist.
    const { db } = fakeDb()
    const refused = resolveLineCommission(db, {
      service: service(),
      chosenSpecialistId: CHOSEN,
      visitSpecialistId: VISIT_DOCTOR,
    })
    await expect(refused).rejects.toBeInstanceOf(LineDoctorError)
    await expect(refused).rejects.toThrow(/doctor/i)

    // Not even an id: refused without asking the database (it would answer with a driver error).
    const { db: untouched, specialistsFindFirst } = fakeDb({ specialist: { id: CHOSEN } })
    await expect(
      resolveLineCommission(untouched, {
        service: service(),
        chosenSpecialistId: 'not-an-id',
        visitSpecialistId: VISIT_DOCTOR,
      })
    ).rejects.toBeInstanceOf(LineDoctorError)
    expect(specialistsFindFirst).not.toHaveBeenCalled()
  })

  it('the sentence is for the person at the desk: it names no id and nothing from the database', async () => {
    const error = await resolveLineCommission(fakeDb().db, {
      service: service(),
      chosenSpecialistId: CHOSEN,
      visitSpecialistId: null,
    }).catch((e: unknown) => e as Error)

    expect(error).toBeInstanceOf(LineDoctorError)
    expect((error as Error).message).not.toContain(CHOSEN)
    expect((error as Error).message).not.toMatch(/violates|constraint|foreign key|uuid/i)
  })
})

// The rate of a line is worked out in ONE place. A second reader of the doctor↔service links in the
// library is a second rule that can drift from the first (the estimate and the walk-in each used to
// carry their own copy of this block).
describe('the doctor↔service links', () => {
  const ALLOWED = join(BACKEND_SRC, 'lib', 'line-commission.ts')

  it('only line-commission.ts reads serviceDoctors to set a line rate', () => {
    // The scan can see a use (so it cannot go blind).
    const code = 'const sd = await tx.query.serviceDoctors.findFirst({ where })'
    expect(codeLines(code).some((l) => /\bserviceDoctors\b/.test(l.text))).toBe(true)
    expect(
      codeLines('// the serviceDoctors link\nconst x = 1').some((l) =>
        /serviceDoctors/.test(l.text)
      )
    ).toBe(false)

    const lib = join(BACKEND_SRC, 'lib')
    const files = sourceFiles(lib)
    expect(files.length).toBeGreaterThan(50)
    const readers = files
      .filter((file) => file !== ALLOWED)
      .filter((file) =>
        codeLines(readFileSync(file, 'utf8')).some((l) => /\bserviceDoctors\b/.test(l.text))
      )
      .map((file) => relative(BACKEND_SRC, file).split(sep).join('/'))

    expect(
      readers,
      'a line’s doctor and rate come from resolveLineCommission (lib/line-commission.ts)'
    ).toEqual([])
  })
})
