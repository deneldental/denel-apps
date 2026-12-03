/**
 * What an invoice's `status` means for collecting on it (Task 8.22-D fix round, I-2). The words a person reads
 * for a status are `invoiceStatusLabel` (`invoice-status-label.ts`); these are the yes/no questions screens ask.
 */

/**
 * An invoice that is no longer anyone's to collect on: the server never chooses one as a visit's invoice (the
 * day's list ranks them out), and a screen must not offer to collect on one if it ever arrives. (It was written in
 * `features/activity/components/shared.tsx`, which still re-exports it.)
 */
export const isClosedInvoiceStatus = (status: string | null | undefined) =>
  status === 'void' || status === 'written_off'

/**
 * An invoice that has not been issued: a doctor's unconfirmed estimate. Nothing is posted to receivables for it,
 * so nobody owes it yet and it is not outstanding (the backend's allow-list, `lib/outstanding-invoice-statuses.ts`,
 * leaves it out of every "outstanding" figure).
 */
export const isDraftInvoiceStatus = (status: string | null | undefined) => status === 'draft'
