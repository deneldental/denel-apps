import { Button, Input, Label, PasswordInput } from '@denel/ui'
import {
  checkPasswordPolicy,
  PASSWORD_RULE_HINT,
  RESET_CODE_NOTE,
  RESET_CODE_RESEND_LABEL,
  RESET_CODE_RESENT,
} from '@denel/utils'
import { ArrowLeft, CheckCircle2, KeyRound, Loader2, Phone } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '@/lib/api'
import { AuthShell, BRAND_BUTTON_CLASS } from '../components/auth-shell'

// Phone + SMS-OTP password reset for HR admins. Reuses the backend's proven
// `/api/staff-portal/forgot-password/*` flow (the admin portal uses the same
// endpoints): request an OTP by phone, verify it for a short-lived reset token,
// then set a new password on the matching Better Auth account.
type Step = 'phone' | 'otp' | 'reset' | 'success'

const DESCRIPTIONS: Record<Step, string> = {
  phone: 'Enter your phone number and we’ll text you a verification code.',
  // Not "we just sent you a code": a number that is not on an active account is sent nothing.
  otp: RESET_CODE_NOTE,
  reset: 'Choose a strong new password for your account.',
  success: 'Your password has been updated. You can now sign in with your new password.',
}

/** The page's name for a screen reader, one per step (the shell renders it as the h1). */
const TITLES: Record<Step, string> = {
  phone: 'Reset your password',
  otp: 'Enter the code',
  reset: 'Choose a new password',
  success: 'Password updated',
}

export default function ForgotPasswordPage() {
  const [step, setStep] = useState<Step>('phone')
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [resetToken, setResetToken] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [submitting, setSubmitting] = useState(false)

  /**
   * Asks for a code. The first step and "Send the code again" both make this one request. The
   * backend always reports success for a number it cannot text (it never reveals whether a phone is
   * on file), so a truthy `success` only means the request was accepted; a refusal (too many
   * requests) comes back as the server's own sentence, shown as the problem.
   */
  const requestCode = async (): Promise<boolean> => {
    const res = await api.post('/api/staff-portal/forgot-password/request-otp', {
      phone: phone.trim(),
    })
    if (!res.success) {
      setError(res.error ?? 'Could not send the code. Please try again.')
      return false
    }
    return true
  }

  const handlePhoneSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    if (!phone.trim()) {
      setError('Please enter your phone number.')
      return
    }
    setSubmitting(true)
    const accepted = await requestCode()
    setSubmitting(false)
    if (!accepted) return
    setCode('')
    setNotice('')
    setStep('otp')
  }

  const handleResend = async () => {
    setError(null)
    setNotice('')
    setSubmitting(true)
    const accepted = await requestCode()
    setSubmitting(false)
    if (accepted) setNotice(RESET_CODE_RESENT)
  }

  const handleOtpSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    if (code.trim().length !== 6) {
      setError('Enter the 6-digit code.')
      return
    }
    setSubmitting(true)
    const res = await api.post('/api/staff-portal/forgot-password/verify-otp', {
      phone: phone.trim(),
      code: code.trim(),
    })
    setSubmitting(false)
    const token = res.resetToken as string | undefined
    if (!res.success || !token) {
      setError(res.error ?? 'Invalid or expired code. Please try again.')
      return
    }
    setResetToken(token)
    setStep('reset')
  }

  const handleResetSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setError(null)
    const form = new FormData(e.currentTarget)
    const newPassword = String(form.get('newPassword') ?? '')
    const confirmPassword = String(form.get('confirmPassword') ?? '')
    if (newPassword !== confirmPassword) {
      setError('The two new passwords do not match.')
      return
    }
    // The one password rule (P1-16). The server checks it again, against the account's e-mail
    // address too, and its refusal is shown in its own words.
    const policy = checkPasswordPolicy(newPassword)
    if (!policy.ok) {
      setError(policy.error ?? 'Choose a different password.')
      return
    }
    setSubmitting(true)
    const res = await api.post('/api/staff-portal/forgot-password/reset', {
      resetToken,
      newPassword,
    })
    setSubmitting(false)
    if (!res.success) {
      setError(res.error ?? 'Could not reset your password. Please request a new code.')
      return
    }
    setStep('success')
  }

  const backToSignIn = (
    <div className="text-center">
      <Link
        to="/auth/login"
        className="text-sm text-muted-foreground hover:text-foreground hover:underline"
      >
        <ArrowLeft className="mr-1 inline h-3.5 w-3.5" />
        Back to sign in
      </Link>
    </div>
  )

  return (
    <AuthShell
      title={TITLES[step]}
      headerExtra={
        step === 'success' ? (
          <div className="flex justify-center pt-1">
            <CheckCircle2 className="h-10 w-10 text-emerald-500" />
          </div>
        ) : undefined
      }
      description={DESCRIPTIONS[step]}
    >
      {step === 'phone' && (
        <form onSubmit={handlePhoneSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="phone">Phone number</Label>
            <div className="relative">
              <Phone className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                id="phone"
                type="tel"
                autoComplete="tel"
                placeholder="e.g. 024 123 4567"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="pl-9"
                required
                autoFocus
              />
            </div>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive-text">
              {error}
            </p>
          )}
          <Button type="submit" className={`w-full ${BRAND_BUTTON_CLASS}`} disabled={submitting}>
            {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Send code
          </Button>
          {backToSignIn}
        </form>
      )}

      {step === 'otp' && (
        <form onSubmit={handleOtpSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="code">Verification code</Label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                id="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                placeholder="6-digit code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                className="pl-9 text-center font-mono tracking-[0.4em]"
                required
                autoFocus
              />
            </div>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive-text">
              {error}
            </p>
          )}
          <Button type="submit" className={`w-full ${BRAND_BUTTON_CLASS}`} disabled={submitting}>
            {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Verify code
          </Button>
          {/* Always in the page, filled when the code was asked for again, so it is announced. */}
          <p role="status" className="text-center text-sm text-muted-foreground">
            {notice}
          </p>
          <button
            type="button"
            onClick={() => void handleResend()}
            disabled={submitting}
            className="w-full text-center text-sm text-muted-foreground hover:text-foreground hover:underline disabled:opacity-60"
          >
            {RESET_CODE_RESEND_LABEL}
          </button>
          <button
            type="button"
            onClick={() => {
              setStep('phone')
              setError(null)
              setNotice('')
            }}
            className="w-full text-center text-sm text-muted-foreground hover:text-foreground hover:underline"
          >
            <ArrowLeft className="mr-1 inline h-3.5 w-3.5" />
            Use a different number
          </button>
        </form>
      )}

      {step === 'reset' && (
        <form onSubmit={handleResetSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="newPassword">New password</Label>
            <PasswordInput
              id="newPassword"
              name="newPassword"
              autoComplete="new-password"
              aria-describedby="newPassword-rule"
              required
              autoFocus
            />
            <p id="newPassword-rule" className="text-xs text-muted-foreground">
              {PASSWORD_RULE_HINT}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="confirmPassword">Confirm password</Label>
            <PasswordInput
              id="confirmPassword"
              name="confirmPassword"
              autoComplete="new-password"
              placeholder="Re-enter your password"
              required
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive-text">
              {error}
            </p>
          )}
          <Button type="submit" className={`w-full ${BRAND_BUTTON_CLASS}`} disabled={submitting}>
            {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Reset password
          </Button>
        </form>
      )}

      {step === 'success' && (
        <Button asChild className={`w-full ${BRAND_BUTTON_CLASS}`}>
          <Link to="/auth/login">
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to sign in
          </Link>
        </Button>
      )}
    </AuthShell>
  )
}
