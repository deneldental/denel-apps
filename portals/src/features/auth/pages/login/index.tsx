import { useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { clearAlertedAppointments } from '@/features/appointments/alerted-appointments'
import { AuthLayout } from '@/features/auth/components/auth-layout'
import { skippedSessionCheckOf } from '@/features/auth/signed-in-hint'
import { clearTodaySalesCart } from '@/features/products/hooks/use-today-sales-cart'
import { Button } from '@/shared/components/ui/button'
import { Input } from '@/shared/components/ui/input'
import { Label } from '@/shared/components/ui/label'
import { PasswordInput } from '@/shared/components/ui/password-input'
import { useSubmitGuard } from '@/shared/hooks/use-submit-guard'
import { findExistingSession, login } from './actions'

export default function LoginPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const { isSubmitting, submit } = useSubmitGuard()
  const [error, setError] = useState<string | undefined>()

  // Reached because the route guard did NOT ask the server whether a session exists (nobody is known to have
  // signed in on this browser, so it saved the visitor the wait: `SignedOutFastPath`). The form is already on
  // screen, which is all a brand-new visitor needs. This finishes the check the guard skipped, in the
  // background: a person whose session the browser did not know about is forwarded to where they were going,
  // not made to sign in again. A direct visit, and the guard's own redirect (it asked the server and got its
  // answer), carry no such state and are left exactly as they were.
  const skipped = skippedSessionCheckOf(location.state)
  const checkSkipped = skipped !== null
  const forwardTo = skipped?.from ?? null
  useEffect(() => {
    if (!checkSkipped) return
    let cancelled = false
    void findExistingSession().then((found) => {
      if (cancelled || found === null) return
      navigate(found.mustChangePassword ? '/auth/change-password' : (forwardTo ?? '/dashboard'), {
        replace: true,
      })
    })
    return () => {
      cancelled = true
    }
  }, [checkSkipped, forwardTo, navigate])

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(undefined)
    const data = new FormData(e.currentTarget)
    const email = data.get('email') as string
    const password = data.get('password') as string
    await submit(async () => {
      const result = await login(email, password)
      if (result.error) {
        setError(result.error)
      } else if (result.redirectPath) {
        // This page navigates instead of reloading, so the cache would carry what the last person on this tab
        // read (an archived record an administrator had open) to the next one. Only a successful sign-in empties it.
        queryClient.clear()
        // Today's sales draft is per browser too: the one the last person left is not this person's.
        clearTodaySalesCart()
        // The bell alerts that rang in this tab are kept for the tab: a new sign-in hears them afresh.
        clearAlertedAppointments()
        navigate(result.redirectPath)
      } else {
        setError('Sign-in failed. Please try again.')
      }
    })
  }

  return (
    <AuthLayout
      title="Sign in"
      description="Use the email your clinic account was set up with."
      footer={
        <Link
          to="/auth/forgot-password"
          className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          Forgot your password?
        </Link>
      }
    >
      <form onSubmit={handleSubmit} aria-label="Sign in to your account" className="space-y-5">
        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            name="email"
            type="email"
            placeholder="you@denel.com"
            autoComplete="email"
            autoFocus
            required
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="password">Password</Label>
          <PasswordInput id="password" name="password" autoComplete="current-password" required />
        </div>

        {/* role=alert so a failed sign-in is announced, not just shown. */}
        {error && (
          <p role="alert" className="text-sm text-destructive-text">
            {error}
          </p>
        )}

        <Button type="submit" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Signing in…
            </>
          ) : (
            'Sign in'
          )}
        </Button>
      </form>
    </AuthLayout>
  )
}
