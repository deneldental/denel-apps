-- A new system starts ready (production walk, Task 4.4: P1-09, P1-14, P1-12, P1-13).
--
-- Written for a fresh production database, where Receive Payment offers only Wallet credit and
-- Insurance (0213), no appointment type exists, no reminder is sent and the lab texts are signed
-- by the template's old clinic. It also runs on databases that already hold these rows (the walk's
-- local one), so every statement is a no-op where the row, or an equivalent one, exists, and a
-- text is rewritten only while it is still EXACTLY the text an older migration shipped: an
-- administrator's edit is never touched, and a second run changes nothing.
--
--   1. The four payment methods a desk takes, each on its account in the chart of accounts
--      (0032: 1000 Cash on Hand, 1010 Bank, 1020 Mobile Money, 1030 Card Processor). Names are the
--      lowercase slugs Settings makes (toLookupSlug). A method is skipped when one exists whose
--      name, written as a slug, is the same ("Mobile Money" is `mobile_money`), or when ANY method
--      already posts to its account: the account an administrator pinned (`hubtel_pos` on 1030),
--      or, for an older row with none, the one its canonical slug posts to (`momo` → 1020).
--   2. The five appointment types. A type is skipped when one exists whose name, or display name,
--      written as a slug is the same: an older screen's `follow-up` is `follow_up`.
--   3. The 24-hour reminder: a plain text, no confirmation link (owner, OQ-4a), keyed
--      `appointment:reminder`, and one default stage (every appointment type, 24 hours before)
--      added only when no default before-appointment stage exists at all: at any hour, on any
--      template, whether or not it is active (a second default stage would text every patient
--      twice — audit 2, L2-8).
--   4. The six lab texts signed with the clinic's name, `{clinicName}`, instead of "Framada
--      Dental": the keyed templates the lab notification sends (0169) and the per-status copies
--      (0165).
--   5. The patient texts 0173 shipped, with their placeholders spelled one way (`{Patientname}` →
--      `{patientName}`, …). The senders match placeholder names whatever their capitals, so no
--      message changes; the stored texts now match what CRM → SMS Templates lists.
--
-- Every new text is SMS_TEMPLATE_REGISTRY[key].defaultText (@denel/utils), the one place the
-- senders take their defaults from; tests/unit/seed-defaults-migration.test.ts compares them.
-- Deploy order. Sections 4 and 5 rewrite stored texts into a spelling only the Task 4.4 code fills
-- (`{clinicName}` in the lab texts; `{patientName}`, `{patientId}`, `{treatmentTypes}` … in the
-- rest — the older senders matched `{Patientname}`, `{PatientID}`, `{treatmenttypes}` exactly).
--   - Both deploys now migrate BEFORE the new image serves (production: migrate.mjs runs between
--     'docker compose pull' and 'up -d'; staging: the Render deploy waits for migrate-staging). The
--     image still serving during that moment (seconds in production, the build time on staging) is
--     the OLD one, and it would send the rewritten texts with their braces if a text went out then.
--   - Locally, restart the backend on the new code before migrating.
-- An image older than Task 4.4 cannot fill the 12 rewritten texts: roll forward, never back below
-- this release (or restore the old texts first). Nor can it fill the new default 24-hour stage of
-- section 3: its text uses {date} and {time}, which an older scheduler leaves in braces (it fills
-- {appointmentDate} and {appointmentTime}), and it records that send as done, so no corrected text
-- follows. A deploy whose health gate fails restores the previous .env only: the image stays new
-- and the migrations stay applied (deploy.yml tags every image with its commit as well as `latest`).

-- ── 1. Payment methods ──────────────────────────────────────────────────────
INSERT INTO "payment_methods" ("name", "displayName", "isActive", "glAccountCode")
SELECT v.n, v.d, true, v.g
FROM (VALUES
  ('cash', 'Cash', '1000'),
  ('mobile_money', 'Mobile Money', '1020'),
  ('card_pos', 'Card / POS', '1030'),
  ('bank_transfer', 'Bank Transfer', '1010')
) AS v (n, d, g)
WHERE NOT EXISTS (
  SELECT 1 FROM "payment_methods" p
  WHERE btrim(regexp_replace(lower(p."name"), '[^a-z0-9]+', '_', 'g'), '_') = v.n
     OR coalesce(
          p."glAccountCode",
          -- A row from before 0212 has no account of its own; the payment posting reads its
          -- canonical slug through METHOD_TO_CODE (lib/channel-accounts.ts) — the same map here.
          CASE btrim(regexp_replace(lower(p."name"), '[^a-z0-9]+', '_', 'g'), '_')
            WHEN 'cash' THEN '1000'
            WHEN 'card' THEN '1030'
            WHEN 'momo' THEN '1020'
            WHEN 'bank_transfer' THEN '1010'
            WHEN 'transfer' THEN '1010'
            WHEN 'cheque' THEN '1010'
            WHEN 'insurance' THEN '1210'
            WHEN 'wallet' THEN '2200'
          END
        ) = v.g
)
ON CONFLICT ("name") DO NOTHING;
--> statement-breakpoint

