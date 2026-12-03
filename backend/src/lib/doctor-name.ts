/**
 * The name a patient text or page gives a doctor (Task 8.9, P2-06).
 *
 * A `doctors` row comes from EITHER a staff login OR a specialist (migration 0047's XOR check). A
 * doctor made by "Add specialist" is the second kind: a `specialistId` and no `userId`
 * (routes/doctors.ts), so a sender that read only `doctor.user.name` found nothing and wrote "with your
 * doctor" while the appointment list, which normalises the two sources, named him. This is the one
 * rule, for the confirmation text, the page behind its link and the day's lists:
 *
 *   the login's name, else the specialist's login's name, else the specialist's own name,
 *   with "Dr. " in front unless the name already starts with a title ("Dr", "Mr", "Prof", ...: `withDoctorTitle`).
 *
 * `null` when there is no name at all: the caller says "your doctor".
 */
import { withDoctorTitle } from '@denel/utils'

/** A doctor as the relational query returns it: `with: { user: true, specialist: { with: { user: true } } }`. */
export interface DoctorNameSource {
  user?: { name?: string | null } | null
  specialist?: { name?: string | null; user?: { name?: string | null } | null } | null
}

function nameOf(source: { name?: string | null } | null | undefined): string | null {
  const name = source?.name?.trim()
  return name ? name : null
}

/**
 * A name with "Dr. " in front, unless it already carries a title as a word ("Dr. Kofi", "Mr Dan", "Prof. Ama"):
 * the one rule for the appointment lists, the doctor roster, the confirmation text, the page behind its link, the
 * printed prescription, `GET /api/doctors/me` and a doctor's Google calendar. It lives once, in `@denel/utils`
 * (`packages/utils/src/doctor-title.ts`, shared with the portal); this file re-exports it under the name the
 * server's files have always imported it by. Do not write a second copy here (Task 8.22-F fix round 1, I-2).
 */
export { withDoctorTitle }

export function doctorDisplayName(doctor: DoctorNameSource | null | undefined): string | null {
  const name =
    nameOf(doctor?.user) ?? nameOf(doctor?.specialist?.user) ?? nameOf(doctor?.specialist)
  if (!name) return null
  return withDoctorTitle(name)
}
