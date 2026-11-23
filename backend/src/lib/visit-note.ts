/**
 * The lines the server appends to a visit's notes (Task 8.8, P2-29).
 *
 * "Checked in without payment", a no-show and a cancel each leave a line in `appointments.notes`, which
 * the details box prints as it is. They carried a raw ISO string and a square-bracket tag
 * (`[checked_in 2026-11-10T18:42:07.123Z]: Checked in without payment — follow-up, covered`); a line is now
 * one sentence a person reads, with who wrote it and when, in the clinic's own clock:
 *
 *   Checked in without payment: follow-up, covered (Sarah, 10 Nov 18:42)
 *
 * Notes written before this keep their old text; nothing is rewritten and nothing reads the tag.
 */
import { clinicStamp, firstNameOf } from '@denel/utils'

/**
 * The name a note carries for whoever wrote it: their first name (`Dr. Ama Boateng` → `Ama`). A login with
 * no name at all is "Staff", never the greeting's "Valued Patient" that `firstNameOf` falls back to.
 */
export function noteAuthor(name: string | null | undefined): string {
  return name?.trim() ? firstNameOf(name) : 'Staff'
}

export function visitNoteLine(input: {
  /** What happened: "Checked in without payment", "No-show", "Cancelled". */
  label: string
  /** The reason the person gave. */
  text: string
  /** Who wrote it: their first name (`firstNameOf(user.name)`). */
  by: string
  /** When, as an instant; the stamp is written in clinic time. */
  at: Date
}): string {
  return `${input.label}: ${input.text} (${input.by}, ${clinicStamp(input.at)})`
}