-- ── 2. Appointment types ────────────────────────────────────────────────────
INSERT INTO "appointment_types" ("name", "displayName", "colour", "isActive")
SELECT v.n, v.d, v.c, true
FROM (VALUES
  ('consultation', 'Consultation', '#3B82F6'),
  ('check_up', 'Check-up', '#22C55E'),
  ('treatment', 'Treatment', '#F59E0B'),
  ('follow_up', 'Follow-up', '#8B5CF6'),
  ('emergency', 'Emergency', '#EF4444')
) AS v (n, d, c)
WHERE NOT EXISTS (
  SELECT 1 FROM "appointment_types" t
  WHERE btrim(regexp_replace(lower(t."name"), '[^a-z0-9]+', '_', 'g'), '_') = v.n
     OR btrim(regexp_replace(lower(coalesce(t."displayName", t."name")), '[^a-z0-9]+', '_', 'g'), '_') = v.n
)
ON CONFLICT ("name") DO NOTHING;
--> statement-breakpoint

-- ── 3. The 24-hour reminder ─────────────────────────────────────────────────
INSERT INTO "reminder_templates" ("name", "messageTemplate", "key")
SELECT 'Appointment — Reminder', 'Hello {patientName}, this is a reminder of your dental appointment on {date} at {time}. Please call us if you need to reschedule.', 'appointment:reminder'
WHERE NOT EXISTS (SELECT 1 FROM "reminder_templates" WHERE "key" = 'appointment:reminder');
--> statement-breakpoint
-- appointmentTypeId NULL: the default every appointment type without its own stages falls back to.
-- Skipped when ANY default before-appointment stage exists (any hours, any template, active or not):
-- a second default stage texts every patient twice.
INSERT INTO "appointment_type_reminders" ("appointmentTypeId", "triggerType", "offsetHours", "templateId", "isActive")
SELECT NULL::uuid, 'before_appointment', 24, t."id", true
FROM "reminder_templates" t
WHERE t."key" = 'appointment:reminder'
  AND NOT EXISTS (
    SELECT 1 FROM "appointment_type_reminders" r
    WHERE r."appointmentTypeId" IS NULL
      AND r."triggerType" = 'before_appointment'
  );
--> statement-breakpoint

