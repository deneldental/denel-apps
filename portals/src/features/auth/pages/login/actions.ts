import { SUSPENDED_SIGN_IN_MESSAGE } from '@denel/rbac'
import { z } from 'zod'
import { checkPortalAccess, NO_PORTAL_ACCESS_MESSAGE } from '@/features/auth/portal-access'
import { forgetSignedIn, rememberSignedIn } from '@/features/auth/signed-in-hint'
import { authClient } from '@/lib/auth-client'

const loginSchema = z.object({
  email: z.string().email('Please enter a valid email address.'),
  password: z.string().min(1, 'Please enter your password.'),
})

/**
 * Portal sign-in — email + password, no OTP step. Better Auth handles session
 * issuance directly. PWA's device-trust OTP lives in a separate layer
 * (/api/staff-auth/*) and never fires on portal.
 */
export async function login(
  email: string,
  password: string
): Promise<{ error?: string; redirectPath?: string }> {
  const parsed = loginSchema.safeParse({ email, password })
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? 'Please enter both email and password.' }
  }

  try {
    const result = await authClient.signIn.email({
      email: parsed.data.email,
      password: parsed.data.password,
    })

    if (result.error) {
      const { status, code } = result.error as { status?: number; code?: string }
      if (typeof status === 'number') {
        if (status === 429) {
          return {
            error: 'Too many sign-in attempts. Please wait a few minutes before trying again.',
          }
        }
        if (status >= 500) {
          return { error: 'Authentication service error. Please try again shortly.' }
        }
        // A suspended login (deactivated, deleted or offboarded) is told so, not that its password
        // is wrong. Only this refusal, and in our own words: any other 403 (an origin or CSRF
        // refusal) stays generic below. Better Auth refuses a suspended account only after the
        // password was verified, so this tells nothing to someone guessing passwords.
        if (status === 403 && code === 'BANNED_USER') {
          return { error: SUSPENDED_SIGN_IN_MESSAGE }
        }
      }
      return { error: 'Invalid email or password.' }
    }

    // A correct password only proves who someone is. Whether they may use the
    // portal is their interface scope — refuse here, with a reason, instead of
    // letting a Team-only account into a portal whose every page bounces back.
    const access = await checkPortalAccess()
    if (access !== 'granted') {
      // Don't leave a session behind for an account that can't use the portal.
      await authClient.signOut().catch(() => {})
      forgetSignedIn()
      return {
        error:
          access === 'denied'
            ? NO_PORTAL_ACCESS_MESSAGE
            : "Signed in, but we couldn't confirm your portal access. Please try again.",
      }
    }

    // A session exists now, and whichever page comes next, the route guard behind it asks the server to confirm
    // it: remember on this browser that someone has signed in, so that guard is not skipped (see
    // `signed-in-hint.ts`).
    rememberSignedIn()

    // An administrator set this password, so the person replaces it before anything
    // else (F20 / D8). The backend refuses every other call until they do.
    if (result.data?.user?.mustChangePassword) {
      return { redirectPath: '/auth/change-password' }
    }

    return { redirectPath: '/dashboard' }
  } catch (error) {
    console.error('Login error:', error)
    return { error: 'Unable to sign in right now. Please try again.' }
  }
}

/**
 * Is somebody already signed in on this browser? Asked by the sign-in page when the route guard sent the visitor
 * here WITHOUT asking the server (nobody was known to have signed in on this browser: `SignedOutFastPath`). A
 * brand-new visitor has none, and nothing changes for them. A person whose session the browser did not know
 * about (signed in before the hint existed, or by a door other than this page) has one, and is forwarded to
 * where they were going, not made to sign in again.
 *
 * Never throws and never signs anyone in or out: a failed or unreadable answer is "no session found", and the
 * form already on screen stays what it is.
 */
export async function findExistingSession(): Promise<{ mustChangePassword: boolean } | null> {
  try {
    const { data, error } = await authClient.getSession()
    if (error || !data?.user) return null
    rememberSignedIn()
    return { mustChangePassword: data.user.mustChangePassword === true }
  } catch {
    return null
  }
}
