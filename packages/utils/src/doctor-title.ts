/**
 * "Dr." in front of a doctor's name — the ONE rule (Task 8.22-F fix round 1, I-2).
 *
 * The server's texts, pages and lists (`backend/src/lib/doctor-name.ts`) and the portal's screens
 * (`portals/src/shared/utils/doctor-title.ts`) each used to keep a copy of this rule, and two more files kept
 * private ones. A title added to one copy would have shown "Dr. Rev Kofi" on one screen and "Rev Kofi" on another
 * with nothing failing. Those two files now re-export this one; do not copy it again.
 *
 * (`first-name.ts` has its own, longer list of titles: that one skips a title to find a first name to greet, a
 * different job.)
 */

/**
 * A title the name already starts with, as a WORD: "Dr", "Dr.", "Doctor", "Prof", "Professor", "Mr", "Mrs", "Ms",
 * "Miss" or "Sir", with or without the dot, in any capitals ("Dr Kofi", "Mr. Dan", "PROF. Ama"). A name that merely
 * begins with those letters (Drew, Mister, Missy, Profit, Siri) is a name, so the letters must end at a dot, a
 * space or the end of the name.
 */
const TITLED = /^(?:dr|doctor|prof|professor|mr|mrs|ms|miss|sir)(?:[.\s]|$)/i

/**
 * A doctor's name with "Dr. " in front, unless the name already carries a title as a word ("Dr. Kofi", "Dr Kofi",
 * "DR. kofi", "Mr Dan", "Prof. Ama": the name stays as it was typed): "Drew Mensah" is a name and gets one. A blank
 * name is returned as it is (there is nobody to title), and spaces round the name neither hide a title nor come
 * along with it.
 */
export function withDoctorTitle(name: string): string {
  const trimmed = name.trim()
  if (!trimmed || TITLED.test(trimmed)) return name
  return `Dr. ${trimmed}`
}
