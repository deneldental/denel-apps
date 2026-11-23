import { checkPasswordPolicy } from '@denel/utils'
import { authClient } from '@/lib/auth-client'

/**
 * Sets the password from an e-mailed reset link. Checked first with the one password rule
 * (`checkPasswordPolicy` in `@denel/utils`, P1-16); Better Auth refuses what it refuses with
 * the same sentence, which is passed on as it is.
 */
export async function resetPassword(
  token: string,
  newPassword: string,
  confirmPassword: string
): Promise<{ error?: string; success: boolean }> {
  if (!token) {
    return { error: 'Invalid or expired reset link. Please request a new one.', success: false }
  }
  if (newPassword !== confirmPassword) {
    return { error: 'The two new passwords do not match.', success: false }
  }
  const policy = checkPasswordPolicy(newPassword)
  if (!policy.ok) {
    return { error: policy.error ?? 'Choose a different password.', success: false }
  }

  const { error } = await authClient.resetPassword({
    newPassword,
    token,
  })

  if (error) {
    if (error.status === 429) {
      return { error: 'Too many attempts — please wait before trying again.', success: false }
    }
    if (error.status === 0) {
      return { error: 'Network error — please check your connection.', success: false }
    }
    return {
      error: error.message ?? 'Invalid or expired link. Please request a new reset link.',
      success: false,
    }
  }

  return { success: true }
}
