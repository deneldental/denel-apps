import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query-keys'

/**
 * Every cache entry that draws a patient's money on their page: the ledger query (the Wallet and Outstanding
 * cards, the Invoices and Transactions tabs), the side pin's summary (Outstanding Balance and Payment Plans)
 * and the plan lists (the ledger's Payment Plans tab, the Payments page, the check-in card).
 *
 * An action that moves the patient's money (a plan created, a payment received, a refund) tells the query
 * client about all of them, so no card is left reading the figures from before it. `chargeRefreshKeys`
 * (`features/xrays`) does the same for a charged X-ray.
 */
export function patientMoneyKeys(patientId: string): QueryKey[] {
  return [
    queryKeys.patients.balance(patientId),
    queryKeys.patients.summary(patientId),
    queryKeys.paymentPlans.all,
  ]
}

/**
 * Marks every cache entry of the patient's money stale, and refetches the ones on screen. The promise settles
 * once those refetches have, for a caller that must show fresh figures before it goes on (a dialog that
 * closes after the ledger has reloaded); a caller with nothing to wait for may ignore it.
 */
export async function invalidatePatientMoney(
  queryClient: QueryClient,
  patientId: string
): Promise<void> {
  await Promise.all(
    patientMoneyKeys(patientId).map((queryKey) => queryClient.invalidateQueries({ queryKey }))
  )
}
