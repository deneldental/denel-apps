import { Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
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
  REGISTRATION_NUMBER_HINT,
  TIN_HINT,
  WITHHOLDING_HINT,
} from '@/features/specialists/specialist-form-copy'
import { listSpecialtyOptions, type Specialist, updateSpecialist } from '@/lib/actions/specialists'
import { useApiQuery } from '@/lib/query'
import { cn } from '@/lib/utils'
import { Button } from '@/shared/components/ui/button'
import { Input } from '@/shared/components/ui/input'
import { Label } from '@/shared/components/ui/label'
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

const UNSET = '__unset__'

type Form = {
  name: string
  specialty: string
  contactEmail: string
  contactPhone: string
  tin: string
  registrationNumber: string
  defaultCommissionRate: string
  withholdingTaxRate: string
}

/** The boxes a problem can be about, in the order they are on the page: focus goes to the first. */
type ProblemField = 'name' | 'contactEmail' | 'defaultCommissionRate' | 'withholdingTaxRate'
const PROBLEM_ORDER: readonly ProblemField[] = [
  'name',
  'contactEmail',
  'defaultCommissionRate',
  'withholdingTaxRate',
]
const FIELD_ID: Record<ProblemField, string> = {
  name: 'ed-name',
  contactEmail: 'ed-email',
  defaultCommissionRate: 'ed-commission',
  withholdingTaxRate: 'ed-wht',
}
type Problems = Partial<Record<ProblemField, string>>

function toForm(s: Specialist): Form {
  return {
    name: s.name ?? '',
    specialty: s.specialty ?? UNSET,
    contactEmail: s.contactEmail ?? '',
    contactPhone: s.contactPhone ?? '',
    tin: s.tin ?? '',
    registrationNumber: s.registrationNumber ?? '',
    defaultCommissionRate: String(s.defaultCommissionRate ?? 0),
    withholdingTaxRate: String(s.withholdingTaxRate ?? 0),
  }
}

/**
 * Edit a specialist's profile and commission terms.
 *
 * Covers exactly what PATCH /api/specialists/:id accepts. Deliberately NOT here:
 *
 *   • the login — a specialist's user account, role and scopes are managed in
 *     Access Management, so this sheet can't quietly change who can sign in;
 *   • active/inactive — deactivating is a separate, consequential action;
 *   • the type — internal vs external isn't a label: becoming internal means a
 *     login, which only "Grant portal login" creates;
 *   • payout account details — a structured blob with its own editor.
 *
 * Commission and withholding are percentages; the backend rejects anything
 * outside 0–100 (a 150% rate would accrue more commission than the invoice line
 * is worth), and the same bound is checked here so the error arrives before the
 * round-trip. The commission rate follows Add specialist's rule (OQ-6a): an
 * emptied box is refused rather than saved as 0%, and 0 must be typed. The box
 * starts with the stored rate, so an unrelated edit never meets that rule.
 *
 * A problem with a box is written under it, announced, with the box marked invalid and the keyboard
 * moved to the first one — not a toast in the corner (UX-27).
 */
