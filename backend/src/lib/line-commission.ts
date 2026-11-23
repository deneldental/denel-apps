/**
 * line-commission.ts — whose commission an invoice line carries, and at what rate (Task 8.3, P2-16).
 *
 * The SERVER decides the doctor of every line it prices (an estimate, a walk-in, an invoice reception
 * makes). The browser names a doctor only to override the default, and never sends a rate:
 *
 *   `chosenSpecialistId`   undefined  the visit's doctor (the author's, for an estimate with no visit)
 *                          null       no doctor on the line
 *                          an id      that specialist (`specialists.id`); an unknown one is refused
 *
 * and the rate follows from the service:
 *
 *   - a service that earns nothing — the X-ray and lab catalogues, or one whose "Pays doctor commission"
 *     switch is off (the Consultation) — keeps the doctor on the line, which the revenue-by-provider
 *     figures read, at rate 0. The commission engine skips a rate of 0;
 *   - otherwise the doctor↔service link: "no commission" is 0, its own rate is that rate;
 *   - no link, or one without a rate: NULL. The engine reads the doctor's own default when the invoice is
 *     issued. The default is never copied onto the line: its column is an integer and the default a
 *     numeric(5,2), and a line must follow a change of the default made before it is issued.
 *
 * This is the one place a line's doctor and rate are worked out; `tests/unit/line-commission.test.ts`
 * fails when another file in this folder reads the doctor↔service links. The plan route and a manual
 * invoice line still take a doctor and a rate from the browser.
 */
import { and, eq } from 'drizzle-orm'
import type { DB } from '../db'
import { serviceDoctors, specialists } from '../db/schema'

/** Services in these catalogues pay no commission: the clinic's cost in them is the machine's or the lab's. */
export const NO_COMMISSION_CATEGORIES = ['xray', 'lab'] as const

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Whether `value` is shaped like an id the database will accept as a uuid (it would answer anything else with a driver error). */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

/** The doctor named for a line does not exist. A sentence for the person at the desk; routes answer it with a 400. */
export class LineDoctorError extends Error {
  constructor() {
    super(
      'The doctor chosen for a service could not be found. Choose another doctor and try again.'
    )
    this.name = 'LineDoctorError'
  }
}

export type LineCommissionService = {
  /** The catalogue service; null for a line that was not priced from one (it has no link to read). */
  id: string | null
  category: string
  earnsCommission: boolean
}

export type LineCommission = {
  specialistId: string | null
  commissionRate: number | null
}

/** Whether a line for this service pays its doctor commission at all. */
export function serviceEarnsCommission(
  service: Pick<LineCommissionService, 'category' | 'earnsCommission'>
): boolean {
  return (
    service.earnsCommission &&
    !(NO_COMMISSION_CATEGORIES as readonly string[]).includes(service.category)
  )
}

export async function resolveLineCommission(
  tx: DB,
  a: {
    service: LineCommissionService
    /** undefined = the visit's doctor, null = no doctor, an id = that specialist. */
    chosenSpecialistId: string | null | undefined
    /** The specialist behind the visit's doctor, or null when the visit's doctor has none. */
    visitSpecialistId: string | null
  }
): Promise<LineCommission> {
  const specialistId = await pickDoctor(tx, a.chosenSpecialistId, a.visitSpecialistId)
  if (!specialistId) return { specialistId: null, commissionRate: null }

  // The doctor stays on the line either way; whether the line pays is the service's.
  if (!serviceEarnsCommission(a.service)) return { specialistId, commissionRate: 0 }
  if (!a.service.id) return { specialistId, commissionRate: null }

  const link = await tx.query.serviceDoctors.findFirst({
    where: and(
      eq(serviceDoctors.serviceId, a.service.id),
      eq(serviceDoctors.doctorId, specialistId)
    ),
  })
  if (!link) return { specialistId, commissionRate: null }
  return { specialistId, commissionRate: link.noCommission ? 0 : (link.commissionRate ?? null) }
}

async function pickDoctor(
  tx: DB,
  chosen: string | null | undefined,
  visitSpecialistId: string | null
): Promise<string | null> {
  if (chosen === undefined) return visitSpecialistId
  if (chosen === null) return null
  // A named doctor must exist: a bad id would otherwise surface as a foreign-key error from the insert.
  if (!isUuid(chosen)) throw new LineDoctorError()
  const found = await tx.query.specialists.findFirst({
    where: eq(specialists.id, chosen),
    columns: { id: true },
  })
  if (!found) throw new LineDoctorError()
  return found.id
}
