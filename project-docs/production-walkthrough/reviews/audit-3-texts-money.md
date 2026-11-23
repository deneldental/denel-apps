# Audit 3 — patient-facing texts, money, commission (lens 3 of 6)

Read-only audit. Nothing in the repository was edited, no server was started, no database was read or written, nothing was sent.
What I ran: `grep`/reads of the real files, five throw-away probe scripts kept in my scratchpad (they import the repo's real
`renderSms`, `freeFormSmsVars`, `fillBulkSms`, the registry and the Drizzle column classes with a dummy `DATABASE_URL`; none connects
to anything), and eight DB-free backend test files (75 tests, all pass: sms-templates, sms-template-defaults, seed-defaults-migration,
lab-sms-template, reminder-texts, payment-texts, constants, sign-in-code-texts).

## Verdict

**Approved with fixes.** The round's text machinery is well built: one registry, every sender fills exactly the placeholders it lists,
the shipped defaults equal the migration seeds apart from the intended respelling, `renderSms` is single-pass and `$`-safe, the
write-time refusals on templates and stages hold, and the commission engine and its 0 / blank / "No commission" semantics agree from
screen to ledger. But the owner's central worry for this round (P1-33, "a patient would get the braces") is **still live on the
walk database** — its 24-hour stage sends the confirmation-link text with `{doctor}` and `{url}` in braces to real phones, and nothing
in the code stops a message with an unfilled placeholder from being sent (3-1, Critical). Around it: a double-brace hole in the
safety net (3-2), a booking flow that says "SMS sent." when nothing is sent on a new system (3-3), unpinned date formats in two
senders (3-4), children's guardians who never get reminders (3-5), the do-not-contact flag enforced nowhere on the send side
(3-6), a raw `check_up` in the follow-up text (3-7), and unvalidated copies of text in recare and scheduled reminders (3-8).

Counts: **Critical 1 · Important 12 · Minor 14**.

## Findings

### Critical

