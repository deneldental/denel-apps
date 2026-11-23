import { listSpecialtyOptions } from '@/lib/actions/specialists'
import { useApiQuery } from '@/lib/query'

type SpecialtyOption = { name: string; displayName?: string | null }

/**
 * The name a screen shows for a specialist's specialty.
 *
 * `specialists.specialty` holds the lookup's key (`general_dentistry`), not the name people read.
 * The option's display name wins; the lookup lists ACTIVE rows only, so a specialty that was
 * retired after someone was given it falls back to its key made readable ("Oral Surgery").
 * `null` when there is no specialty.
 */
export function specialtyLabel(
  code: string | null | undefined,
  options: SpecialtyOption[]
): string | null {
  const key = code?.trim()
  if (!key) return null
  const displayName = options.find((option) => option.name === key)?.displayName?.trim()
  if (displayName) return displayName
  return key
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/**
 * `specialtyLabel` with the clinic's specialty lookup loaded. Shares its query key with the
 * Add and Edit specialist sheets, so a screen showing the label and one of those sheets cost
 * one request between them. Until the lookup arrives (or if the reader may not have it) the
 * label is the readable fallback.
 *
 * Only for screens whose reader may read the lookup (`specialists`, `staff` or `settings`
 * access). The kiosk, which has no portal session, uses `specialtyLabel(code, [])`.
 */
export function useSpecialtyLabel(): (code: string | null | undefined) => string | null {
  const { data: options = [] } = useApiQuery(['lookups', 'specialties'], listSpecialtyOptions)
  return (code) => specialtyLabel(code, options)
}
