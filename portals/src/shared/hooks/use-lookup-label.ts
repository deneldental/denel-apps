import { useCallback, useMemo } from 'react'
import { useLookup } from '@/shared/hooks/use-lookup'
import { lookupLabel } from '@/shared/utils/lookup-label'

type LabelOptions = {
  /**
   * `false` waits: a screen with nothing to name yet (no expense rows) reads no lookup. Names are written in
   * plain words until the list has been read.
   */
  enabled?: boolean
}

/**
 * A function that writes a stored lookup name as the clinic's display name for it (Task 8.22-D, P2-214; the
 * rule is `lookupLabel`). It reads the same lookup list the pickers read (`useLookup(type)`), so it costs no
 * extra request and follows Settings when an administrator renames a method or a category. Until the list has
 * been read, and when it could not be, a name is written in plain words ("Mobile money"), never as the slug.
 */
export function useLookupLabel(
  type: string,
  options: LabelOptions = {}
): (value: string | null | undefined) => string {
  const { rows } = useLookup(type, { enabled: options.enabled })
  const displayNames = useMemo(
    () => new Map(rows.map((row) => [row.name.toLowerCase(), row.displayName] as const)),
    [rows]
  )
  return useCallback(
    (value: string | null | undefined) => lookupLabel(value, displayNames),
    [displayNames]
  )
}

/** A payment's (or an expense's) method as the Payment Methods lookup names it: the list `PaymentMethodSelect` reads. */
export function usePaymentMethodLabel(options: LabelOptions = {}) {
  return useLookupLabel('payment-methods', options)
}

/** An expense's category as the Expense Categories lookup names it: the list the expense forms' pickers read. */
export function useExpenseCategoryLabel(options: LabelOptions = {}) {
  return useLookupLabel('expense-categories', options)
}
