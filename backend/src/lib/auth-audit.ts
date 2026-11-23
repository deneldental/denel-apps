/**
 * P1-23 — the record a sign-in and a password change leave in `audit_logs`: who, when, from
 * where. Production walkthrough, Task 4.2 (project-docs/production-walkthrough-plan.md).
 *
 * The generic audit middleware (lib/audit.ts) names the actor from the request's session, so
 * neither event reached the table: a first sign-in has no session yet (and one sent with a stale
 * cookie was put down to the PREVIOUS person), and /change-password deletes the caller's session
 * before it answers. The Better Auth catch-all in app.ts knows who it was and writes the entry
 * through here.
 *
 * `auth_events` (lib/auth-events.ts) keeps every attempt, failures included, with or without an
 * account behind it; `audit_logs` gets only what succeeded, because its `userId` is NOT NULL (and
 * the rows go when the account goes).
 *
 * Never the response body, a session token or a password: `changes` holds three named keys, none
 * of which `redactSecrets` would blank — if it ever had to, a secret would be in the entry.
 */

import type { DB } from '../db'
import { type AuditLogData, createAuditLog } from './audit'
import { logError } from './logger'

/** A reset is a password change too, made without the old password: by e-mailed link or text code. */
export type AuthAuditAction = 'sign_in' | 'password_changed' | 'password_reset'

export interface AuthAuditInput {
  action: AuthAuditAction
  /** The person who signed in, or who changed or reset their own password. */
  userId: string
  name?: string | null
  /**
   * The app it happened in, named as its session is stamped (`appScopeForCookiePrefix`, P1-25), so
   * a reports sign-in says 'reports'. The Team app's text-code reset names it with
   * `resolveAppScope`, which gives the same 'pwa' there.
   */
  appScope: string | null
  /** The password was one someone else had set (`user.mustChangePassword`). */
  wasForced?: boolean
  /** How a reset was proved: the e-mailed link, or the Team app's text code. */
  via?: 'link' | 'text code'
  /** `clientIp(c)`: what the trusted proxy reports, never a header the caller sets. */
  ipAddress?: string | null
  userAgent?: string | null
}

/** The `audit_logs` row for one sign-in, password change or reset, built field by field. */
export function authAuditEntry(input: AuthAuditInput): AuditLogData {
  const changes: Record<string, unknown> = { appScope: input.appScope ?? null }
  if (typeof input.wasForced === 'boolean') changes.wasForced = input.wasForced
  changes.by = 'self'
  if (input.via === 'link' || input.via === 'text code') changes.via = input.via
  return {
    userId: input.userId,
    module: 'auth',
    action: input.action,
    entityId: input.userId,
    entityName: input.name ?? null,
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ? input.userAgent.slice(0, 500) : null,
    changes,
  }
}

/**
 * Write the entry. Never throws and never rejects, so a caller may leave it running: a record
 * that cannot be written must not fail the sign-in it describes.
 */
export async function recordAuthAudit(db: DB, input: AuthAuditInput): Promise<void> {
  try {
    await createAuditLog(db, authAuditEntry(input))
  } catch (err) {
    logError(err, { context: '[auth-audit] write failed', action: input.action })
  }
}

/**
 * Who a successful sign-in or password-change answer names, read from a copy so the browser still
 * gets the answer. Takes the id, the name, the e-mail address and the must-change flag and nothing
 * else: the answer also carries the new session's token. Null when it names nobody, or is not JSON.
 */
export async function signedInUserOf(response: Response): Promise<{
  id: string
  name: string | null
  email: string | null
  mustChangePassword: boolean
} | null> {
  try {
    const body = (await response.clone().json()) as {
      user?: { id?: unknown; name?: unknown; email?: unknown; mustChangePassword?: unknown }
    } | null
    const user = body?.user
    if (!user || typeof user.id !== 'string' || !user.id) return null
    return {
      id: user.id,
      name: typeof user.name === 'string' ? user.name : null,
      email: typeof user.email === 'string' && user.email ? user.email : null,
      mustChangePassword: user.mustChangePassword === true,
    }
  } catch {
    return null
  }
}
