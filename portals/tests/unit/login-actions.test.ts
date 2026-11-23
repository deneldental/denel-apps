/**
 * What the portal's sign-in says when Better Auth refuses it (Task 4.8, fix round 1).
 *
 * Deactivating a staff record or a specialist — or offboarding someone — suspends their login, and
 * Better Auth then refuses the sign-in with 403 `BANNED_USER`. The portal turned every refusal that
 * was not a 429 or a 5xx into "Invalid email or password.", so a deactivated person was told their
 * password was wrong and kept trying it. A suspended account is now told so, in the clinic's words.
 * Only that one refusal: any other 403 (an origin or CSRF refusal) stays generic, so nothing of the
 * server's own text reaches the screen. The sentence is shown only after the password was checked
 * (Better Auth refuses a suspended account when it creates the session, after the password), so it
 * tells nothing to someone guessing passwords.
 */
import { SUSPENDED_SIGN_IN_MESSAGE } from '@denel/rbac'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth-client', () => ({
  authClient: { signIn: { email: vi.fn() }, signOut: vi.fn() },
}))
vi.mock('@/features/auth/portal-access', () => ({
  checkPortalAccess: vi.fn(),
  NO_PORTAL_ACCESS_MESSAGE: 'No portal access.',
}))

import { login } from '@/features/auth/pages/login/actions'
import { authClient } from '@/lib/auth-client'

const signIn = vi.mocked(authClient.signIn.email)

/** Better Auth's client answers a refused sign-in with `{ data: null, error }`. */
const refusedWith = (error: Record<string, unknown>) =>
  signIn.mockResolvedValue({ data: null, error } as never)

const GENERIC = 'Invalid email or password.'

beforeEach(() => {
  vi.resetAllMocks()
})

describe('a refused portal sign-in', () => {
  it('a suspended account (403 BANNED_USER) is told it has been deactivated — in the clinic’s words, not the server’s', async () => {
    refusedWith({ status: 403, code: 'BANNED_USER', message: 'You have been banned from this app' })
    expect(await login('ama@clinic.test', 'Correct-Horse-Battery-93')).toEqual({
      error: SUSPENDED_SIGN_IN_MESSAGE,
    })
    expect(SUSPENDED_SIGN_IN_MESSAGE).toBe(
      'Your account has been deactivated. Please contact your administrator.'
    )
  })

  it.each([
    ['an origin refusal', { status: 403, code: 'INVALID_ORIGIN', message: 'Invalid origin' }],
    ['a CSRF refusal', { status: 403, message: 'CSRF token mismatch' }],
    ['a 403 with no code at all', { status: 403 }],
    ['the code on a status that is not 403', { status: 401, code: 'BANNED_USER', message: 'x' }],
  ])('%s stays generic: nothing of the server’s text is shown', async (_label, error) => {
    refusedWith(error)
    const result = await login('ama@clinic.test', 'Correct-Horse-Battery-93')
    expect(result).toEqual({ error: GENERIC })
  })

  it('a wrong password (401) says only "Invalid email or password."', async () => {
    refusedWith({
      status: 401,
      code: 'INVALID_EMAIL_OR_PASSWORD',
      message: 'Invalid email or password',
    })
    expect(await login('ama@clinic.test', 'Wrong-Password-Entirely-1')).toEqual({ error: GENERIC })
  })

  it('too many attempts and a server failure keep their own sentences', async () => {
    refusedWith({ status: 429 })
    expect((await login('ama@clinic.test', 'Correct-Horse-Battery-93')).error).toMatch(/Too many/)
    refusedWith({ status: 503, code: 'BANNED_USER' })
    expect((await login('ama@clinic.test', 'Correct-Horse-Battery-93')).error).toMatch(
      /service error/
    )
  })
})
