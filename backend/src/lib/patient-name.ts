/**
 * A patient's name is unique: the WHOLE name, capitals ignored, archived patients included. Nothing
 * else is compared (spaces are not trimmed or squeezed: "Kofi  Mensah" and "Kofi Mensah" are
 * different names), and no constraint backs the rule, so older or imported rows can already share a
 * name.
 *
 * `claimPatientName` is the one place that decides it, for adding a patient (`POST /api/patients`)
 * and for renaming one (`PATCH /api/patients/:id`). It does two things, in this order:
 *
 *   1. It takes an advisory lock keyed on the lower-cased name, so two requests for one name — two
 *      adds, two renames, an add and a rename — take turns: the second one's lookup runs after the
 *      first has committed, finds it, and is refused. (A bare lookup lets both pass before either
 *      writes.)
 *   2. It looks the name up and throws `DuplicatePatientNameError` when another patient has it.
 *
 * The lock belongs to the transaction, so call this first thing inside the `db.transaction()` that
 * writes the name. Handed the database itself, the lock would be let go at once (`nextStaffId` has
 * the same rule).
 *
 * A rename passes the patient's own id as `exceptPatientId`. The database makes the comparison, once,
 * with LOWER: another patient's name counts only when this patient's OWN stored name does not already
 * match the new one. So the edit form can send the stored name back on every save, a change of
 * capitals alone is allowed, and patients that already share a name stay editable.
 */

import { sql } from 'drizzle-orm'
import type { DB } from '../db'

export class DuplicatePatientNameError extends Error {
  existingName: string
  constructor(existingName: string) {
    super(`Duplicate patient name: ${existingName}`)
    this.name = 'DuplicatePatientNameError'
    this.existingName = existingName
  }
}

export async function claimPatientName(
  tx: DB,
  name: string,
  exceptPatientId?: string
): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(LOWER(${name})))`)

  const unlessItsOwn =
    exceptPatientId === undefined
      ? sql``
      : sql` AND NOT EXISTS (
          SELECT 1 FROM patients s
          WHERE s.id = ${exceptPatientId} AND LOWER(s.name) = LOWER(${name})
        )`
  const existingPatient = await tx.execute<{ name: string }>(
    sql`SELECT name FROM patients WHERE LOWER(name) = LOWER(${name})${unlessItsOwn}`
  )
  if (existingPatient.rows.length > 0) {
    throw new DuplicatePatientNameError(existingPatient.rows[0].name)
  }
}