export function EditSpecialistSheet({
  specialist,
  open,
  onOpenChange,
  onSaved,
}: {
  specialist: Specialist
  open: boolean
  onOpenChange: (v: boolean) => void
  onSaved: () => void
}) {
  const [form, setForm] = useState<Form>(() => toForm(specialist))
  const [saving, setSaving] = useState(false)
  const [problems, setProblems] = useState<Problems>({})
  // What the server refused with, which is about the whole request rather than one box.
  const [refusal, setRefusal] = useState<string | null>(null)

  // Re-seed whenever the sheet opens, so a cancelled edit never leaks into the
  // next one and a record refreshed underneath us shows current values.
  useEffect(() => {
    if (open) {
      setForm(toForm(specialist))
      setProblems({})
      setRefusal(null)
    }
  }, [open, specialist])

  /** Change a box; whatever was said against it goes. */
  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setForm((f) => ({ ...f, [k]: v }))
    setRefusal(null)
    if (k in FIELD_ID) {
      setProblems((p) => {
        const next = { ...p }
        delete next[k as ProblemField]
        return next
      })
    }
  }

  // A specialist with a login signs in with one address, and this screen cannot change it: the
  // field shows that address as it is rather than offering an edit that would leave the login
  // untouched (F48). The server refuses a different one too.
  const hasLogin = !!specialist.userId
  const signInEmail = specialist.signInEmail ?? specialist.contactEmail ?? ''

  // No shared query-key group exists for the specialties lookup — local
  // literal, module-scoped.
  const { data: specialties = [] } = useApiQuery(
    ['lookups', 'specialties'] as const,
    () => listSpecialtyOptions(),
    { enabled: open }
  )

  function validate(): Problems {
    const found: Problems = {}
    if (!form.name.trim()) found.name = 'Name is required.'
    if (!hasLogin && form.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.contactEmail)) {
      found.contactEmail = 'That email address looks invalid.'
    }
    if (form.defaultCommissionRate.trim() === '') {
      found.defaultCommissionRate = COMMISSION_RATE_REQUIRED
    }
    for (const [field, label, v] of [
      ['defaultCommissionRate', 'Commission rate', form.defaultCommissionRate],
      ['withholdingTaxRate', 'Withholding tax rate', form.withholdingTaxRate],
    ] as const) {
      if (found[field]) continue
      const n = Number(v === '' ? 0 : v)
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        found[field] = `${label} must be between 0 and 100.`
      }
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
    const res = await updateSpecialist(specialist.id, {
      name: form.name.trim(),
      specialty: form.specialty === UNSET ? null : form.specialty,
      // Not sent for someone with a login: it follows the address they sign in with.
      ...(hasLogin ? {} : { contactEmail: form.contactEmail.trim() || null }),
      contactPhone: form.contactPhone.trim() || null,
      tin: form.tin.trim() || null,
      // An emptied box clears the number: null, which the server stores as "not entered yet".
      registrationNumber: form.registrationNumber.trim() || null,
      // Never blank here: validate() refuses a blank rate rather than saving it as 0%.
      defaultCommissionRate: Number(form.defaultCommissionRate.trim()),
      withholdingTaxRate: form.withholdingTaxRate === '' ? 0 : Number(form.withholdingTaxRate),
    })
    setSaving(false)

    if (res.error) {
      // Written on the page, with what was typed still in the boxes, so it can be fixed and sent again.
      setRefusal(res.error)
      return
    }
    toast.success('Specialist updated')
    onOpenChange(false)
    onSaved()
  }

  /** The attributes that tie a box to its problem. */
  const marked = (field: ProblemField, ...also: string[]) => ({
    'aria-invalid': problems[field] ? (true as const) : undefined,
    'aria-describedby': describedBy(...also, problems[field] && `${FIELD_ID[field]}-problem`),
    className: cn(problems[field] && 'border-destructive'),
  })

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>Edit specialist</SheetTitle>
          <SheetDescription>
            Profile and commission terms. Sign-in access is managed in Access Management.
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-col gap-5 py-6">
          <div className="space-y-1.5">
            <Label htmlFor="ed-name">
              Full name <span className="text-destructive-text">*</span>
            </Label>
            <Input
              id="ed-name"
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              {...marked('name')}
            />
            <FieldProblem id="ed-name-problem">{problems.name}</FieldProblem>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ed-specialty">Specialisation</Label>
            <Select value={form.specialty} onValueChange={(v) => set('specialty', v)}>
              <SelectTrigger id="ed-specialty">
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

          <div className="space-y-1.5">
            <Label>Type</Label>
            <p className="text-sm" data-testid="specialist-type">
              {specialist.specialistType === 'internal'
                ? 'Internal — works for the clinic'
                : 'External — visiting provider'}
            </p>
            <p className="text-xs text-muted-foreground">
              {specialist.specialistType === 'internal'
                ? 'The type is fixed once set.'
                : 'To give an external specialist a portal login, use "Grant portal login" on the Access tab. That is what makes them internal.'}
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ed-email">{hasLogin ? 'Sign-in email' : 'Email'}</Label>
              {hasLogin ? (
                <>
                  <Input id="ed-email" type="email" value={signInEmail} readOnly disabled />
                  <p className="text-xs text-muted-foreground">
                    This is the address they sign in with. It can't be changed from here.
                  </p>
                </>
              ) : (
                <>
                  <Input
                    id="ed-email"
                    type="email"
                    value={form.contactEmail}
                    onChange={(e) => set('contactEmail', e.target.value)}
                    {...marked('contactEmail')}
                  />
                  <FieldProblem id="ed-email-problem">{problems.contactEmail}</FieldProblem>
                </>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ed-phone">Phone</Label>
              <Input
                id="ed-phone"
                value={form.contactPhone}
                onChange={(e) => set('contactPhone', e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ed-registration">Registration number</Label>
            <Input
              id="ed-registration"
              aria-describedby="ed-registration-hint"
              maxLength={60}
              value={form.registrationNumber}
              onChange={(e) => set('registrationNumber', e.target.value)}
              className="sm:max-w-72"
            />
            <p id="ed-registration-hint" className="text-xs text-muted-foreground">
              {REGISTRATION_NUMBER_HINT}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ed-commission">
              Commission % <span className="text-destructive-text">*</span>
            </Label>
            <Input
              id="ed-commission"
              inputMode="decimal"
              required
              value={form.defaultCommissionRate}
              onChange={(e) => set('defaultCommissionRate', e.target.value)}
              {...marked('defaultCommissionRate', 'ed-commission-hint')}
              className={cn('sm:max-w-40', problems.defaultCommissionRate && 'border-destructive')}
            />
            <p id="ed-commission-hint" className="text-xs text-muted-foreground">
              {COMMISSION_RATE_HINT}
            </p>
            <FieldProblem id="ed-commission-problem">{problems.defaultCommissionRate}</FieldProblem>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ed-wht">Withholding %</Label>
              <Input
                id="ed-wht"
                inputMode="decimal"
                value={form.withholdingTaxRate}
                onChange={(e) => set('withholdingTaxRate', e.target.value)}
                {...marked('withholdingTaxRate', 'ed-wht-hint')}
              />
              <p id="ed-wht-hint" className="text-xs text-muted-foreground">
                {WITHHOLDING_HINT}
              </p>
              <FieldProblem id="ed-wht-problem">{problems.withholdingTaxRate}</FieldProblem>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ed-tin">TIN</Label>
              <Input
                id="ed-tin"
                aria-describedby="ed-tin-hint"
                value={form.tin}
                onChange={(e) => set('tin', e.target.value)}
              />
              <p id="ed-tin-hint" className="text-xs text-muted-foreground">
                {TIN_HINT}
              </p>
            </div>
          </div>
        </div>

        {refusal && (
          <p role="alert" className="pb-2 text-sm text-destructive-text">
            {refusal}
          </p>
        )}

        <SheetFooter className="mt-auto gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save changes
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
