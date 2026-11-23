import { appointmentTypeLabel } from '@denel/utils'
import { useCallback, useMemo } from 'react'
import { useLookup } from '@/shared/hooks/use-lookup'

/**
 * A visit's type as the clinic wrote it (Task 8.8, P2-07).
 *
 * `appointments.type` holds the type's NAME, its lowercase slug (`check_up`); the day's lists, the
 * details dialog's title and the alert toast printed it as it was ("Check_up"). The Appointment Types lookup
 * has the display name ("Check-up"); a type with no display name, or no row (a website booking stores a
 * service name, an old type was switched off), is its name made readable ("Check up"), never the slug.
 * It is the rule the server's texts use (`appointmentTypeLabel` in `@denel/utils`).
 *
 * `enabled: false` waits (a dialog that is not open reads nothing); the lookup is the one every other
 * appointment-type picker shares, so it costs no extra request and refreshes when Settings edits it.
 */
export function useAppointmentTypeLabel(
  options: { enabled?: boolean } = {}
): (type: string | null | undefined) => string {
  const { rows } = useLookup('appointment-types', { enabled: options.enabled })
  const displayNames = useMemo(
    () => new Map(rows.map((row) => [row.name.toLowerCase(), row.displayName] as const)),
    [rows]
  )
  return useCallback(
    (type: string | null | undefined) => appointmentTypeLabel(type, displayNames),
    [displayNames]
  )
}
