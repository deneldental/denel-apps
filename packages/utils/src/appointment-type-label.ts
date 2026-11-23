/**
 * The words a patient text and a screen use for an appointment's type (batch B2, 3-7).
 *
 * `appointments.type` holds the type's NAME — its lowercase slug, `check_up` — and every writer
 * stores it that way. The Follow-up SMS printed it as it was ("your recent check_up appointment").
 * A person is told the type's display name ("Check-up"); a type with no display name, or no row at
 * all (a website booking stores a service name), is its slug made readable ("Check up"), never the
 * slug itself.
 *
 * Moved here from `backend/src/lib/appointment-type-label.ts` (Task 8.8, P2-07) so the portal's screens
 * say a type the way the server's texts do.
 */

/** The type a booking with no type is treated as, everywhere the stored value is read. */
const DEFAULT_TYPE = 'consultation'

/** `check_up` → `Check up`; a run of `_`, `-` and spaces is one space. A blank name is the default type. */
export function humanizeTypeName(name: string): string {
  const words = name
    .replace(/[_\-\s]+/g, ' ')
    .trim()
    .toLowerCase()
  const readable = words || DEFAULT_TYPE
  return readable.charAt(0).toUpperCase() + readable.slice(1)
}

/**
 * The label of a stored appointment type: its display name when one is configured (the lookup is by
 * name, whatever the capitals — the same rule `resolveAppointmentTypeId` uses), else the name made
 * readable. `displayNames` maps a type's lower-cased name to its display name.
 */
export function appointmentTypeLabel(
  type: string | null | undefined,
  displayNames: ReadonlyMap<string, string | null | undefined>
): string {
  const name = type?.trim() || DEFAULT_TYPE
  const display = displayNames.get(name.toLowerCase())?.trim()
  return display || humanizeTypeName(name)
}
