/**
 * Daily no-show auto-mark.
 *
 * Sets `appointments.status='no_show'` for appointments where:
 *   - the scheduled date is more than 24 hours in the past
 *   - the current status is still one the patient has not arrived for: scheduled, confirmed,
 *     rescheduled (a moved visit), and the two legacy statuses booked and unconfirmed
 *     (`PRE_ARRIVAL_APPOINTMENT_STATUSES`)
 *
 * Does NOT delete — the row stays so reports surface "patient X no-showed
 * on Y". The receptionist can still flip it to 'completed' or 'cancelled'
 * if reality differs.
 */

import { and, inArray, lt } from 'drizzle-orm'
import { env } from '../../../config/env'
import { getDb } from '../../../db'
import { appointments } from '../../../db/schema/clinical'
import { PRE_ARRIVAL_APPOINTMENT_STATUSES } from '../../appointment-status'
import type { JobContext, JobRunResult } from '../types'

// The shared pre-arrival set, so the list cannot drift from the rest of the code again: it used to be
// written out here and left out `rescheduled`, so a moved visit nobody attended stayed `rescheduled` for
// ever (final-fix V-2).
const STILL_OPEN_STATUSES = [...PRE_ARRIVAL_APPOINTMENT_STATUSES]

export async function runNoShowAutoMark(_ctx: JobContext): Promise<JobRunResult> {
  const db = getDb(env.DATABASE_URL)
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000)

  const flipped = await db
    .update(appointments)
    .set({ status: 'no_show', updatedAt: new Date() })
    .where(and(lt(appointments.date, cutoff), inArray(appointments.status, STILL_OPEN_STATUSES)))
    .returning({ id: appointments.id })

  return {
    summary: `marked ${flipped.length} appointments as no_show`,
    details: { markedCount: flipped.length, cutoff: cutoff.toISOString() },
  }
}
