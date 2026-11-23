/**
 * P1-23 — a sign-in, a password change and a password reset leave a record: who, when, from where. See
 * project-docs/production-walkthrough-plan.md (Task 4.2).
 *
 * Nothing reached `audit_logs` for either: the generic audit middleware names the actor from the
 * request's session, a first sign-in has none yet, and /change-password deletes the caller's
 * session before the response. `lib/auth-audit.ts` writes the entry from what the catch-all in
 * app.ts knows. These pin what the entry holds — and that it never holds the response, a session
 * token or a password — with the database write mocked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/audit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/audit')>()
  return { ...actual, createAuditLog: vi.fn(async () => null) }
})
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

import type { DB } from '../../src/db'
import { createAuditLog, redactSecrets } from '../../src/lib/audit'
import {
  type AuthAuditInput,
  authAuditEntry,
  recordAuthAudit,
  signedInUserOf,
} from '../../src/lib/auth-audit'
import { logError } from '../../src/lib/logger'

const SIGN_IN: AuthAuditInput = {
  action: 'sign_in',
  userId: 'user-ama',
  name: 'Ama Owusu',
  appScope: 'hr',
  wasForced: true,
  ipAddress: '203.0.113.7',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0',
}
const CHANGED: AuthAuditInput = { ...SIGN_IN, action: 'password_changed', appScope: 'portal' }
/** A reset is a password change too: through the e-mailed link, or the Team app's text code. */
const RESET_BY_LINK: AuthAuditInput = {
  action: 'password_reset',
  userId: 'user-ama',
  name: 'Ama Owusu',
  appScope: 'portal',
  via: 'link',
  ipAddress: '203.0.113.8',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0',
}
const RESET_BY_TEXT: AuthAuditInput = { ...RESET_BY_LINK, appScope: 'pwa', via: 'text code' }
const ALL = [SIGN_IN, CHANGED, RESET_BY_LINK, RESET_BY_TEXT]

/** What Better Auth answers a successful /sign-in/email with. */
const SIGN_IN_RESPONSE = {
  redirect: false,
  token: 'session-token-abc123',
  user: {
    id: 'user-ama',
    email: 'ama@clinic.test',
    name: 'Ama Owusu',
    mustChangePassword: true,
    roleId: 'receptionist',
  },
}

const fakeDb = {} as DB

afterEach(() => vi.clearAllMocks())

describe('the audit entry for a sign-in or a password change (P1-23)', () => {
  it('the entry names the user and the app, not the response', () => {
    expect(authAuditEntry(SIGN_IN)).toEqual({
      userId: 'user-ama',
      module: 'auth',
      action: 'sign_in',
      entityId: 'user-ama',
      entityName: 'Ama Owusu',
      ipAddress: '203.0.113.7',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0',
      changes: { appScope: 'hr', wasForced: true, by: 'self' },
    })
    expect(authAuditEntry(CHANGED)).toMatchObject({
      action: 'password_changed',
      changes: { appScope: 'portal', wasForced: true, by: 'self' },
    })

    // Whatever else a caller hands over — the sign-in answer itself, say — stays out.
    const handedTheResponse = { ...SIGN_IN, ...SIGN_IN_RESPONSE } as unknown as AuthAuditInput
    expect(authAuditEntry(handedTheResponse)).toEqual(authAuditEntry(SIGN_IN))
  })

  it('says how a reset was made: through the e-mailed link or a text code', () => {
    expect(authAuditEntry(RESET_BY_LINK)).toEqual({
      userId: 'user-ama',
      module: 'auth',
      action: 'password_reset',
      entityId: 'user-ama',
      entityName: 'Ama Owusu',
      ipAddress: '203.0.113.8',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0',
      changes: { appScope: 'portal', by: 'self', via: 'link' },
    })
    expect(authAuditEntry(RESET_BY_TEXT).changes).toEqual({
      appScope: 'pwa',
      by: 'self',
      via: 'text code',
    })
  })

  it('leaves wasForced out when it is not known, and keeps a missing address empty', () => {
    const entry = authAuditEntry({ action: 'sign_in', userId: 'u-1', appScope: 'portal' })
    expect(entry.changes).toEqual({ appScope: 'portal', by: 'self' })
    expect(entry.ipAddress).toBeNull()
    expect(entry.userAgent).toBeNull()
    expect(entry.entityName).toBeNull()
  })

  it("redactSecrets leaves the entry's changes unchanged", () => {
    // audit_logs blanks any key that looks like a secret; an entry that relied on that to stay
    // clean would be carrying one.
    for (const input of ALL) {
      const { changes } = authAuditEntry(input)
      expect(redactSecrets(changes)).toEqual(changes)
    }
  })

  it("the serialised entry contains neither 'token' nor 'password'", () => {
    for (const input of ALL) {
      // Apart from the name of the event itself: 'password_changed', 'password_reset'.
      const { action, ...rest } = authAuditEntry(input)
      expect(['sign_in', 'password_changed', 'password_reset']).toContain(action)
      const text = JSON.stringify(rest).toLowerCase()
      expect(text).not.toContain('token')
      expect(text).not.toContain('password')
    }
  })

  it('writes the entry through createAuditLog', async () => {
    await recordAuthAudit(fakeDb, SIGN_IN)
    expect(createAuditLog).toHaveBeenCalledWith(fakeDb, authAuditEntry(SIGN_IN))
  })

  it('a rejecting insert is swallowed', async () => {
    vi.mocked(createAuditLog).mockRejectedValueOnce(new Error('insert failed'))
    // A record that cannot be written must not fail the sign-in it describes.
    await expect(recordAuthAudit(fakeDb, SIGN_IN)).resolves.toBeUndefined()
    expect(logError).toHaveBeenCalled()
  })
})

describe('who a successful sign-in names (read from a copy of the answer)', () => {
  const answer = (body: unknown, init: ResponseInit = {}) =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      ...init,
    })

  it('takes the id, the name, the e-mail address and the must-change flag, and nothing else', async () => {
    expect(await signedInUserOf(answer(SIGN_IN_RESPONSE))).toEqual({
      id: 'user-ama',
      name: 'Ama Owusu',
      email: 'ama@clinic.test',
      mustChangePassword: true,
    })
    const plain = { ...SIGN_IN_RESPONSE, user: { id: 'u-2', name: 'Kofi' } }
    expect(await signedInUserOf(answer(plain))).toEqual({
      id: 'u-2',
      name: 'Kofi',
      email: null,
      mustChangePassword: false,
    })
  })

  it('leaves the answer itself readable for the browser', async () => {
    const response = answer(SIGN_IN_RESPONSE)
    await signedInUserOf(response)
    await expect(response.json()).resolves.toEqual(SIGN_IN_RESPONSE)
  })

  it('names nobody when the answer carries no user, or is not JSON', async () => {
    expect(await signedInUserOf(answer({ redirect: true, url: 'https://x.test' }))).toBeNull()
    expect(await signedInUserOf(answer({ user: { id: '' } }))).toBeNull()
    expect(await signedInUserOf(answer('<html>not json</html>'))).toBeNull()
    expect(await signedInUserOf(answer('null'))).toBeNull()
  })
})
