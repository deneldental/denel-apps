-- A child's text greets the guardian (production walk, Task 8.9: P2-25, P2-38).
--
-- A child has no phone of their own that the clinic texts: the number is the guardian's. Every text
-- still greeted the child by name — "Dear Kojo Mensah, your appointment has been scheduled" — on a
-- parent's phone, and a lab update, a payment confirmation or a plan said nothing of whom it was
-- about. The shipped texts now say who they are addressed to and, where the sentence is about the
-- patient, whom: {recipientName} / {recipientFirstName} (the patient, or a child's guardian) and
-- {forPatient} (" for Kojo" for a child, nothing for an adult). The senders fill them from
-- textAudience (@denel/utils); the registry (SMS_TEMPLATE_REGISTRY) holds the new default of each key.
-- An adult's text is word for word what it was.
--
-- What it does. A stored text becomes the new default ONLY while it is still EXACTLY the text the last
-- migration that wrote its key left (0236 for most, 0239 for the flexible plan): an administrator's
-- edit is never touched, a row that is missing matches nothing, and a second run changes nothing
-- (the new text is nobody's old text). An edited text keeps working: {patientName}, {firstName} and
-- the older spellings still mean the patient, and are filled as before; it is simply not reworded.
--
--   1. The eight patient texts: welcome, scheduled, confirmation link, the reminder, the two payment
--      texts and the two plan texts.
--   2. The six lab texts, both where the lab notification reads them (reminder_templates) and the
--      per-status copies (lab_case_statuses.smsTemplate, 0165).
--
-- `crm:appointment_reminder` has no UPDATE: no migration ever wrote it. A store that holds it wrote it
-- itself (the CRM automation did, before Task 4.4), and its new default comes from the registry.
--
-- Deploy. This migration runs BEFORE the new container starts (production: between 'docker compose
-- pull' and 'up -d'; staging: the Render deploy waits for migrate-staging), so for those seconds the
-- OLD image serves with the new stored texts. It cannot fill {recipientName} or {forPatient}: its
-- sendSMS holds a text that still contains a detail as a failed row in the SMS log, so no brace ever
-- reaches a patient, but the text is not sent — and a before-appointment reminder whose 15-minute
-- window passes in that gap is not sent later either. Deploy outside clinic hours. Locally, restart
-- the backend on the new code before migrating.
-- An image older than Task 8.9 cannot fill the 14 rewritten texts: roll forward, never back below
-- this release (or restore the old texts first). A deploy whose health gate fails restores the
-- previous .env only: the image stays new and the migrations stay applied.
--
-- Every new text is SMS_TEMPLATE_REGISTRY[key].defaultText; tests/unit/child-text-greeting-migration.test.ts
-- compares them, and compares each old text with the last migration that wrote its key.

-- ── 1. The patient texts ────────────────────────────────────────────────────
UPDATE "reminder_templates" SET "messageTemplate" = 'Welcome to {clinicName}, {recipientName}! Your Patient ID{forPatient} is {patientId}. We look forward to providing you with excellent dental care. Thank you!', "updatedAt" = now()
WHERE "key" = 'patient:welcome' AND "messageTemplate" = 'Welcome to {clinicName}, {patientName}! Your Patient ID is {patientId}. We look forward to providing you with excellent dental care. Thank you!';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Dear {recipientName}, your appointment{forPatient} has been scheduled for {date} at {time}. Please arrive 30 minutes before time', "updatedAt" = now()
WHERE "key" = 'appointment:scheduled' AND "messageTemplate" = 'Dear {patientName}, your appointment has been scheduled for {date} at {time}. Please arrive 30 minutes before time';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {recipientName}, reminder: appointment{forPatient} at {clinicName} on {date} at {time} with {doctor}. Confirm or cancel: {url}', "updatedAt" = now()
WHERE "key" = 'appointment:confirm_link' AND "messageTemplate" = 'Hi {patientName}, reminder: appointment at {clinicName} on {date} at {time} with {doctor}. Confirm or cancel: {url}';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Hello {recipientName}, this is a reminder of your dental appointment{forPatient} on {date} at {time}. Please call us if you need to reschedule.', "updatedAt" = now()
WHERE "key" = 'appointment:reminder' AND "messageTemplate" = 'Hello {patientName}, this is a reminder of your dental appointment on {date} at {time}. Please call us if you need to reschedule.';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Dear {recipientName}, thank you for your payment of GHS {amount} for {treatmentTypes}{forPatient}. Thank you!', "updatedAt" = now()
WHERE "key" = 'payment:confirmation' AND "messageTemplate" = 'Dear {patientName}, thank you for your payment of GHS {amount} for {treatmentTypes}. Thank you!';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Dear {recipientName}, thank you for your payment of GHS {amount} for {treatmentTypes}{forPatient}. Your current balance is GHS {balance}. Thank you!', "updatedAt" = now()
WHERE "key" = 'payment:with_balance' AND "messageTemplate" = 'Dear {patientName}, thank you for your payment of GHS {amount} for {treatmentTypes}. Your current balance is GHS {balance}. Thank you!';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Dear {recipientName}, a payment plan of GHS {total} has been set up for your treatment{forPatient} ({treatmentTypes}). Payable in {installments} installments of GHS {perInstallment}. Thank you for choosing {clinicName}.', "updatedAt" = now()
WHERE "key" = 'payment_plan:created' AND "messageTemplate" = 'Dear {patientName}, a payment plan of GHS {total} has been set up for your treatment ({treatmentTypes}). Payable in {installments} installments of GHS {perInstallment}. Thank you for choosing {clinicName}.';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Dear {recipientName}, a payment plan of GHS {total} has been set up for your treatment{forPatient} ({treatmentTypes}). You can pay in amounts that suit you until the full amount is cleared.', "updatedAt" = now()
WHERE "key" = 'payment:plan_flexible' AND "messageTemplate" = 'Dear {patientName}, a payment plan of GHS {total} has been set up for your treatment ({treatmentTypes}). You can pay in amounts that suit you until the full amount is cleared.';
--> statement-breakpoint

-- ── 2. The six lab texts ────────────────────────────────────────────────────
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {recipientFirstName}, your {service}{forPatient} has been sent to our dental lab. We will keep you updated as it progresses. - {clinicName}', "updatedAt" = now()
WHERE "key" = 'lab_status:sent' AND "messageTemplate" = 'Hi {firstName}, your {service} has been sent to our dental lab. We will keep you updated as it progresses. - {clinicName}';
--> statement-breakpoint
UPDATE "lab_case_statuses" SET "smsTemplate" = 'Hi {recipientFirstName}, your {service}{forPatient} has been sent to our dental lab. We will keep you updated as it progresses. - {clinicName}', "updatedAt" = now()
WHERE "name" = 'sent' AND "smsTemplate" = 'Hi {firstName}, your {service} has been sent to our dental lab. We will keep you updated as it progresses. - {clinicName}';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {recipientFirstName}, your {service}{forPatient} is now being made at the lab. - {clinicName}', "updatedAt" = now()
WHERE "key" = 'lab_status:in_progress' AND "messageTemplate" = 'Hi {firstName}, your {service} is now being made at the lab. - {clinicName}';
--> statement-breakpoint
UPDATE "lab_case_statuses" SET "smsTemplate" = 'Hi {recipientFirstName}, your {service}{forPatient} is now being made at the lab. - {clinicName}', "updatedAt" = now()
WHERE "name" = 'in_progress' AND "smsTemplate" = 'Hi {firstName}, your {service} is now being made at the lab. - {clinicName}';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {recipientFirstName}, your {service}{forPatient} is on its way back to the clinic. - {clinicName}', "updatedAt" = now()
WHERE "key" = 'lab_status:received' AND "messageTemplate" = 'Hi {firstName}, your {service} is on its way back to the clinic. - {clinicName}';
--> statement-breakpoint
UPDATE "lab_case_statuses" SET "smsTemplate" = 'Hi {recipientFirstName}, your {service}{forPatient} is on its way back to the clinic. - {clinicName}', "updatedAt" = now()
WHERE "name" = 'received' AND "smsTemplate" = 'Hi {firstName}, your {service} is on its way back to the clinic. - {clinicName}';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {recipientFirstName}, your {service}{forPatient} is ready. Please contact us to book your fitting appointment. - {clinicName}', "updatedAt" = now()
WHERE "key" = 'lab_status:ready_for_insertion' AND "messageTemplate" = 'Hi {firstName}, your {service} is ready. Please contact us to book your fitting appointment. - {clinicName}';
--> statement-breakpoint
UPDATE "lab_case_statuses" SET "smsTemplate" = 'Hi {recipientFirstName}, your {service}{forPatient} is ready. Please contact us to book your fitting appointment. - {clinicName}', "updatedAt" = now()
WHERE "name" = 'ready_for_insertion' AND "smsTemplate" = 'Hi {firstName}, your {service} is ready. Please contact us to book your fitting appointment. - {clinicName}';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {recipientFirstName}, there is a short delay on your {service}{forPatient}. New expected date: {expectedDate}. Apologies for the inconvenience. - {clinicName}', "updatedAt" = now()
WHERE "key" = 'lab_status:delayed' AND "messageTemplate" = 'Hi {firstName}, there is a short delay on your {service}. New expected date: {expectedDate}. Apologies for the inconvenience. - {clinicName}';
--> statement-breakpoint
UPDATE "lab_case_statuses" SET "smsTemplate" = 'Hi {recipientFirstName}, there is a short delay on your {service}{forPatient}. New expected date: {expectedDate}. Apologies for the inconvenience. - {clinicName}', "updatedAt" = now()
WHERE "name" = 'delayed' AND "smsTemplate" = 'Hi {firstName}, there is a short delay on your {service}. New expected date: {expectedDate}. Apologies for the inconvenience. - {clinicName}';
--> statement-breakpoint
UPDATE "reminder_templates" SET "messageTemplate" = 'Hi {recipientFirstName}, your {service}{forPatient} lab order has been cancelled. Please contact us if you have any questions. - {clinicName}', "updatedAt" = now()
WHERE "key" = 'lab_status:cancelled' AND "messageTemplate" = 'Hi {firstName}, your {service} lab order has been cancelled. Please contact us if you have any questions. - {clinicName}';
--> statement-breakpoint
UPDATE "lab_case_statuses" SET "smsTemplate" = 'Hi {recipientFirstName}, your {service}{forPatient} lab order has been cancelled. Please contact us if you have any questions. - {clinicName}', "updatedAt" = now()
WHERE "name" = 'cancelled' AND "smsTemplate" = 'Hi {firstName}, your {service} lab order has been cancelled. Please contact us if you have any questions. - {clinicName}';
