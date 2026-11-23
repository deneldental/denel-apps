import type { AuthContextValue } from '@denel/app-kit'
import type { ChangeOwnPasswordResult } from '@denel/ui/blocks'

/**
 * My profile's password change (P1-04), in the words the shared form shows. `changePassword` is
 * app-kit's `useAuth().changePassword`, passed in so this runs in a Node test (the HR app has no
 * DOM tests). It ends every other session (`revokeOtherSessions`), and `mode: 'own'` words a wrong
 * current password as the person's own — "Your current password is not correct." — never one "you
 * were given".
 */
export async function changeOwnPassword(
  changePassword: AuthContextValue['changePassword'],
  current: string,
  next: string
): Promise<ChangeOwnPasswordResult> {
  try {
    const result = await changePassword(current, next, { mode: 'own' })
    if (result.success) return { ok: true }
    return {
      ok: false,
      error: result.error || 'We could not change your password. Please try again.',
    }
  } catch {
    return {
      ok: false,
      error: 'We could not change your password — check your connection and try again.',
    }
  }
}
