import { describeDoctorPortalAccess } from '@denel/rbac'
import { checkPasswordPolicy, PASSWORD_RULE_HINT } from '@denel/utils'
import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import {
  COMMISSION_RATE_HINT,
  COMMISSION_RATE_REQUIRED,
} from '@/features/specialists/commission-rate-copy'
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
  TIN_HINT,
  WITHHOLDING_HINT,
} from '@/features/specialists/specialist-form-copy'
import { createSpecialist, listSpecialtyOptions } from '@/lib/actions/specialists'
import { cn } from '@/lib/utils'
import { ConfirmDiscardDialog } from '@/shared/components/confirm-discard-dialog'
import { Button } from '@/shared/components/ui/button'
import { Input } from '@/shared/components/ui/input'
import { Label } from '@/shared/components/ui/label'
import { PasswordInput } from '@/shared/components/ui/password-input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/shared/components/ui/sheet'
import { Switch } from '@/shared/components/ui/switch'
import { useFormDirtyGuard } from '@/shared/hooks/use-form-dirty-guard'

const UNSET = '__unset__'

type Form = {
  specialistType: 'internal' | 'external'
  name: string
  specialty: string
  contactEmail: string
  contactPhone: string
  tin: string
  defaultCommissionRate: string
  withholdingTaxRate: string
  createLogin: boolean
  password: string
  confirmPassword: string
}

const INITIAL: Form = {
  specialistType: 'internal',
  name: '',
  specialty: UNSET,
  contactEmail: '',
  contactPhone: '',
  tin: '',
  defaultCommissionRate: '',
  withholdingTaxRate: '',
  createLogin: false,
  password: '',
  confirmPassword: '',
}

/** The boxes a problem can be about, in the order they are on the page: focus goes to the first. */
type ProblemField =
  | 'name'
  | 'contactEmail'
  | 'defaultCommissionRate'
  | 'withholdingTaxRate'
  | 'password'
  | 'confirmPassword'

const PROBLEM_ORDER: readonly ProblemField[] = [
  'name',
  'contactEmail',
  'defaultCommissionRate',
  'withholdingTaxRate',
  'password',
  'confirmPassword',
]

const FIELD_ID: Record<ProblemField, string> = {
  name: 'sp-name',
  contactEmail: 'sp-email',
  defaultCommissionRate: 'sp-commission',
  withholdingTaxRate: 'sp-wht',
  password: 'sp-password',
  confirmPassword: 'sp-password-confirm',
}

type Problems = Partial<Record<ProblemField, string>>

/**
 * Create a doctor / specialist.
 *
 * This is the clinic's single intake path — doctor management moved here from
 * the HR app so there is one place doctors are created.
 *
 * A doctor created here is a CLINICAL PROVIDER, not an HR employee: the backend
 * writes a `specialists` row and, optionally, a login. It does not create a
 * staff employment record, so doctors carry no payroll, attendance or leave.
 * Every specialist, internal or external, is paid commission on the services
 * they perform, which is why the commission rate must be answered (OQ-6a): a
 * blank used to be saved as 0%, and the doctor silently earned nothing.
 *
 * The login is provisioned with the `doctor` role and PORTAL scope only. That
 * grants exactly what the Doctor role holds — `describeDoctorPortalAccess()`
 * lists it, and rbac-config.test.ts checks that list against the role's real
 * permissions (no payments, no staff or payroll access). Doctors hold no
 * Team-app scope, so there is deliberately no toggle for it here.
 *
 * The temporary password is one an administrator types FOR someone else, so it can be shown and has
 * to be typed twice, and the sheet says what to hand over (UX-12). A problem with a box is written
 * under it, announced, with the box marked invalid and the keyboard moved to the first one — not a
 * toast in the corner (UX-27). Closing a filled form by Esc or the overlay asks first (UX-28).
 */
