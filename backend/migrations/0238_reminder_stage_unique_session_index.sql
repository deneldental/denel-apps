-- Audit 2 of the production walk (part 1): L2-7 and L2-9.
--
--   1. An index on session."userId" (L2-9). Better Auth's `session` table had only its primary key
--      and the unique token, so every query for one PERSON's sessions (the staff Sessions tab,
--      My profile, "sign out everywhere", the sign-out of a deactivated person) scanned the whole
--      table, which grows with every sign-in. The lookup by token, which every request makes, was
--      always indexed and is unchanged.
--   2. One reminder stage per (type, trigger, hours, template) (L2-7). The stage save replaced a
--      type's stages with no lock, so two overlapping saves left the same stage twice, and a
--      patient was texted once per copy. Copies that already exist go first (a copy that is
--      switched on is kept in preference to one that is switched off, then the oldest; the "already
--      reminded" ledger of a removed copy goes with it), then the key is made unique. Keeping the
--      oldest alone would delete the copy that still sends when the clinic had switched the older
--      one off to stop the double texts. A NULL type is the default every appointment type falls
--      back to, and NULL hours belong to an on-booking stage, so both are compared as a value, as
--      the index does.
--
-- Deploy. This runs BEFORE the new container starts, while the old one serves, and a plain CREATE
-- INDEX takes a SHARE lock (it waits for writers, and writers wait for it). It is only
-- milliseconds of work at this size, but a lock that cannot be had must not queue every sign-in
-- behind it: the lock_timeout below makes the migration fail after 5 seconds instead (55P03,
-- nothing changed, run it again). Not CONCURRENTLY: migrate.mjs runs a migration in a transaction.
-- Idempotent.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_userId_idx" ON "session" ("userId");
--> statement-breakpoint
DELETE FROM "appointment_type_reminders" r
USING "appointment_type_reminders" keep
WHERE keep."id" <> r."id"
  AND coalesce(keep."appointmentTypeId", '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(r."appointmentTypeId", '00000000-0000-0000-0000-000000000000'::uuid)
  AND keep."triggerType" = r."triggerType"
  AND coalesce(keep."offsetHours", -1) = coalesce(r."offsetHours", -1)
  AND keep."templateId" = r."templateId"
  AND (NOT keep."isActive", keep."createdAt", keep."id") < (NOT r."isActive", r."createdAt", r."id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "appointment_type_reminders_unique_stage" ON "appointment_type_reminders" (coalesce("appointmentTypeId", '00000000-0000-0000-0000-000000000000'::uuid), "triggerType", coalesce("offsetHours", -1), "templateId");
