import { validatePasswordChange } from '@denel/utils'
import { authClient } from '@/lib/auth-client'

/**
 * F20 / D8 — the person replaces the password an administrator set for them.
 *
 * The form is checked first with the one password rule (`validatePasswordChange` in
 * `@denel/utils`, P1-16), which the server applies again; `identifier` is the account's e-mail
 * address, which the new password may not contain.
 *
 * `revokeOtherSessions` always: whoever was handed the old password might hold a session,
 * and a forced change that leaves it alive is not a change of hands. Better Auth issues a
 * fresh session for this browser in the same call.
 */
export async function changePassword(
  currentPassword: string,
  newPassword: string,
  confirmPassword: string,
  identifier?: string | null
): Promise<{ error?: string; success: boolean }> {
  const check = validatePasswordChange({
    current: currentPassword,
    next: newPassword,
    confirm: confirmPassword,
    identifier,
    mode: 'forced',
  })
  if (!check.ok) return { error: check.error, success: false }

  const { error } = await authClient.changePassword({
    currentPassword,
    newPassword,
    revokeOtherSessions: true,
  })

  if (error) {
    if (error.status === 429) {
      return { error: 'Too many attempts — please wait before trying again.', success: false }
    }
    if (error.status === 0) {
      return { error: 'Network error — please check your connection.', success: false }
    }
    if (error.code === 'INVALID_PASSWORD') {
      return { error: 'The password you were given is not correct.', success: false }
    }
    return {
      error: error.message || 'We could not change your password. Please try again.',
      success: false,
    }
  }

  return { success: true }
}