export function AddSpecialistSheet({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  onCreated: () => void
}) {
  const [form, setForm] = useState<Form>(INITIAL)
  const [saving, setSaving] = useState(false)
  const [problems, setProblems] = useState<Problems>({})
  // What the server refused with, which is about the whole request rather than one box.
  const [refusal, setRefusal] = useState<string | null>(null)

  /** Change a box; whatever was said against it (and, for the password, its confirmation) goes. */
  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setForm((f) => ({ ...f, [k]: v }))
    setRefusal(null)
    if (k in FIELD_ID || k === 'createLogin') {
      setProblems((p) => {
        const next = { ...p }
        delete next[k as ProblemField]
        if (k === 'password') delete next.confirmPassword
        if (k === 'createLogin') {
          delete next.password
          delete next.confirmPassword
        }
        return next
      })
    }
  }

  const { data: specialties = [] } = useQuery({
    queryKey: ['lookups', 'specialties'],
    queryFn: async () => {
      const res = await listSpecialtyOptions()
      return res.data ?? []
    },
    enabled: open,
  })

  const isInternal = form.specialistType === 'internal'
  const isDirty = (Object.keys(INITIAL) as Array<keyof Form>).some((k) => form[k] !== INITIAL[k])

  function reset() {
    setForm(INITIAL)
    setProblems({})
    setRefusal(null)
  }

  const { guardedOnOpenChange, confirmOpen, confirmDiscard, cancelDiscard } = useFormDirtyGuard({
    open,
    isDirty,
    onClose: () => {
      reset()
      onOpenChange(false)
    },
  })

  function validate(): Problems {
    const found: Problems = {}
    if (!form.name.trim()) found.name = 'Name is required.'
    if (form.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.contactEmail)) {
      found.contactEmail = 'That email address looks invalid.'
    }
    if (isInternal && form.createLogin) {
      if (!form.contactEmail.trim()) {
        found.contactEmail = 'An email address is required to create a login.'
      }
      // The one password rule (P1-16), on exactly what is sent, told the login's e-mail.
      const policy = checkPasswordPolicy(form.password.trim(), form.contactEmail.trim())
      if (!policy.ok) found.password = policy.error ?? 'Choose a different password.'
      const confirmation = confirmPasswordProblem(form.password, form.confirmPassword)
      if (confirmation) found.confirmPassword = confirmation
    }
    if (form.defaultCommissionRate.trim() === '') {
      found.defaultCommissionRate = COMMISSION_RATE_REQUIRED
    }
    for (const [field, label, v] of [
      ['defaultCommissionRate', 'Commission rate', form.defaultCommissionRate],
      ['withholdingTaxRate', 'Withholding tax rate', form.withholdingTaxRate],
    ] as const) {
      if (v.trim() === '' || found[field]) continue
      const n = Number(v)
      if (!Number.isFinite(n) || n < 0 || n > 100)
        found[field] = `${label} must be between 0 and 100.`
    }
    return found
  }

  async function handleSave() {
    const found = validate()
    setProblems(found)
    setRefusal(null)
    const first = PROBLEM_ORDER.find((field) => found[field])
    if (first) {
      focusField(FIELD_ID[first])
      return
    }

    setSaving(true)
    const res = await createSpecialist({
      name: form.name.trim(),
      specialty: form.specialty === UNSET ? null : form.specialty,
      contactEmail: form.contactEmail.trim() || null,
      contactPhone: form.contactPhone.trim() || null,
      tin: form.tin.trim() || null,
      specialistType: form.specialistType,
      // Never blank here: validate() refuses a blank rate rather than saving it as 0%.
      defaultCommissionRate: Number(form.defaultCommissionRate.trim()),
      withholdingTaxRate: form.withholdingTaxRate === '' ? 0 : Number(form.withholdingTaxRate),
      // Login is internal-only: an external doctor is a billing record with no
      // sign-in, so the backend ignores a password on an external specialist.
      ...(isInternal && form.createLogin
        ? { password: form.password.trim(), portalAccess: true }
        : {}),
    })
    setSaving(false)

    if (res.error) {
      // Written on the page, with what was typed still in the boxes, so it can be fixed and sent again.
      setRefusal(res.error)
      return
    }
    toast.success(
      isInternal && form.createLogin
        ? `${form.name.trim()} created with a portal login`
        : `${form.name.trim()} created`
    )
    reset()
    onOpenChange(false)
    onCreated()
  }

  /** The attributes that tie a box to its problem. */
  const marked = (field: ProblemField, ...also: string[]) => ({
    'aria-invalid': problems[field] ? (true as const) : undefined,
    'aria-describedby': describedBy(...also, problems[field] && `${FIELD_ID[field]}-problem`),
    className: cn(problems[field] && 'border-destructive'),
  })

  return (
    <>
      <Sheet open={open} onOpenChange={guardedOnOpenChange}>
        <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>Add specialist</SheetTitle>
            <SheetDescription>
              Clinical providers patients book with. Internal specialists work for the clinic and
              can be given a portal login; external specialists are visiting providers. All
              specialists are paid commission on the services they perform.
            </SheetDescription>
          </SheetHeader>

          <div className="flex flex-col gap-5 py-6">
            <div className="space-y-1.5">
              <Label htmlFor="sp-type">Type</Label>
              <Select
                value={form.specialistType}
                onValueChange={(v) => set('specialistType', v as Form['specialistType'])}
              >
                <SelectTrigger id="sp-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="internal">Internal — works for the clinic</SelectItem>
                  <SelectItem value="external">External — visiting provider</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sp-name">
                Full name <span className="text-destructive-text">*</span>
              </Label>
              <Input
                id="sp-name"
                placeholder="e.g. Ama Mensah"
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
                {...marked('name')}
              />
              <FieldProblem id="sp-name-problem">{problems.name}</FieldProblem>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sp-specialty">Specialisation</Label>
              <Select value={form.specialty} onValueChange={(v) => set('specialty', v)}>
                <SelectTrigger id="sp-specialty">
                  <SelectValue placeholder="Select a specialisation" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={UNSET}>Not specified</SelectItem>
                  {specialties.map((s) => (
                    <SelectItem key={s.id} value={s.name}>
                      {s.displayName || s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="sp-email">Email</Label>
                <Input
                  id="sp-email"
                  type="email"
                  placeholder="name@example.com"
                  value={form.contactEmail}
                  onChange={(e) => set('contactEmail', e.target.value)}
                  {...marked('contactEmail')}
                />
                <FieldProblem id="sp-email-problem">{problems.contactEmail}</FieldProblem>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sp-phone">Phone</Label>
                <Input
                  id="sp-phone"
                  placeholder="024 123 4567"
                  value={form.contactPhone}
                  onChange={(e) => set('contactPhone', e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sp-commission">
                Commission % <span className="text-destructive-text">*</span>
              </Label>
              <Input
                id="sp-commission"
                inputMode="decimal"
                required
                value={form.defaultCommissionRate}
                onChange={(e) => set('defaultCommissionRate', e.target.value)}
                {...marked('defaultCommissionRate', 'sp-commission-hint')}
                className={cn(
                  'sm:max-w-40',
                  problems.defaultCommissionRate && 'border-destructive'
                )}
              />
              <p id="sp-commission-hint" className="text-xs text-muted-foreground">
                {COMMISSION_RATE_HINT}
              </p>
              <FieldProblem id="sp-commission-problem">
                {problems.defaultCommissionRate}
              </FieldProblem>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-1">
                <Label htmlFor="sp-wht">Withholding %</Label>
                <Input
                  id="sp-wht"
                  inputMode="decimal"
                  placeholder="0"
                  value={form.withholdingTaxRate}
                  onChange={(e) => set('withholdingTaxRate', e.target.value)}
                  {...marked('withholdingTaxRate', 'sp-wht-hint')}
                />
                <p id="sp-wht-hint" className="text-xs text-muted-foreground">
                  {WITHHOLDING_HINT}
                </p>
                <FieldProblem id="sp-wht-problem">{problems.withholdingTaxRate}</FieldProblem>
              </div>
              <div className="space-y-1.5 sm:col-span-1">
                <Label htmlFor="sp-tin">TIN</Label>
                <Input
                  id="sp-tin"
                  aria-describedby="sp-tin-hint"
                  value={form.tin}
                  onChange={(e) => set('tin', e.target.value)}
                />
                <p id="sp-tin-hint" className="text-xs text-muted-foreground">
                  {TIN_HINT}
                </p>
              </div>
            </div>

            {isInternal && (
              <div className="space-y-4 rounded-md border p-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-0.5">
                    <Label htmlFor="sp-login">Create a portal login</Label>
                    <p className="text-xs text-muted-foreground">{describeDoctorPortalAccess()}</p>
                  </div>
                  <Switch
                    id="sp-login"
                    checked={form.createLogin}
                    onCheckedChange={(v) => set('createLogin', v)}
                  />
                </div>

                {form.createLogin && (
                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <Label htmlFor="sp-password">Temporary password</Label>
                      <PasswordInput
                        id="sp-password"
                        autoComplete="new-password"
                        value={form.password}
                        onChange={(e) => set('password', e.target.value)}
                        {...marked('password', 'sp-password-hint')}
                      />
                      <p id="sp-password-hint" className="text-xs text-muted-foreground">
                        {PASSWORD_RULE_HINT}
                      </p>
                      <FieldProblem id="sp-password-problem">{problems.password}</FieldProblem>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="sp-password-confirm">Confirm password</Label>
                      <PasswordInput
                        id="sp-password-confirm"
                        autoComplete="new-password"
                        value={form.confirmPassword}
                        onChange={(e) => set('confirmPassword', e.target.value)}
                        {...marked('confirmPassword')}
                      />
                      <FieldProblem id="sp-password-confirm-problem">
                        {problems.confirmPassword}
                      </FieldProblem>
                    </div>

                    <div className="space-y-1 text-xs text-muted-foreground">
                      <p>
                        They sign in with {form.contactEmail.trim() || 'their email address'}.{' '}
                        {FIRST_SIGN_IN_SENTENCE}
                      </p>
                      <p>{handOverSentence(portalAddress())}</p>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {refusal && (
            <p role="alert" className="pb-2 text-sm text-destructive-text">
              {refusal}
            </p>
          )}

          <SheetFooter className="mt-auto gap-2">
            <Button variant="outline" onClick={() => guardedOnOpenChange(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={handleSave} disabled={saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Create specialist
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <ConfirmDiscardDialog
        open={confirmOpen}
        onConfirm={confirmDiscard}
        onCancel={cancelDiscard}
      />
    </>
  )
}
