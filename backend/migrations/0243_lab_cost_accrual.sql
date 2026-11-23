-- Task 8.7 of the production walk's fix round (P2-36): the lab's cost is booked when the case is ordered.
--
-- Ordering a lab case invoiced the patient (DR 1200 / CR 4170) and booked nothing for what the lab
-- charges the clinic. That cost reached the books only when someone cleared it on the daily report
-- (an `expenses` row, then DR 5210 Lab Fees / CR cash), and the report refused to be submitted while a
-- case whose cost was due was still uncleared. The owner's answer: the cost is recorded on order, so no
-- report waits for it. It is now accrued as a liability when the case is ordered and settled when the
-- lab is paid:
--
--   ordered   DR the account the `lab_work` expense category is mapped to (5210 Lab Fees unless an
--             administrator re-maps it) / CR 2150 Lab Fees Payable, for the case's lab cost
--   edited    a delta entry for the difference when the units or the cost change; the whole amount
--             back when the case is cancelled and nothing was paid
--   paid      DR 2150 / CR cash, mobile money or bank, when the lab bill is cleared on the daily report
--
-- 2150 is not 2000 Accounts Payable: that is a control account (a supplier on every line, reconciled
-- to the supplier balances) and a lab vendor is not a supplier row.
--
-- What this migration adds:
--
--   lab_cases."costBookedAt"       when the cost was booked. NULL = not booked: every case there is
--                                  today, and any case whose booking failed at order (its next edit
--                                  books it).
--   lab_cases."costBookedAmount"   the net amount booked so far, in pesewas: the order's entry plus
--                                  every adjustment, minus any reversal. 0 = nothing booked.
--   accounts 2150 Lab Fees Payable a liability (Current), not a control account, credit-normal. Made
--                                  here so the chart has it before the first case needs it.
--   journal_entries_source_check   widened with 'lab_case_cost', the source type of the order-time
--                                  entry and of its delta entries.
--
-- Existing data. Nothing is back-filled and no row changes: every lab case there is holds NULL and 0.
-- A case already cleared the old way (its `externalExpenseId` is set) is never booked, because its
-- cost is already an expense; the others are booked when they are cleared or next edited.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS; the account is inserted ON CONFLICT (code) DO NOTHING (a 2150
-- somebody already made is left as it is); the check is dropped IF EXISTS and added again with a list
-- that holds every source type of the old one, so every row there passes it.
--
-- Deploy. This runs BEFORE the new container starts, while the old one serves. It is additive: the old
-- image never reads the two columns, never writes 'lab_case_cost', and inserts a lab case without them
-- (NULL and the default 0). A column with a constant default rewrites no rows. Replacing the check takes
-- a lock on journal_entries and reads the table once (a clinic's journal is small), as 0139 and 0147
-- did before it. The statements of a migration share one transaction, which holds the lock until it
-- commits, so splitting the add into NOT VALID and VALIDATE CONSTRAINT would not shorten it. The
-- runner's lock timeout (15 s) aborts the run cleanly, nothing recorded, if a long transaction holds
-- the table (a database backup's pg_dump: do not deploy while one runs). The journal_entries
-- statements come last, so the table every posting writes to is locked for the shortest time. None of
-- the three tables is one Better Auth reads.
--
-- Never roll the image back below this release once a lab cost has been booked: the old code would
-- clear the same case again (DR 5210 / CR cash) and leave 2150 standing.
ALTER TABLE "lab_cases"
  ADD COLUMN IF NOT EXISTS "costBookedAt" timestamp,
  ADD COLUMN IF NOT EXISTS "costBookedAmount" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
INSERT INTO "accounts" ("code", "name", "type", "subtype", "is_control", "control_party_type", "normal_balance", "is_active")
VALUES (
  '2150',
  'Lab Fees Payable',
  'liability',
  'Current',
  false,
  NULL,
  'credit',
  true
)
ON CONFLICT (code) DO NOTHING;
--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT IF EXISTS "journal_entries_source_check";
--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_source_check" CHECK (
  source_doc_type = ANY (ARRAY[
    'invoice'::text,
    'payment'::text,
    'credit_note'::text,
    'refund'::text,
    'bill'::text,
    'specialist_payout'::text,
    'write_off'::text,
    'manual'::text,
    'reversal'::text,
    'depreciation'::text,
    'period_close'::text,
    'retail_sale'::text,
    'payroll'::text,
    'payroll_disbursement'::text,
    'expense'::text,
    'insurance_claim'::text,
    'insurance_payment'::text,
    'insurance_shortfall'::text,
    'remittance'::text,
    'inventory_receipt'::text,
    'wht_certificate'::text,
    'cit_installment'::text,
    'asset_disposal'::text,
    'lab_case_cost'::text
  ])
);
