import { checkPasswordPolicy, PASSWORD_RULE_HINT } from '@denel/utils'
import { Loader2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import {
  describedBy,
  FieldProblem,
  focusField,
} from '@/features/specialists/components/field-problem'
import {
  confirmPasswordProblem,
  FIRST_SIGN_IN_SENTENCE,
  handOverSentence,
  portalAddress,
} from '@/features/specialists/specialist-form-copy'
import { grantSpecialistLogin, type Specialist } from '@/lib/actions/specialists'
import { cn } from '@/lib/utils'
import { ConfirmDiscardDialog } from '@/shared/components/confirm-discard-dialog'
import { Button } from '@/shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/components/ui/dialog'
import { Input } from '@/shared/components/ui/input'
import { Label } from '@/shared/components/ui/label'
import { PasswordInput } from '@/shared/components/ui/password-input'
import { useFormDirtyGuard } from '@/shared/hooks/use-form-dirty-guard'
import { useSeedOnOpen } from '@/shared/hooks/use-seed-on-open'
import { useSubmitGuard } from '@/shared/hooks/use-submit-guard'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** The boxes a problem can be about, in the order they are on the page. */
type ProblemField = 'email' | 'password' | 'confirmPassword'
const PROBLEM_ORDER: readonly ProblemField[] = ['email', 'password', 'confirmPassword']
const FIELD_ID: Record<ProblemField, string> = {
  email: 'gl-email',
  password: 'gl-password',
  confirmPassword: 'gl-password-confirm',
}
type Problems = Partial<Record<ProblemField, string>>

interface GrantLoginDialogProps {
  specialist: Specialist
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Called after the login exists, so the page can refetch. */
  onGranted: () => void
}

/**
 * Give an existing specialist a portal login.
 *
 * This is the only way to do it for a specialist who was added without one —
 * the Type field on the edit sheet is a label and never created anything. The
 * copy says where the specialist is starting from: an external specialist
 * becomes internal, while an internal one who simply never got a password stays
 * as they are. Either way the result is a portal login with the Doctor role and
 * nothing else — no employment record is created (grantDoctorLogin links the
 * login to one only if HR had already made it), so the copy promises none.
 *
 * The temporary password is one an administrator types FOR someone else, so it can be shown, is
 * typed twice, and the dialog says what to hand over (UX-12). A problem with a box is written under
 * it with the box marked invalid and the keyboard moved to the first one (UX-27); closing a filled
 * form by Esc or a click outside asks first (UX-28).
 */
export function GrantLoginDialog({
  specialist,
  open,
  onOpenChange,
  onGranted,
}: GrantLoginDialogProps) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [problems, setProblems] = useState<Problems>({})
  // What the server refused with (usually "that email already has a login"), about the whole request.
  const [refusal, setRefusal] = useState<string | null>(null)
  const { isSubmitting, submit } = useSubmitGuard()

  // Seed once per open — a refetch while the dialog is up must not wipe a
  // half-typed password, and a cancelled attempt must not leave one behind.
  useSeedOnOpen(open, specialist.id, () => {
    setEmail(specialist.contactEmail ?? '')
    setPassword('')
    setConfirmation('')
    setProblems({})
    setRefusal(null)
  })

  const isExternal = specialist.specialistType === 'external'

  // Changed from what the dialog opened with: the address, or anything typed for the password.
  const isDirty =
    email.trim() !== (specialist.contactEmail ?? '').trim() ||
    password !== '' ||
    confirmation !== ''

  const { guardedOnOpenChange, confirmOpen, confirmDiscard, cancelDiscard } = useFormDirtyGuard({
    open,
    isDirty,
    onClose: () => onOpenChange(false),
  })

  /** A box was edited: whatever was said against it goes (the password's takes its confirmation's). */
  function edited(field: ProblemField) {
    setRefusal(null)
    setProblems((p) => {
      const next = { ...p }
      delete next[field]
      if (field === 'password') delete next.confirmPassword
      return next
    })
  }

  function validate(): Problems {
    const found: Problems = {}
    if (!EMAIL_RE.test(email.trim())) found.email = 'Enter a valid email address.'
    // The one password rule (P1-16), told the sign-in e-mail, as the server checks it.
    const policy = checkPasswordPolicy(password, email.trim())
    if (!policy.ok) found.password = policy.error ?? 'Choose a different password.'
    const unconfirmed = confirmPasswordProblem(password, confirmation)
    if (unconfirmed) found.confirmPassword = unconfirmed
    return found
  }

  function handleGrant() {
    const found = validate()
    setProblems(found)
    setRefusal(null)
    const first = PROBLEM_ORDER.find((field) => found[field])
    if (first) {
      focusField(FIELD_ID[first])
      return Promise.resolve()
    }

    return submit(async () => {
      const res = await grantSpecialistLogin(specialist.id, { email: email.trim(), password })
      if (!res.success) {
        // Stay open and keep what was typed: the usual failure is an email that
        // already has a login, which the admin fixes by changing the email.
        setRefusal(res.error ?? 'Could not grant the login.')
        return
      }
      toast.success(`${specialist.name} can now sign in to the portal`)
      onOpenChange(false)
      onGranted()
    })
  }

  /** The attributes that tie a box to its problem. */
  const marked = (field: ProblemField, ...also: string[]) => ({
    'aria-invalid': problems[field] ? (true as const) : undefined,
    'aria-describedby': describedBy(...also, problems[field] && `${FIELD_ID[field]}-problem`),
    className: cn(problems[field] && 'border-destructive'),
  })

  return (
    <>
      <Dialog open={open} onOpenChange={guardedOnOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Grant portal login</DialogTitle>
            <DialogDescription>
              {isExternal
                ? `${specialist.name} is an external specialist. Granting a login makes them an internal specialist: they get a portal login with the Doctor role.`
                : `${specialist.name} has no login yet. This creates a portal login with the Doctor role.`}
            </DialogDescription>
          </DialogHeader>

          {/* noValidate: validation is ours, so a bad email and a short password
            read the same way instead of one getting a browser bubble. */}
          <form
            noValidate
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault()
              void handleGrant()
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="gl-email">Sign-in email</Label>
              <Input
                id="gl-email"
                type="email"
                autoComplete="off"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  edited('email')
                }}
                {...marked('email')}
              />
              <FieldProblem id="gl-email-problem">{problems.email}</FieldProblem>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="gl-password">Temporary password</Label>
              <PasswordInput
                id="gl-password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value)
                  edited('password')
                }}
                {...marked('password', 'gl-password-hint')}
              />
              <p id="gl-password-hint" className="text-xs text-muted-foreground">
                {PASSWORD_RULE_HINT}
              </p>
              <FieldProblem id="gl-password-problem">{problems.password}</FieldProblem>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="gl-password-confirm">Confirm password</Label>
              <PasswordInput
                id="gl-password-confirm"
                autoComplete="new-password"
                value={confirmation}
                onChange={(e) => {
                  setConfirmation(e.target.value)
                  edited('confirmPassword')
                }}
                {...marked('confirmPassword')}
              />
              <FieldProblem id="gl-password-confirm-problem">
                {problems.confirmPassword}
              </FieldProblem>
            </div>

            <div className="space-y-1 text-xs text-muted-foreground">
              <p>{FIRST_SIGN_IN_SENTENCE}</p>
              <p>{handOverSentence(portalAddress())}</p>
            </div>

            {refusal && (
              <p role="alert" className="text-sm text-destructive-text">
                {refusal}
              </p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => guardedOnOpenChange(false)}
                disabled={isSubmitting}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Grant login
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDiscardDialog
        open={confirmOpen}
        onConfirm={confirmDiscard}
        onCancel={cancelDiscard}
      />
    </>
  )
}
