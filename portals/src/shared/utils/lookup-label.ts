import { plainWords } from '@/shared/utils/plain-words'

/**
 * What a person reads for a stored lookup name (Task 8.22-D, P2-214): a payment method (`mobile_money`) or an
 * expense category (`lab_work`) is stored as its slug, and the Expenses list and the daily report printed it
 * as it was ("Lab_work", "mobile_money"). The clinic's own display name is used when one is configured
 * ("Mobile Money", "Communications (SMS / Email)"); a name with no row, or a row with no display name, is
 * written in plain words ("Bank wire"), never as the slug. The lookup is by name whatever the capitals, the
 * rule the server uses (`loadPaymentMethodLabels` + `paymentMethodLabel`, backend). `displayNames` maps a
 * row's lower-cased name to its display name.
 */
export function lookupLabel(
  value: string | null | undefined,
  displayNames: ReadonlyMap<string, string | null | undefined>
): string {
  const name = value?.trim()
  if (!name) return ''
  return displayNames.get(name.toLowerCase())?.trim() || plainWords(name)
}