-- ── 4. The clinic's name in the six lab texts ───────────────────────────────
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {firstName}, your {service} has been sent to our dental lab. We will keep you updated as it progresses. - {clinicName}', "updatedAt" = now()
WHERE "key" = 'lab_status:sent' AND "messageTemplate" = 'Hi {firstName}, your {service} has been sent to our dental lab. We will keep you updated as it progresses. - Framada Dental';
--> statement-breakpoint
UPDATE "lab_case_statuses" SET "smsTemplate" = 'Hi {firstName}, your {service} has been sent to our dental lab. We will keep you updated as it progresses. - {clinicName}', "updatedAt" = now()
WHERE "name" = 'sent' AND "smsTemplate" = 'Hi {firstName}, your {service} has been sent to our dental lab. We will keep you updated as it progresses. - Framada Dental';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {firstName}, your {service} is now being made at the lab. - {clinicName}', "updatedAt" = now()
WHERE "key" = 'lab_status:in_progress' AND "messageTemplate" = 'Hi {firstName}, your {service} is now being made at the lab. - Framada Dental';
--> statement-breakpoint
UPDATE "lab_case_statuses" SET "smsTemplate" = 'Hi {firstName}, your {service} is now being made at the lab. - {clinicName}', "updatedAt" = now()
WHERE "name" = 'in_progress' AND "smsTemplate" = 'Hi {firstName}, your {service} is now being made at the lab. - Framada Dental';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {firstName}, your {service} is on its way back to the clinic. - {clinicName}', "updatedAt" = now()
WHERE "key" = 'lab_status:received' AND "messageTemplate" = 'Hi {firstName}, your {service} is on its way back to the clinic. - Framada Dental';
--> statement-breakpoint
UPDATE "lab_case_statuses" SET "smsTemplate" = 'Hi {firstName}, your {service} is on its way back to the clinic. - {clinicName}', "updatedAt" = now()
WHERE "name" = 'received' AND "smsTemplate" = 'Hi {firstName}, your {service} is on its way back to the clinic. - Framada Dental';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {firstName}, your {service} is ready. Please contact us to book your fitting appointment. - {clinicName}', "updatedAt" = now()
WHERE "key" = 'lab_status:ready_for_insertion' AND "messageTemplate" = 'Hi {firstName}, your {service} is ready. Please contact us to book your fitting appointment. - Framada Dental';
--> statement-breakpoint
UPDATE "lab_case_statuses" SET "smsTemplate" = 'Hi {firstName}, your {service} is ready. Please contact us to book your fitting appointment. - {clinicName}', "updatedAt" = now()
WHERE "name" = 'ready_for_insertion' AND "smsTemplate" = 'Hi {firstName}, your {service} is ready. Please contact us to book your fitting appointment. - Framada Dental';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {firstName}, there is a short delay on your {service}. New expected date: {expectedDate}. Apologies for the inconvenience. - {clinicName}', "updatedAt" = now()
WHERE "key" = 'lab_status:delayed' AND "messageTemplate" = 'Hi {firstName}, there is a short delay on your {service}. New expected date: {expectedDate}. Apologies for the inconvenience. - Framada Dental';
--> statement-breakpoint
UPDATE "lab_case_statuses" SET "smsTemplate" = 'Hi {firstName}, there is a short delay on your {service}. New expected date: {expectedDate}. Apologies for the inconvenience. - {clinicName}', "updatedAt" = now()
WHERE "name" = 'delayed' AND "smsTemplate" = 'Hi {firstName}, there is a short delay on your {service}. New expected date: {expectedDate}. Apologies for the inconvenience. - Framada Dental';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {firstName}, your {service} lab order has been cancelled. Please contact us if you have any questions. - {clinicName}', "updatedAt" = now()
WHERE "key" = 'lab_status:cancelled' AND "messageTemplate" = 'Hi {firstName}, your {service} lab order has been cancelled. Please contact us if you have any questions. - Framada Dental';
--> statement-breakpoint
UPDATE "lab_case_statuses" SET "smsTemplate" = 'Hi {firstName}, your {service} lab order has been cancelled. Please contact us if you have any questions. - {clinicName}', "updatedAt" = now()
WHERE "name" = 'cancelled' AND "smsTemplate" = 'Hi {firstName}, your {service} lab order has been cancelled. Please contact us if you have any questions. - Framada Dental';
--> statement-breakpoint

-- ── 5. One spelling for the shipped patient texts ───────────────────────────
UPDATE "reminder_templates" SET "messageTemplate" = 'Welcome to {clinicName}, {patientName}! Your Patient ID is {patientId}. We look forward to providing you with excellent dental care. Thank you!', "updatedAt" = now()
WHERE "key" = 'patient:welcome' AND "messageTemplate" = 'Welcome to {ClinicName}, {Patientname}! Your Patient ID is {PatientID}. We look forward to providing you with excellent dental care. Thank you!';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Dear {patientName}, your appointment has been scheduled for {date} at {time}. Please arrive 30 minutes before time', "updatedAt" = now()
WHERE "key" = 'appointment:scheduled' AND "messageTemplate" = 'Dear {Patientname}, your appointment has been scheduled for {date} at {time}. Please arrive 30 minutes before time';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {patientName}, reminder: appointment at {clinicName} on {date} at {time} with {doctor}. Confirm or cancel: {url}', "updatedAt" = now()
WHERE "key" = 'appointment:confirm_link' AND "messageTemplate" = 'Hi {name}, reminder: appointment at {ClinicName} on {date} at {time} with {doctor}. Confirm or cancel: {url}';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Dear {patientName}, thank you for your payment of GHS {amount} for {treatmentTypes}. Thank you!', "updatedAt" = now()
WHERE "key" = 'payment:confirmation' AND "messageTemplate" = 'Dear {Patientname}, thank you for your payment of GHS {amount} for {treatmenttypes}. Thank you!';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Dear {patientName}, thank you for your payment of GHS {amount} for {treatmentTypes}. Your current balance is GHS {balance}. Thank you!', "updatedAt" = now()
WHERE "key" = 'payment:with_balance' AND "messageTemplate" = 'Dear {Patientname}, thank you for your payment of GHS {amount} for {treatmenttypes}. Your current balance is GHS {balance}. Thank you!';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Dear {patientName}, a payment plan of GHS {total} has been set up for your treatment ({treatmentTypes}). Payable in {installments} installments of GHS {perInstallment}. Thank you for choosing {clinicName}.', "updatedAt" = now()
WHERE "key" = 'payment_plan:created' AND "messageTemplate" = 'Dear {Patientname}, a payment plan of GHS {total} has been set up for your treatment ({treatmenttypes}). Payable in {installments} installments of GHS {perInstallment}. Thank you for choosing {ClinicName}.';
