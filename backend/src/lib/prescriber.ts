/**
 * Who a printed prescription says it was prescribed by, and the number it carries (Task 8.16, P2-18).
 *
 * A pharmacy reads "Prescribed by: Dr. X" and "Reg. No.: …" on the paper. Both belong to the person who
 * WROTE the prescription stage (`case_stages.createdById`), never to whoever opens the sheet and prints
 * it. They come from two scalar subselects in the stage queries, so a stage stays ONE row whatever the
 * person has on file:
 *
 *   - they read TWO columns of `specialists` (the name and the registration number), never the row,
 *     which also holds the TIN, the commission and the payout details;
 *   - they are correlated on the stage's author and take nothing from the request;
 *   - they answer at most one value per stage. The database already allows one specialist per login (the
 *     partial unique index `specialists_user_id_unique`, migrations 0048 and 0198, which the Drizzle model
 *     does not declare) and one doctor row per login, so there is one row to read; the `limit 1` and ONE
 *     shared order are belt and braces, so a stage stays one row, and the name and the number still come
 *     from the same specialist, even if that index were ever dropped: the one that has a number first,
 *     then an active one, then the oldest, with `id` as the last tiebreak.
 *
 * The number falls back to a seed-shaped doctor's `doctors."licenseNumber"` (a doctor made by Add
 * specialist has no `doctors.userId`, so the specialist is the first place to look). A blank number is
 * "not entered": it reads as NULL, so the paper prints a blank line, never an empty text or the word
 * "null".
 */
import { sql } from 'drizzle-orm'
import { caseStages, doctors, specialists } from '../db/schema'
import { withDoctorTitle } from './doctor-name'
import { ROLES } from './modules'

/** The one order every read of "the specialist of this login" uses, so the name and the number match. */
const ONE_SPECIALIST_OF_THE_AUTHOR = sql`
  where ${specialists.userId} = ${caseStages.createdById}
  order by (nullif(btrim(${specialists.registrationNumber}), '') is not null) desc,
    ${specialists.isActive} desc, ${specialists.createdAt}, ${specialists.id}
  limit 1`

/** The name on the specialist record of whoever wrote the stage; NULL when they have none. */
export const prescriberSpecialistName = sql<string | null>`(
  select ${specialists.name} from ${specialists} ${ONE_SPECIALIST_OF_THE_AUTHOR}
)`

/** The registration number of whoever wrote the stage: their specialist's, else their doctor row's licence number. */
export const prescriberRegistrationNumber = sql<string | null>`coalesce(
  (select nullif(btrim(${specialists.registrationNumber}), '') from ${specialists} ${ONE_SPECIALIST_OF_THE_AUTHOR}),
  (select nullif(btrim(${doctors.licenseNumber}), '') from ${doctors}
    where ${doctors.userId} = ${caseStages.createdById}
    limit 1)
)`

/** The two prescriber fields of a stage query's select list; the query adds the author's login name and role beside them. */
export const prescriberFields = {
  prescriberName: prescriberSpecialistName,
  prescriberRegistrationNumber,
}

/** What a stage query selects to name its prescriber, as `prescriberOf` reads it. */
export interface PrescriberSource {
  prescriberName: string | null
  prescriberRegistrationNumber: string | null
  /** The login's own name (`user.name`). */
  createdByName: string | null
  /** The login's role (`user.roleId`), which says whether a login with no specialist record is a doctor. */
  createdByRoleId: string | null
}

export interface Prescriber {
  /** "Dr. Efua Mensah"; NULL when the author's login is gone. */
  name: string | null
  /** NULL = not entered yet: the paper prints a blank line to write by hand. */
  registrationNumber: string | null
}

/**
 * The prescriber of a stage as the API answers it: exactly these two keys, so nothing else of the
 * specialist can ride along. The title "Dr." goes on a doctor (a specialist, or a login with the doctor
 * role) and on nobody else: writing a stage does not make a receptionist a doctor on a pharmacy's paper.
 */
export function prescriberOf(row: PrescriberSource): Prescriber {
  const specialistName = row.prescriberName?.trim() || null
  const name = specialistName ?? (row.createdByName?.trim() || null)
  const isDoctor = specialistName !== null || row.createdByRoleId === ROLES.DOCTOR
  return {
    name: name === null ? null : isDoctor ? withDoctorTitle(name) : name,
    registrationNumber: row.prescriberRegistrationNumber?.trim() || null,
  }
}

/** A prescription-stage row as the two list endpoints select it. */
export interface PrescriptionStageSource extends PrescriberSource {
  id: string
  data: unknown
  createdAt: Date
  caseId: string
  caseNumber: string
  /** The patient's own id (uuid), not their printed ID. */
  patientId: string
  patientName: string
  /** The printed patient ID, "DD-0001". */
  patientPublicId: string | null
  patientDob: Date | null
}

/**
 * One prescription stage as `GET /api/patient-cases/patient/:id/prescription-stages` and
 * `GET /api/patient-cases/prescription-stages/all` answer it. Named keys only: the patient (name, printed
 * ID and date of birth, for the age on the paper) and the prescriber, never a row of either table.
 */
export function prescriptionStageOf(row: PrescriptionStageSource) {
  return {
    id: row.id,
    data: row.data,
    createdAt: row.createdAt,
    caseId: row.caseId,
    caseNumber: row.caseNumber,
    patient: {
      id: row.patientId,
      name: row.patientName,
      patientId: row.patientPublicId,
      dateOfBirth: row.patientDob,
    },
    createdByName: row.createdByName,
    prescriber: prescriberOf(row),
  }
}