#### 3-1  The walk database's 24-hour stage still sends the confirmation-link text with `{doctor}` and `{url}` in braces, and no code stops it   [CONFIRMED]
- Where: `backend/src/lib/scheduler.ts:206-288` (`processAppointmentTypeReminders` renders whatever template a stage points at with the free-form set only and sends it), `backend/src/routes/appointment-type-reminders.ts:99-120` (an identical stored stage is deliberately not refused), `backend/migrations/0236_new_system_defaults.sql:97-106` (adds the plain stage only when no default 24-hour stage exists, so the walk's stage stays on the wrong template), `backend/src/lib/sms.ts:56-130` (no check for a leftover `{word}` before sending).
- What is wrong: P1-33 is fixed for NEW bindings (picker, PUT, PATCH). The stored binding keeps sending. The owner's machine has real SMS ON and node-cron ON, so `scheduler-tick` (every 15 minutes) texts any patient with a phone whose appointment is about 24 h away. There is no last-line guard anywhere: a message that still holds a placeholder is sent like any other.
- What a patient gets today (post-0236, text unedited), produced by running the real `renderSms` + `freeFormSmsVars` + `fillBulkSms` with a patient "Ama Mensah", appointment Tue 3 Nov 10:30:
  `Hi Ama Mensah, reminder: appointment at Denel on Tue, 3 Nov at 10:30 am with {doctor}. Confirm or cancel: {url}`
  (the clinic reads "Denel" until Clinic Info's Short name is "Denel Dental"). Left in braces after both fill passes: `doctor`, `url`. The walk's 2-hour stage (the CRM-made `crm:appointment_reminder`, `{appointmentDate}`/`{appointmentTime}`) is fine: the aliases fill.
- Fix: (a) now, before the backend is next run with node-cron on: re-point the 24-hour stage to "Appointment — Reminder" (plan Step 7.3) or switch it off; (b) code: refuse to send a non-`sensitive` message that still contains `/\{\w+\}/` — in `processAppointmentTypeReminders` (skip that stage, `logger.error`, write no `appointment_type_reminder_sends` row) and once in `sendSMS` for every path, recording the refusal as a failed row in `sms_messages`; (c) let 0236 (or a small follow-up) switch off a default stage whose template uses a placeholder outside the free-form set, instead of leaving it armed.

### Important

#### 3-2  A double-brace placeholder passes every "can this be sent" check and reaches the patient as `{Ama}`   [CONFIRMED — ran the real functions]
- Where: `packages/utils/src/sms-placeholders.ts:289-291` (the fill regex is `/\{(\w+)\}/g`, the check regex is `/\{([^{}]+)\}/g`), `:308-314` (`placeholdersIn`), `:387-389` (`isReminderStageSafe`), `backend/src/lib/sms-templates.ts:57-60` (`renderSms`); the server checks that use them: `backend/src/routes/reminder-templates.ts:43-65`, `backend/src/routes/appointment-type-reminders.ts:75-125`.
- Reproduction: template `Hi {{firstName}}, see you on {{date}}.` -> `unsupportedPlaceholders(null, …)` = `[]`, `isReminderStageSafe` = true, the stage binding is accepted by the server, and the sender produces `Hi {Ama}, see you on {Tue, 3 Nov}.` (`{{{firstName}}}` -> `{{Ama}}`). Double braces are the style Bulk SMS's own "Insert" buttons and template loader write (`bulk-sms-tab.tsx:41,239-243,301-314`) and the Birthday/Follow-up tabs use, so copying one into a CRM template is an ordinary mistake. The preview shows `{Ama}` too, but nothing refuses it.
- Fix: in `placeholdersIn` / `unsupportedPlaceholders` treat any run of two or more opening braces around a name as ONE unsupported group reported as typed (`{{firstName}}`), except in the Bulk path (`unsupportedForBulk`, which fills both spellings); or teach `renderSms` the `{{x}}` form. Add the case to `sms-placeholders.test.ts` and `reminder-templates.test.ts`.

#### 3-3  Booking an appointment with "Send SMS notification" ticked sends nothing on a new system, and the screen says "SMS sent."   [CONFIRMED from the code]
- Where: `backend/src/routes/appointments.ts:345-350` (`smsResult = { smsSent: true }` whenever the box is ticked, after `handleOnBookingReminders`), `backend/src/lib/appointment-reminders-service.ts` (`if (policies.length === 0) return` — only `on_booking` stages send), `portals/src/features/appointments/components/add-appointment-sheet.tsx:218` (toast "Appointment scheduled. SMS sent.") and `:393-399` (label "Patient will receive a booking confirmation via SMS").
- What is wrong: 0236 seeds a `before_appointment` stage only. The shipped `appointment:scheduled` text ("Dear …, your appointment has been scheduled for …") is sent from the PATCH route only (`appointments.ts:595-638`), never on create. So on the "new system starts ready" database, a receptionist books a patient, is told "SMS sent.", and the patient receives nothing until 24 hours before. Even with an `on_booking` stage the answer is `smsSent: true` before the fire-and-forget send resolves (failures only reach `logError`).
- Fix: on create, when no `on_booking` stage applies, send the `appointment:scheduled` template (so the shipped default is used at booking too) or seed an `on_booking` stage in 0236; and answer `smsSent` from what was actually queued/sent, with `smsError` on failure, so the toast is true.

#### 3-4  `{date}` / `{time}` are not pinned to Ghana or clinic time in two senders, and the four senders write four formats   [CONFIRMED the code is unpinned; the production output is PLAUSIBLE]
- Where: `backend/src/routes/appointments.ts:617-618` (scheduled/rescheduled: `toLocaleDateString()` / `toLocaleTimeString()` with no locale and no zone), `backend/src/routes/appointment-workflow.ts:392-393` (confirmation link: same, time with `[]`), against `backend/src/lib/appointment-reminders-service.ts:61-62` (en-GH + clinic zone, includes seconds) and `backend/src/lib/scheduler.ts:46-61` (en-GH + clinic zone, `Tue, 3 Nov` / `10:30 am`).
- Output for one instant (2026-11-03 10:30 UTC): on this Windows machine (default locale en-GB) the PATCH text says `03/11/2026` at `10:30:00`; the confirmation link `03/11/2026` at `10:30`; the on-booking text `03/11/2026` at `10:30:00 am`; the stage/birthday/patient reminders `Tue, 3 Nov` at `10:30 am`. The production image is `node:24-slim` with no `LANG`/`TZ` (root `Dockerfile`, `render.yaml`), where Node's default locale is en-US: `11/3/2026` — which a Ghanaian reader takes as 11 March — and `10:30:00 AM`. The repo already fixed exactly this for the stage sender (`tests/integration/scheduler-sms-timezone.test.ts` — "no timezone safety net") and stopped there. The CRM page previews show a fourth form (`Tue 3 Nov`, `10:30`, `sms-placeholders.ts:57,63`), so what an admin previews is not what is sent.
- Fix: one helper (`clinicDayAndTime` from `scheduler.ts`, moved to `lib/sms-templates.ts`) used by all four senders and by task/lab/compliance dates; make the registry examples and `reminder-preview.ts` use the same output; drop seconds from the on-booking time.

#### 3-5  A child's guardian never receives the reminder, birthday, patient-reminder or lab texts   [CONFIRMED from the code]
- Where: `backend/src/lib/scheduler.ts:239-241,270-273` (stage reminders select `patients.phone` and drop rows without it), `:338-354` (patient-specific reminder), `:439-452` (birthday), `backend/src/lib/crm-autoqueue.ts` (queued birthday/follow-up skip `phone`-less patients), `backend/src/routes/labs.ts:1384,1468` ("Patient has no phone number"), against `backend/src/routes/patients.ts:935-941` ("a child is reached through the guardian" — the Edit sheet CLEARS a child's own phone) and the senders that do use `isChild && guardianPhone` (welcome, scheduled, confirmation link, payment, plan, `/api/sms` lists).
- What is wrong: a pediatric patient has no `phone`, so the new default 24-hour reminder (0236) is silently never sent for any child, and a lab technician cannot text the parent. No error, no log line.
- Fix: one `contactPhoneOf(patient)` (guardian when `isChild && guardianPhone`, else `phone`) used in the stage query, `handleOnDate`, the birthday query, the CRM auto-queue and `composeLabUpdateMessage`.

#### 3-6  The patient "do not contact" flag is enforced by no send path; `filterContactable` is dead code   [CONFIRMED]
- Where: `backend/src/lib/comms-consent.ts:1-35` ("enforcement for every outreach send point") is imported by no file in `backend/src` (only `tests/integration/admin-v1-phase5.test.ts` uses it). `portals/src/features/crm/pages/holidays.tsx:130-141` mails every non-archived patient with a phone (only a phone-shape filter); `backend/src/routes/sms.ts:36-125` (`upcoming-birthdays`, `followup-appointments`, which feed the Birthday and Follow-up tabs) and `backend/src/lib/scheduler.ts:439-452` (`handleBirthdayReminder`) select with no `doNotContact` condition; `POST /api/sms/send` (`sms.ts:130-194`) does not filter. Only the audience builder (`routes/crm.ts`) and the CRM auto-queue exclude opted-out patients.
- Failure: a patient who opted out under the DPA flag gets the Holidays broadcast, the Birthday/Follow-up sends and the scheduler's birthday text. Pre-existing, but this round reworked the Holidays and Bulk senders and left it.
- Fix: call `filterContactable` once in `POST /api/sms/send` (marketing types: bulk, birthday, followup) and in `handleBirthdayReminder`; add `doNotContact` to the two list queries and to the Holidays recipient filter.

#### 3-7  The Follow-up text prints the appointment type's internal name: "your recent check_up appointment"   [CONFIRMED]
- Where: `portals/src/features/messaging/components/followup-sms-tab.tsx:45-47,68-73` (`{{type}}` is replaced by `appointment.appointmentType`), `backend/src/routes/sms.ts:118` (`a.type || 'consultation'`), `add-appointment-sheet.tsx:364` (the stored value is the type's `name`, the lowercase slug), `backend/migrations/0236_new_system_defaults.sql:77-81` (seeds `check_up` and `follow_up`).
- Failure: `Hello Ama Mensah, this is a follow-up from your recent check_up appointment on Nov 3, 2026.` Seeding the types makes this the normal case on a new system. The table in the same tab only hides it with a CSS `capitalize` (`Check_up`).
- Fix: have `/followup-appointments` return the type's display name (join `appointment_types.displayName`), and use it for `{{type}}`.

#### 3-8  Recare and scheduled-reminder text is stored unchecked and sent with the free-form set only   [CONFIRMED]
- Where: `backend/src/routes/recare.ts:113-170` (`customMessage` and `templateId` stored as sent), `backend/src/lib/cron/jobs/recare-batch.ts:98-99` (copies `customMessage ?? template text` into `scheduled_reminders.messageTemplate`), `backend/src/routes/scheduled-reminders.ts:80,131` (`messageTemplate` stored as sent, no length cap, no placeholder rule), `portals/src/features/crm/pages/recare.tsx:382-395` (500-character box, no list of usable details, no preview), `scheduler.ts:338-354` (`handleOnDate` renders the stored copy with the free-form set).
- Failure: a recare message written the way staff write texts elsewhere — `Hi {name}, it is time for your check-up at {clinicName}` or `{{name}}` — reaches the patient with `{name}` / `{{name}}` (only `confirm_link` has the `name` alias). A copy is stored text, not a reference, so a template fixed later does not fix the copies already queued. The picker filters (`isReminderStageSafe`) are screen-only.
- Fix: apply `unsupportedPlaceholders(null, text)` in POST/PATCH of `/api/recare`, `/api/scheduled-reminders` (and refuse an unsafe `templateId`), add the "You can use" chips and a preview to the recare box, and put the 3-1 last-line guard in the scheduler so a queued copy that is already wrong is held, not sent.

#### 3-9  Seven patient-facing texts still sign with the long name "Denel Dental Clinic"   [CONFIRMED]
- Where (all patient texts built in the portal from `branding.name`, not the Short name the owner chose in OQ-4b): `portals/src/features/crm/pages/birthdays.tsx:20,23`, `crm/pages/follow-ups.tsx:20,23`, `crm/pages/recalls.tsx:20,23`, `portals/src/features/appointments/pages/reminders.tsx:550,552,554`, `portals/src/features/messaging/components/birthday-sms-tab.tsx:47`, `messaging/components/followup-sms-tab.tsx:46`.
- Failure: the welcome, reminders, lab and plan texts say "Denel Dental"; a recall, birthday or follow-up composed on these screens says "Denel Dental Clinic". Receipts and PDFs keep the long name on purpose; these do not.
- Fix: read `branding.shortName || branding.name` in those composers (the same expression `bulk-sms-tab.tsx:155` and `holidays.tsx:71` use), ideally from one `useClinicSmsName()` hook.

#### 3-10  The payment reminder states a client-supplied amount in a 3-segment text, with no server-side cooldown   [CONFIRMED]
- Where: `backend/src/routes/reminders.ts:95-117`, `packages/utils/src/currency.ts:23-30`.
- What is wrong: `patientName`, `patientPhone`, `amountDue`, `isChild`, `guardianPhone` come from the request body; the server states `amountDue` as the debt without reading the ledger (the payment-confirmation text, by contrast, takes the amount from what was posted — "never a figure from the caller"). The 24-hour cooldown is read by the screen only (`cooldown-status`); `POST /payment` enforces nothing, so two clicks, or any caller with `sms:create`, send two texts. `formatCurrency` writes the cedi sign (`GH₵450.00`, U+20B5, not GSM-7), which turns the whole 146-character text into UCS-2: 3 segments instead of 1. Every other money text writes `GHS`. The log row also stores `from: 'Denel'` (`:115`) whatever sender was used.
- Fix: send `patientId`; read the outstanding amount, name and phone on the server; reject inside the cooldown; write `GHS ` + `formatAmount(...)`.

#### 3-11  The payment-plan text calls a flexible plan "flexible installments of GHS {whole total}"   [CONFIRMED from the code]
- Where: `backend/src/routes/payment-plans.ts:1132-1143` (for a flexible plan `installments = 'flexible'` and `perInstallmentCents = planTotal`), default text `packages/utils/src/sms-placeholders.ts:198-199`.
- Failure: `Dear Ama, a payment plan of GHS 2,000.00 has been set up for your treatment (Crown). Payable in flexible installments of GHS 2,000.00.` — the patient is told each instalment is the whole plan. For a fixed plan the instalment is `round(total / n)`, so n x instalment can differ from the total by a few pesewas.
- Fix: a second keyed text for flexible plans ("You can pay in amounts that suit you until the GHS … is cleared"), or omit the instalment clause; show the final instalment as the remainder.

#### 3-12  Compliance reminders: the central template is dead for every document made on the dialog, and the two surfaces use different placeholders   [CONFIRMED]
- Where: `portals/src/features/compliance/components/compliance-dialog.tsx:65-67,388-402` (every new document is pre-filled with `Reminder: Your {documentName} expires on {dateExpired}. Please renew soon.` and saved with it), `backend/src/lib/compliance-reminders.ts:62-67` (a non-empty per-document message wins and is filled by two `.replace`s, bypassing `renderSms`), against the registry's `compliance:renewal` (`sms-placeholders.ts:273-282`: `{documentName}`, `{expiry}`, `{daysLabel}`).
- Failure: editing "Compliance — Renewal reminder" in CRM → SMS Templates changes nothing for these documents (the page promises "a change here applies everywhere"); a per-document message that uses `{expiry}` or `{daysLabel}` (what the registry lists) is sent in braces, and `{dateExpired}` (what the dialog lists) is refused by the CRM editor. Staff phones only.
- Fix: leave the dialog's box empty by default and say "blank = the shared text"; fill the per-document text with `renderSms` and accept both `{dateExpired}` and `{expiry}`/`{daysLabel}`.

#### 3-13  Commission rates on invoice lines and plan lines have no upper bound at the API; the engine pays what the line says   [CONFIRMED from the code]
- Where: `backend/src/routes/invoices.ts:60,416` (`commissionRate: z.coerce.number().nullish()`), `backend/src/routes/payment-plans.ts:236` (`Number(ln.commissionRate)`), `backend/src/lib/commission-service.ts:78-92` (`rate <= 0` is skipped; nothing caps at 100), columns `numeric(5,2)` (migrations 0033/0198; up to 999.99). Contrast `routes/services.ts:760-767` and `assertRate` (0-100), which guard the other two entry points; the Edit specialist comment even says a 150% rate "would accrue more commission than the invoice line".
- Failure: `POST /api/invoices/:id/lines` or `POST /api/payment-plans` with a line `commissionRate: 150` and a `specialistId` is accepted; on issue the engine books DR 5110 / CR 2100 of 150% of the line. The screens cannot send it; an API caller with invoice or plan permission can.
- Fix: one `commissionRateSchema = z.number().min(0).max(100)` shared by both routes, and `Math.min(rate, 100)` defensively in `computeAccrualsForInvoice`.

### Minor

#### 3-14  Saving the reminder stages re-arms the "already sent" record   [PLAUSIBLE]
`PUT /api/appointment-type-reminders/:id` deletes every stage of the type and inserts new rows with new ids (`appointment-type-reminders.ts:166-186`); `appointment_type_reminder_sends.policyId` is `ON DELETE CASCADE` (migration 0230). A stage list saved (or the Integrations "Run" button pressed, P1-15) in the 15 minutes after a send lets the next tick select the same appointment again for the new stage id. Narrow, but it is the one way the dedupe table can be defeated. Fix: update stages in place (match by type + trigger + hours) so ids survive.

#### 3-15  Bulk, Birthday and Follow-up "From" override has no 11-character rule, and `/api/sms/send` answers 202 before anything is sent   [CONFIRMED]
`portals/.../sender.ts` only trims; the inputs have no `maxLength` (the Hubtel card has, `hubtel-config-card.tsx:87`); `routes/sms.ts:130-194` queues in `setTimeout` and swallows failures. Typing "Denel Dental Clinic" gives "SMS queued to N recipient(s)" and Hubtel rejects the batch. Fix: `maxLength={11}` + a server 400 in `/send` for `from` longer than 11.

#### 3-16  `sendSMS` runs a second fill pass over every message   [CONFIRMED from the code]
`backend/src/lib/sms.ts:111-123` applies `fillBulkSms` (`{firstName}`, `{patientName}`, `{clinicName}`) to texts that `renderSms` already filled. A patient called `{firstName}` is greeted "Valued Patient"; a memo title containing `{clinicName}` is replaced. Harmless in practice, but it breaks the one-pass guarantee the tests claim. Fix: fill in `sendSMS` only for the Bulk path (a flag from `/api/sms/send`).

#### 3-17  "First name" is the first word, so titles become the name   [CONFIRMED by probe]
`Mr. John Doe` -> `Hi Mr.`, `Dr. Ama Boateng` -> `Hi Dr.`, `Nana Kwame Asante` -> `Hi Nana`. Four copies of the rule: `sms-templates.ts:89`, `sms.ts:118`, `labs.ts:1351-1353`, `holidays.tsx:135` (they also disagree on the empty case: "there" / "Valued Patient" / the full name). Fix: one `firstNameOf()` in `@denel/utils` that skips a short title list.

#### 3-18  The Patient reminders tab is an orphan reading a lookup that does not exist   [CONFIRMED]
`patient-reminders-tab.tsx:326,347` fetches `/api/lookups/reminder-templates`; `routes/lookups.ts:310-316` answers 400 "Invalid lookup type" (the type is not in `tables`). The component is imported only by `portals/tests/unit/reminder-template-pickers.test.tsx`, which mocks the call. The round changed its picker and preview. Fix: delete it, or point it at `/api/reminder-templates` and mount it.

#### 3-19  A template can still be bound and edited in a race   [PLAUSIBLE]
PATCH `/api/reminder-templates/:id` reads "is a stage using it?" and then writes (`reminder-templates.ts:145-168`); PUT `/api/appointment-type-reminders` reads the template text and then replaces the stages (`:75-125,166-186`). Two requests at once can leave a stage on a template whose new text holds `{url}`. Fix: run each check and write in one transaction with `SELECT … FOR UPDATE` on the template row; the 3-1 guard is the net.

#### 3-20  The stage editor lets a stage be saved that can never fire, and re-activates a switched-off stage   [CONFIRMED from the code]
`appointment-reminders-section.tsx:204-210`: `parseInt('')` is `NaN` (sent as `null`), `-5` and `0` are accepted by the server schema (`appointment-type-reminders.ts:127-136`, `z.number().nullable()`), and the scheduler skips them (`scheduler.ts:208`); every save writes `isActive: true`. Fix: require a whole number >= 1 for `before_appointment` in the UI and the schema; keep `isActive` when editing.

#### 3-21  Deploy window for the twelve rewritten texts   [documented trade-off; CONFIRMED the window exists]
`0236` section 4-5 rewrites stored texts into spellings only the new image fills (header lines 31-40). Production now migrates between `pull` and `up -d`, so for seconds the OLD container can send "Welcome to {clinicName}, {patientName}!" if a patient is registered then; on staging the old instance serves for the whole Render build. The plan itself calls section 5 optional because the new renderer fills both spellings. Fix: ship section 5 one release later (or drop it); keep section 4.

#### 3-22  Several shipped texts are needlessly UCS-2   [CONFIRMED by script]
Counted for every default and literal text. GSM-7 and one segment: all registry defaults except `lateness:query_1` (an em dash -> 2 segments); the patient-app invitation (`patients.ts:1365`, em dash, `\n\n`) is 3 segments; the payment reminder is 3 (3-10); the recall text on `appointments/pages/reminders.tsx:550` has an em dash. A Twi/Ewe name (`Ɛ`, `Ɔ`, `Ŋ`) turns a welcome into 3 segments, which cannot be avoided but should be shown: the Bulk counter divides by 160 (`bulk-sms-tab.tsx:123-125`) whatever the characters. Fix: replace the dashes with hyphens in those texts; count 70-character segments when the text holds a non-GSM character.

#### 3-23  Money is written three ways in patient texts   [CONFIRMED]
`payment-receipt-sms.ts:54-55` `450.00` / `1200.00` (no separator), `payment-plans.ts:1143,1148` `2,000.00` (with), `reminders.ts:102` `GH₵450.00`. One patient can get "GHS 1200.00" and "GHS 1,200.00" the same day. Fix: `formatAmount` everywhere, "GHS " prefix.

#### 3-24  The commission wording promises more than the visit flow delivers   [CONFIRMED; the deferral is known (P1-30, OQ-6b)]
"Every doctor earns commission on the services they perform" (service-doctors-section, Add specialist, Specialists page) is unconditional, but estimates and walk-in visits snapshot a rate only `if (line.specialistId)` (`estimate-service.ts:220-229`, `walk-in-service.ts:258-267`) and the screens send none. Untouched by the round (neither file is in the diff). Fix: until part 3, add "on payment-plan and invoice lines that name the doctor" to the sentence, or build P1-30.

#### 3-25  Two shipped sentences read badly   [CONFIRMED]
`appointment:scheduled` ends "Please arrive 30 minutes before time" (no full stop, "before time" reads as "too early"; `sms-placeholders.ts:148`); both payment texts say "Thank you" twice (`:175,186`). 0236 section 5 compares the old text exactly, so changing them needs the old text kept in the match. Fix: "…Please arrive 30 minutes before your appointment."

#### 3-26  A balance of "GHS 0.00" can be stated when the balance is unknown   [PLAUSIBLE]
`payment-receipt-sms.ts:55` turns `balance === null` into `'0.00'`; `payments.ts:625-629` leaves `balance` null when `targetInvoiceId` is missing while `paymentPlanId` is set, and then the plan wording "Your current balance is GHS 0.00" is sent. The Step-10 path (`payment-confirmation-sms.ts`) computes the plan's outstanding; the legacy path uses one invoice's balance. Fix: when the balance is unread use the plain `payment:confirmation` text.

#### 3-27  A staff-visible Google instruction still says "Framada"   [CONFIRMED]
`google-calendar-config-card.tsx:35`, `google-contacts-config-card.tsx:44`: 'remove "Framada"' from the Google permissions page. No patient-visible string in the app source mentions Framada (searched backend, portal, hr, team, patient, packages). Fix: use the OAuth app's real name.

## Checked and found sound
- All 22 registry keys against their senders: names, aliases, formats and empty values match (welcome `patientId`; confirm-link `name` alias; reminders' `appointmentDate`/`appointmentTime`; task `due` = ` (due 5 Nov)`; compliance `daysLabel` = `45 days` / `1 day`; lateness `weekLabel` = `2026-11-02`; lab `expectedDate` = `12 Nov 2026` or `TBD`; plan `installments` = number or `flexible`).
- Every registry default equals its seed in 0169/0173 except the intended respelling (confirm-link, scheduled, welcome, payment, with-balance, plan) and the six lab texts' `{clinicName}`; checked by script, not by the test alone.
- Legacy spellings (`{Patientname}`, `{PatientID}`, `{ClinicName}`, `{name}`, `{treatmenttypes}`, `{Date}`) all fill through the new senders; `$&`, `$1`, braces and very long names in a name are inert (single pass, function replacer).
- `clinicNameForSms` never throws and falls back Short name -> name -> "Denel Dental"; only `sendSMS` reads it, and only when a message asks.
- Sender ID: the Hubtel PUT refuses more than 11 characters and the box has `maxLength`; Clinic Info's PUT drops `smsSenderId`; Holidays sends none; the fallback chain ends in "Denel".
- 0236: the SQL channel map equals `METHOD_TO_CODE` (all 8 slugs); accounts 1000/1010/1020/1030 are seeded by 0032 on a fresh database; every INSERT is guarded and `ON CONFLICT`; `appointment_types` has no other NOT NULL column; the lab/patient rewrites match the old text exactly, so an edited text is never touched; a second run changes nothing.
- Write-time refusals: the 1000-character cap is checked before the text is read; "changed text only" lets a rename or switch through; a legacy stage is not locked out; keyed-template checks include inactive stages; POST cannot create a keyed template.
- Dedupe: `appointment_type_reminder_sends` (unique appointment + policy) and `payment_sms_sends` (claim before send) both hold for repeats and overlapping ticks (the only hole is 3-14).
- Commission engine: type-blind; exact BigInt half-even `percent`; line rate 0 = no accrual, null = specialist default, "No commission" = 0 end to end (service wizard -> `PUT /api/services/:id/doctors` -> `service_doctors` -> estimate/walk-in snapshot and plan editor -> `invoice_lines` -> `computeAccrualsForInvoice`). Editing an existing plan changes notes only and a converted estimate's lines are ignored by the server, so a stored line is never re-priced. The pg NUMERIC parser returns numbers (`db/index.ts:32,39`), so the Drizzle `integer` declaration of `invoice_lines.commission_rate` (the migrations say `numeric(5,2)`) does not truncate a fractional rate — checked, not a defect. Add/Edit specialist: blank refused in the UI, 0-100 in the UI and on the server (`assertRate`, zod on PATCH).
- Payments, receipts and confirmations: `routes/payments.ts` and `lib/payment-confirmation-sms.ts` are not in the diff; `payment-receipt-sms.ts` changed wording only.
- Estimates and walk-in (P1-30): `estimate-service.ts` and `walk-in-service.ts` are not in the diff.

## Not verifiable without a browser or a running server
- The container's real default locale (3-4 assumes Node's en-US on `node:24-slim`); how Hubtel treats a UCS-2 text or an over-long sender.
- The walk database's actual rows (I did not query it): that its 24-hour template text is still the unedited confirmation-link text, and that node-cron is running right now.
- Toasts, chips, disabled picker items, the dark-mode look of the changed screens.
- The scheduler's live timing windows and the Integrations "Run" button against the dedupe table.

## Other lenses
- Security/data: `POST /api/sms/send` (`routes/sms.ts:130-194`) passes the request's recipients verbatim to `sendSMS`, so a `messaging:create` user can set `sensitive`, `storedMessage` and `from` and thereby alter what the SMS log keeps.
- `comms-consent.ts` is dead code that its own header calls "enforcement for every outreach send point" (see 3-6); worth a line in the audit register.
- `appointments.type` holds the type's lowercase slug throughout; any other screen that prints it raw (3-7) has the same wording defect.
