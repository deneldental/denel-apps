/** "Dr", "Dr." or "Dr Kofi": the title as a WORD, so a name that merely begins with those letters (Drew) is a name. */
const TITLED = /^dr(?:[.\s]|$)/i

/**
 * A doctor's name with "Dr. " in front, unless the name already carries the title as a word ("Dr. Kofi",
 * "Dr Kofi", "DR. kofi"): "Drew Mensah" is a name and gets one. A blank name is returned as it is (there is
 * nobody to title), and spaces round the name neither hide a title nor come along with it.
 *
 * The one rule of the portal, the same as the server's `withDoctorTitle` (backend `lib/doctor-name.ts`), which
 * the confirmation text, the appointment lists and the page behind the reminder link already use. Cutting a
 * leading "Dr" off with a pattern first, as the bell did, turned "Drew Mensah" into "Dr. ew Mensah".
 */
export function withDoctorTitle(name: string): string {
  const trimmed = name.trim()
  if (!trimmed || TITLED.test(trimmed)) return name
  return `Dr. ${trimmed}`
}
