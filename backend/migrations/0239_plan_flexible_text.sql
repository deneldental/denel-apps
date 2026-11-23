-- The text a flexible payment plan is told (production walk, audit 3 of part 1: 3-11).
--
-- A flexible plan was texted from the fixed plan's text with its instalment details filled as
-- "flexible": "Payable in flexible installments of GHS {the whole total}" — each instalment the whole
-- plan. A flexible plan has no instalment, so it gets a text of its own, keyed `payment:plan_flexible`
-- (SMS_TEMPLATE_REGISTRY, @denel/utils), which CRM → SMS Templates lists and an administrator can edit.
--
-- The text is added only when no row with that key exists, active or not, edited or not: an
-- administrator's version is never touched, and a second run changes nothing. A sender uses the
-- registry's text when no row exists, so a system that has not run this yet already says the right
-- thing; the fixed plan's text (`payment_plan:created`) is not touched.
--
-- Deploy. This runs BEFORE the new container starts, while the old one serves. It only adds a row to
-- a small table; the lock timeout makes a lock it cannot get fail the migration after 5 seconds
-- (55P03, nothing changed, run it again) instead of queueing everything behind it. The old image
-- never reads this key, so the row is invisible to it.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
INSERT INTO "reminder_templates" ("name", "messageTemplate", "key")
SELECT 'Payment Plan — Created (flexible)', 'Dear {patientName}, a payment plan of GHS {total} has been set up for your treatment ({treatmentTypes}). You can pay in amounts that suit you until the full amount is cleared.', 'payment:plan_flexible'
WHERE NOT EXISTS (SELECT 1 FROM "reminder_templates" WHERE "key" = 'payment:plan_flexible');
