-- Walk Task 4.5 (P1-25): which app a sign-in belongs to.
--
-- Better Auth's `session` table has no column for the app (portal, HR app, reports, patient app,
-- Team app): the app exists only as the cookie prefix of the browser that holds the session. The
-- staff page's Sessions tab needs it to say "Portal" or "Team app" next to each signed-in device,
-- so a new session is stamped with its app when it is created (auth.ts databaseHooks).
--
-- Additive and nullable: a session created before this migration keeps NULL and is listed as
-- "App not recorded". Idempotent.
--
-- Lock (audit 2, L2-1). Production runs this BEFORE the new container starts, so the old one is
-- still serving, and Better Auth reads `session` on every request. The ALTER needs an ACCESS
-- EXCLUSIVE lock on it (even when the column exists: IF NOT EXISTS still queues for the lock), and
-- while it waits behind a transaction that has read the table (a pg_dump holds one for its whole
-- run) every other request on the table queues behind the ALTER. With a lock_timeout it fails
-- after 5 seconds with 55P03 instead; nothing is changed and the migration runs again when the
-- other transaction has finished. Do not deploy while a backup runs (18:00 and 22:00 UTC).
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "appScope" text;
