import { Info, Plus, Trash2, UserRound } from 'lucide-react'
import { useEffect, useId, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  getServiceDoctors,
  type ServiceDoctorLink,
  setServiceDoctors,
} from '@/lib/actions/services'
import { listSpecialists, type Specialist } from '@/lib/actions/specialists'
import { useApiMutation, useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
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
import { Skeleton } from '@/shared/components/ui/skeleton'
import { Switch } from '@/shared/components/ui/switch'

interface Props {
  serviceId: string
  isAdmin: boolean
  onDirtyChange?: (dirty: boolean) => void
}

interface Row {
  doctorId: string
  /** What the rate box holds. Blank = use the doctor's default commission rate. */
  rateText: string
  noCommission: boolean
}

/**
 * The rate a row saves: null for a blank box (the doctor's default rate), or undefined when the box
 * holds something that is not a rate. The link stores a whole number from 0 to 100.
 */
function rowRate(row: Row): number | null | undefined {
  const text = row.rateText.trim()
  if (text === '') return null
  if (/^\d+$/.test(text) && Number(text) <= 100) return Number(text)
  // A rate hidden behind "No commission" is not shown, so it cannot hold up the save.
  return row.noCommission ? null : undefined
}

/**
 * Step 3 of a service: which doctors perform it, and what commission they earn on it.
 *
 * Every doctor earns commission on the services they perform; whether they work for the clinic
 * (internal) or visit (external) makes no difference here, so every row has the same controls: a
 * rate box (blank = the doctor's default rate, shown as its placeholder) and a "No commission" switch.
 */
export function ServiceDoctorsSection({ serviceId, isAdmin, onDirtyChange }: Props) {
  const uid = useId()
  const [initial, setInitial] = useState<
    Map<string, { commissionRate: number | null; noCommission: boolean }>
  >(new Map())
  const [rows, setRows] = useState<Row[]>([])

  const specialistsQuery = useApiQuery<Specialist[]>(queryKeys.specialists.list(), () =>
    listSpecialists()
  )
  const specialists = specialistsQuery.data ?? []

  const DOCTORS_KEY = queryKeys.services.doctors(serviceId)
  const doctorsQuery = useApiQuery<ServiceDoctorLink[]>(DOCTORS_KEY, () =>
    getServiceDoctors(serviceId)
  )
  const loading = specialistsQuery.isLoading || doctorsQuery.isLoading
  // Only a read that never succeeded: a failed background refresh keeps the data already shown.
  const failed =
    (specialistsQuery.isError && !specialistsQuery.data) ||
    (doctorsQuery.isError && !doctorsQuery.data)

  // Re-seed the draft rows + dirty-comparison baseline whenever the server
  // links actually change — initial load, or after a successful save's refetch.
  useEffect(() => {
    if (!doctorsQuery.data) return
    const linked = doctorsQuery.data
    const initialMap = new Map(
      linked.map((l) => [
        l.doctorId,
        { commissionRate: l.commissionRate, noCommission: l.noCommission },
      ])
    )
    setInitial(initialMap)
    setRows(
      linked.map((l) => ({
        doctorId: l.doctorId,
        rateText: l.commissionRate == null ? '' : String(l.commissionRate),
        noCommission: l.noCommission,
      }))
    )
  }, [doctorsQuery.data])

  const saveMutation = useApiMutation(
    (links: Array<{ doctorId: string; commissionRate: number | null; noCommission: boolean }>) =>
      setServiceDoctors(serviceId, links),
    { invalidates: [DOCTORS_KEY] }
  )
  const saving = saveMutation.isPending

  const dirty = useMemo(() => {
    if (rows.length !== initial.size) return true
    for (const r of rows) {
      const prev = initial.get(r.doctorId)
      if (!prev) return true
      if (prev.commissionRate !== rowRate(r) || prev.noCommission !== r.noCommission) {
        return true
      }
    }
    return false
  }, [rows, initial])

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  const specialistById = useMemo(() => {
    const m = new Map<string, Specialist>()
    for (const s of specialists) m.set(s.id, s)
    return m
  }, [specialists])

  // A linked doctor who is no longer active is missing from the specialists list; the link itself
  // still carries their name and default rate.
  const linkById = useMemo(
    () => new Map((doctorsQuery.data ?? []).map((l) => [l.doctorId, l])),
    [doctorsQuery.data]
  )
  function doctorOf(
    id: string
  ): { id: string; name: string; defaultCommissionRate: number } | null {
    const s = specialistById.get(id)
    if (s) return { id: s.id, name: s.name, defaultCommissionRate: s.defaultCommissionRate }
    const l = linkById.get(id)
    return l ? { id, name: l.doctorName, defaultCommissionRate: l.defaultCommissionRate } : null
  }

  const availableSpecialists = useMemo(() => {
    const used = new Set(rows.map((r) => r.doctorId))
    return specialists.filter((s) => !used.has(s.id))
  }, [specialists, rows])

  const invalidRow = rows.find((r) => rowRate(r) === undefined)
  const invalidDoctor = invalidRow ? doctorOf(invalidRow.doctorId) : null
  const problem = invalidRow
    ? `Commission % for ${invalidDoctor?.name ?? 'a doctor'} must be a whole number from 0 to 100, or blank for their default rate (${invalidDoctor?.defaultCommissionRate ?? 0}%).`
    : ''

  function handleAdd() {
    if (availableSpecialists.length === 0) {
      toast.info('All active doctors are already linked.')
      return
    }
    setRows((prev) => [
      ...prev,
      { doctorId: availableSpecialists[0].id, rateText: '', noCommission: false },
    ])
  }

  function handleRemove(idx: number) {
    setRows((prev) => prev.filter((_, i) => i !== idx))
  }

  function handleChangeDoctor(idx: number, doctorId: string) {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, doctorId } : r)))
  }

  function handleChangeRate(idx: number, rateText: string) {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, rateText } : r)))
  }

  function handleToggleNoCommission(idx: number, next: boolean) {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, noCommission: next } : r)))
  }

  async function handleSave() {
    if (!isAdmin) {
      toast.error('Only admins can change doctor links.')
      return
    }
    if (invalidRow) return
    try {
      await saveMutation.mutateAsync(
        rows.map((r) => ({
          doctorId: r.doctorId,
          commissionRate: rowRate(r) ?? null,
          noCommission: r.noCommission,
        }))
      )
      toast.success(`Doctor links saved (${rows.length}).`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save doctor links')
    }
  }

  if (loading) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    )
  }

  // Saving replaces the whole set, so an editor built on a failed read would delete every link the
  // service has. Offer a retry instead.
  if (failed) {
    return (
      <div className="space-y-3 rounded-md border border-dashed p-4 text-sm">
        <p>Could not load the doctors for this service, so they cannot be changed right now.</p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void specialistsQuery.refetch()
            void doctorsQuery.refetch()
          }}
        >
          Try again
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <UserRound className="h-4 w-4" />
          Doctors & commission
        </h3>
        <Button
          variant="outline"
          size="sm"
          onClick={handleAdd}
          disabled={!isAdmin || availableSpecialists.length === 0}
        >
          <Plus className="mr-1.5 h-3.5 w-3.5" />
          Add doctor
        </Button>
      </div>

      <p className="text-xs text-muted-foreground flex items-start gap-1.5">
        <Info className="h-3 w-3 mt-[2px] shrink-0" />
        Every doctor earns commission on the services they perform. Leave the rate blank to use the
        doctor's default rate, or enter a different rate for this service. Turn on “No commission”
        to waive it on this service.
      </p>

      {!isAdmin && (
        <p className="text-xs text-muted-foreground">
          Only an administrator can change which doctors perform this service and what they earn on
          it.
        </p>
      )}
      {isAdmin &&
        rows.length > 0 &&
        specialists.length > 0 &&
        availableSpecialists.length === 0 && (
          <p className="text-xs text-muted-foreground">
            Every active doctor is already linked to this service.
          </p>
        )}

      {rows.length === 0 ? (
        <div className="rounded-md border border-dashed py-6 text-center text-sm text-muted-foreground">
          {specialists.length === 0
            ? 'No doctors yet. Add one on the Specialists page first.'
            : isAdmin
              ? 'No doctors linked yet. Use “Add doctor” to choose who performs this service.'
              : 'No doctors linked yet.'}
        </div>
      ) : (
        <ul className="space-y-2">
          {rows.map((row, idx) => {
            const doctor = doctorOf(row.doctorId)
            const name = doctor?.name ?? 'This doctor'
            const fallback = doctor?.defaultCommissionRate ?? 0
            const rate = rowRate(row)
            const invalid = rate === undefined
            const rateDisabled = !isAdmin || row.noCommission
            const showUnit = !row.noCommission && row.rateText !== ''
            const ids = {
              doctor: `${uid}-doctor-${idx}`,
              rate: `${uid}-rate-${idx}`,
              none: `${uid}-none-${idx}`,
              hint: `${uid}-hint-${idx}`,
            }
            const hint = row.noCommission
              ? `${name} earns no commission on this service. Turn off “No commission” to set a rate.`
              : invalid
                ? 'Whole numbers from 0 to 100 only.'
                : rate === null
                  ? fallback > 0
                    ? `Blank: ${name} earns their default rate, ${fallback}%.`
                    : `Blank: ${name} has no default rate, so they earn nothing on this service unless you enter a rate here.`
                  : rate === fallback
                    ? `${name} earns ${rate}% on this service, the same as their default.`
                    : `${name} earns ${rate}% on this service instead of their default ${fallback}%.`

            return (
              <li
                // A doctor appears once per service: the pickers offer only doctors not yet linked.
                key={row.doctorId}
                className="flex flex-wrap items-end gap-x-3 gap-y-1.5 rounded-md border p-2"
              >
                <div className="min-w-[12rem] flex-1 space-y-1">
                  <Label htmlFor={ids.doctor} className="text-xs font-normal text-muted-foreground">
                    Doctor
                  </Label>
                  <Select
                    value={row.doctorId}
                    onValueChange={(v) => handleChangeDoctor(idx, v)}
                    disabled={!isAdmin}
                  >
                    <SelectTrigger id={ids.doctor} className="h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {doctor && <SelectItem value={doctor.id}>{doctor.name}</SelectItem>}
                      {availableSpecialists.map((opt) => (
                        <SelectItem key={opt.id} value={opt.id}>
                          {opt.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="w-40 space-y-1">
                  <Label htmlFor={ids.rate} className="text-xs font-normal text-muted-foreground">
                    Commission %
                  </Label>
                  <div className="relative">
                    <Input
                      id={ids.rate}
                      type="number"
                      inputMode="numeric"
                      min="0"
                      max="100"
                      step="1"
                      placeholder={row.noCommission ? '0%' : `${fallback}% (default)`}
                      value={row.noCommission ? '' : row.rateText}
                      onChange={(e) => handleChangeRate(idx, e.target.value)}
                      disabled={rateDisabled}
                      aria-invalid={invalid}
                      aria-describedby={ids.hint}
                      className={cn(
                        'h-9',
                        showUnit && 'pr-7',
                        invalid && 'border-destructive focus-visible:ring-destructive'
                      )}
                    />
                    {showUnit && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground"
                      >
                        %
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex h-9 items-center gap-2">
                  <Switch
                    id={ids.none}
                    checked={row.noCommission}
                    onCheckedChange={(v) => handleToggleNoCommission(idx, v)}
                    disabled={!isAdmin}
                    aria-label="No commission"
                    aria-describedby={ids.hint}
                  />
                  <Label
                    htmlFor={ids.none}
                    className="whitespace-nowrap text-xs font-normal text-muted-foreground"
                  >
                    No commission
                  </Label>
                </div>

                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9"
                  onClick={() => handleRemove(idx)}
                  disabled={!isAdmin}
                  aria-label={`Remove ${name}`}
                >
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>

                <p
                  id={ids.hint}
                  className={cn(
                    'basis-full text-xs',
                    invalid ? 'text-destructive-text' : 'text-muted-foreground'
                  )}
                >
                  {hint}
                </p>
              </li>
            )
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
        {/* Always rendered, so a screen reader announces the problem when it appears. */}
        <p role="status" aria-live="polite" className="mr-auto text-xs text-destructive-text">
          {problem}
        </p>
        {isAdmin && (
          <Button
            size="sm"
            onClick={handleSave}
            disabled={!dirty || saving || !!invalidRow}
            variant={dirty ? 'default' : 'outline'}
          >
            {saving ? 'Saving…' : dirty ? 'Save doctor links' : 'Saved'}
          </Button>
        )}
      </div>
    </div>
  )
}
