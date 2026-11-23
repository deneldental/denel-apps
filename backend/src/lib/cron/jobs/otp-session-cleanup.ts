/**
 * Daily auth-table janitor.
 *
 * - patient_otp_codes: deletes rows past expiresAt
 * - patient_sessions: deletes rows past expiresAt
 * - patient_trusted_devices: deletes rows past expiresAt
 * - session (Better Auth: staff, portal, HR app, Team app): deletes rows that
 *   expired more than 30 days ago
 *
 * These tables grow unbounded otherwise — every patient login flow leaves
 * an OTP code, and every browser session leaves a row. Cleanup keeps the
 * tables fast for lookup.
 *
 * Better Auth never deletes an expired `session` row itself (audit 2, L2-9): the
 * table grew with every sign-in, 15 to 40 thousand rows a year at clinic size.
 * An expired session is kept for 30 days — "where was this person signed in" still
 * has an answer for a month — and a session that has not expired, or expired less
 * than 30 days ago, is never touched.
 */

import { lt } from 'drizzle-orm'
import { env } from '../../../config/env'
import { getDb } from '../../../db'
import { session } from '../../../db/schema/auth'
import {
  patientOtpCodes,
  patientSessions,
  patientTrustedDevices,
} from '../../../db/schema/patients'
import type { JobContext, JobRunResult } from '../types'

/** How long an expired Better Auth session is kept before the nightly job deletes it. */
export const STAFF_SESSION_KEEP_DAYS = 30

export async function runOtpSessionCleanup(_ctx: JobContext): Promise<JobRunResult> {
  const db = getDb(env.DATABASE_URL)
  const now = new Date()
  const staffSessionsExpiredBefore = new Date(
    now.getTime() - STAFF_SESSION_KEEP_DAYS * 24 * 60 * 60 * 1000
  )

  const otpDeleted = await db
    .delete(patientOtpCodes)
    .where(lt(patientOtpCodes.expiresAt, now))
    .returning({ id: patientOtpCodes.id })

  const sessionsDeleted = await db
    .delete(patientSessions)
    .where(lt(patientSessions.expiresAt, now))
    .returning({ id: patientSessions.id })

  const devicesDeleted = await db
    .delete(patientTrustedDevices)
    .where(lt(patientTrustedDevices.expiresAt, now))
    .returning({ id: patientTrustedDevices.id })

  const staffSessionsDeleted = await db
    .delete(session)
    .where(lt(session.expiresAt, staffSessionsExpiredBefore))
    .returning({ id: session.id })

  return {
    summary: `deleted otp:${otpDeleted.length} sessions:${sessionsDeleted.length} devices:${devicesDeleted.length} staffSessions:${staffSessionsDeleted.length}`,
    details: {
      otpDeleted: otpDeleted.length,
      sessionsDeleted: sessionsDeleted.length,
      devicesDeleted: devicesDeleted.length,
      staffSessionsDeleted: staffSessionsDeleted.length,
    },
  }
}
