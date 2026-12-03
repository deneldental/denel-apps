/**
 * The invoice statuses that still owe money: ONE list for every reader of "outstanding" (Task 8.22-D fix round,
 * I-2).
 *
 * It spans the Phase-2 enum (`issued`, `partially_paid`) AND the legacy values still present on older rows
 * (`pending`, `partial`, `overdue`). It is an ALLOW-LIST on purpose: `draft` (a doctor's unconfirmed estimate:
 * nothing has posted to receivables, nobody owes it yet), `paid`, `void`, `written_off` and the legacy `waived`
 * are not in it, and a status added to the enum later is not outstanding until somebody decides it is. The old
 * Outstanding Invoices condition named what to leave OUT (`NOT IN ('paid', 'waived')`), so a void invoice and a
 * draft estimate passed it.
 *
 * The patient ledger and bio pane (`routes/patients.ts`), the patient statement (`routes/patient-statements.ts`),
 * the payment-confirmation text (`lib/payment-confirmation-sms.ts`) and the clinic ledger's Outstanding
 * Invoices list, its count and its summary (`routes/clinic-ledger.ts`) all read it, so they cannot drift.
 * `tests/unit/outstanding-statuses-one-list.test.ts` fails when another file writes its own copy.
 *
 * Frozen, so a caller cannot change what every other reader sees; spread it (`[...OUTSTANDING_INVOICE_STATUSES]`)
 * where an API wants a plain array.
 */
export const OUTSTANDING_INVOICE_STATUSES: readonly string[] = Object.freeze([
  'issued',
  'partially_paid',
  'pending',
  'partial',
  'overdue',
])
