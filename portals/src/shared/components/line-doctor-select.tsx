import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select'

/** A doctor a service line can be given to: `specialistId` is the specialist's own id (what the server stores). */
export type LineDoctorOption = { specialistId: string; name: string }

/** The first choice of a line that has not been given a doctor of its own: the server uses the visit's. */
export const VISIT_DOCTOR_LABEL = 'Visit’s doctor'
export const NO_DOCTOR_LABEL = 'No doctor'
const UNLISTED_DOCTOR_LABEL = 'Current doctor (not in the list)'

const VISIT = '__visit'
const NONE = '__none'

interface LineDoctorSelectProps {
  /** What the control is called, for a screen reader and for the tests: "Doctor for Scaling". */
  label: string
  /**
   * The doctor of the line: `undefined` = the visit's doctor (only where `allowVisitDoctor`), `null` = no
   * doctor, a string = that specialist.
   */
  value: string | null | undefined
  onChange: (value: string | null | undefined) => void
  doctors: LineDoctorOption[]
  /**
   * Offer "Visit’s doctor" as the first choice. A line the server has already given a doctor (an estimate
   * being confirmed) has no such default to go back to, and does not offer it.
   */
  allowVisitDoctor?: boolean
  disabled?: boolean
}

/**
 * The doctor of one service line (Task 8.3). The SERVER decides the doctor and the commission rate; this
 * only lets reception give a line to another doctor, or to none. It never carries a rate.
 *
 * A doctor the line has that is no longer in the list (a specialist who has since been deactivated) is
 * still shown, as itself, rather than leaving the control blank.
 */
export function LineDoctorSelect({
  label,
  value,
  onChange,
  doctors,
  allowVisitDoctor = false,
  disabled,
}: LineDoctorSelectProps) {
  const listed = typeof value === 'string' && doctors.some((d) => d.specialistId === value)
  const selected = value === undefined ? VISIT : value === null ? NONE : value

  const shown =
    value === undefined
      ? VISIT_DOCTOR_LABEL
      : value === null
        ? NO_DOCTOR_LABEL
        : (doctors.find((d) => d.specialistId === value)?.name ?? UNLISTED_DOCTOR_LABEL)

  return (
    <Select
      value={selected}
      onValueChange={(next) => onChange(next === VISIT ? undefined : next === NONE ? null : next)}
      disabled={disabled}
    >
      <SelectTrigger className="h-8" aria-label={label}>
        <SelectValue>{shown}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {allowVisitDoctor && <SelectItem value={VISIT}>{VISIT_DOCTOR_LABEL}</SelectItem>}
        <SelectItem value={NONE}>{NO_DOCTOR_LABEL}</SelectItem>
        {typeof value === 'string' && !listed && (
          <SelectItem value={value}>{UNLISTED_DOCTOR_LABEL}</SelectItem>
        )}
        {doctors.map((d) => (
          <SelectItem key={d.specialistId} value={d.specialistId}>
            {d.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
