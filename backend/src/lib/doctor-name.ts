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
 *   with "Dr. " in front unless the name already starts with it.
 *
 * `null` when there is no name at all: the caller says "your doctor".
 */

/** A doctor as the relational query returns it: `with: { user: true, specialist: { with: { user: true } } }`. */
export interface DoctorNameSource {
  user?: { name?: string | null } | null
  specialist?: { name?: string | null; user?: { name?: string | null } | null } | null
}

/** "Dr", "Dr." or "Dr Kofi" — the title as a word, so a name that merely begins with those letters (Drew) is a name. */
const TITLED = /^dr(?:[.\s]|$)/i

function nameOf(source: { name?: string | null } | null | undefined): string | null {
  const name = source?.name?.trim()
  return name ? name : null
}

/**
 * A name with "Dr. " in front, unless it already carries the title as a word ("Dr. Kofi", "Dr Kofi",
 * "DR. kofi"): "Drew Mensah" is a name and gets one. A blank name is returned as it is (there is nobody to
 * title), and spaces round the name neither hide a title nor come along with it. The one rule for the
 * appointment lists, the confirmation text and the page behind its link.
 */
export function withDoctorTitle(name: string): string {
  const trimmed = name.trim()
  if (!trimmed || TITLED.test(trimmed)) return name
  return `Dr. ${trimmed}`
}

export function doctorDisplayName(doctor: DoctorNameSource | null | undefined): string | null {
  const name =
    nameOf(doctor?.user) ?? nameOf(doctor?.specialist?.user) ?? nameOf(doctor?.specialist)
  if (!name) return null
  return withDoctorTitle(name)
}
