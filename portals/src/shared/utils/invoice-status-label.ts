import { plainWords } from '@/shared/utils/plain-words'

/**
 * What a person reads for an invoice's `status` (Task 8.22-D, P2-213): the Outstanding Invoices tab wrote
 * `partially_paid` as "Partially_paid", the stored word under a `capitalize` class. One map names every
 * status an invoice can have; a status it does not know (an older spelling) is shown as a plain sentence
 * (underscores turned into spaces), never the raw slug.
 */
// A Map, not an object: `constructor` and `toString` are properties of every object, and not statuses.
const INVOICE_STATUS_LABEL = new Map([
  ['draft', 'Draft'],
  ['issued', 'Issued'],
  ['partially_paid', 'Partially paid'],
  ['paid', 'Paid'],
  ['void', 'Void'],
  ['written_off', 'Written off'],
])

export function invoiceStatusLabel(status: string | null | undefined): string {
  const word = status?.trim()
  if (!word) return '—'
  return INVOICE_STATUS_LABEL.get(word.toLowerCase()) ?? plainWords(word)
}
