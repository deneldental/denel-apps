# Production-readiness walkthrough — Implementation Plan (switch, preparation, parts 1–3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make local texts reach their real recipients behind an explicit switch, prepare the
walk, and carry part 1 (admin setup) from walk to an approved chapter sitting in the HR app as an
unpublished training module. Parts 2 and 3 (the patient visit: receptionist and doctor walked
together) are planned in Tasks 6–9, at the end.

**Architecture:** One small backend change (`lib/sms.ts` reads a new env flag; the test suite
forces it off). Everything after that is a hand-driven browser walk with the owner, recorded in a
register and a guide working copy under `project-docs/`. Parts 2–5 are planned after part 1's
chapter is approved, as new sections appended to this file; part 1's fix-round tasks are appended
the same way once its problems are known.

**Tech Stack:** Hono backend, zod env schema, vitest; Playwright MCP browser
(`mcp__plugin_playwright_playwright__*`); Doppler `dev` (project `denel`); the owner's native
PostgreSQL 18 (Windows service, port 5434, database and role `denel`), reached through the user
environment variable `LOCAL_DATABASE_URL` (Task 0). Docker is no longer used for this project.

**Spec:** `project-docs/production-walkthrough-design.md` (approved 2026-10-27). Read it first.

## Global Constraints

- Git is the owner's: no branch, commit, stash or other git command unless the owner asks. Each
  task ends with the changes left in the working tree.
- Never start, stop or restart the owner's servers (backend `:3000`, portal `:5173`, HR `:5176`,
  Team `:5175`, reports). Ask the owner, and give them the exact command.
- No code changes during a walk; problems are recorded and fixed in the part's fix round.
- Every phone number and e-mail typed in belongs to a real person who agreed to receive messages;
  names and clinical details are invented.
- **Secrets are typed by the owner, never by Claude** (Hubtel keys, R2 keys, passwords other than
  the documented local admin one). Claude stops the walk at those fields and hands over the mouse.
  No screenshot is taken while a secret is visible on screen.
- Never wipe the local database without the owner's say-so in this session.
- A guide module is never published; part 4's throwaway module is the only one ever published.
- Never touch other projects' containers (`denel-dev-db`, `melarc-db`, `star-pos`, `melarc-*`).
- Do not run `POST /api/seed/populate`, `scripts/smoke-test-sms.ts`, `scripts/seed-staging.ts` or
  `scripts/seed-test-phones.ts` while the switch is on: they use `0553424972`, a number that is not
  ours (`project-docs/secrets-and-integrations.md`, Notes). Since Task 1's review, the portal's
  Data Inject "populate" and the smoke-test script refuse by themselves while the switch is on; the
  two seed scripts still rely on this rule.
- Locally, sign-in-code requests are not rate-limited (development skips the limiter): every
  "send code again" is a real text and a Hubtel credit once the switch and the keys are on.
- Plain words with the owner; one step at a time; ask on any design or policy choice.
- **The full backend test suite runs only when the owner asks** (owner, 2026-10-27). Every
  "gates" step means targeted tests: the test files of the code touched, plus the breakage check
  of the protections changed.

## Review Focus

- **A near-miss switch value** (`1`, `yes`, `on`, `false`, empty): only `true`, trimmed and in any
  case (so ` TRUE ` counts), turns real sending on; anything else leaves the dev redirect in force.
  Test in Task 1.
- **Switch on while `SMS_REDIRECT_PHONE` is still set** (it is, in Doppler `dev`): the real
  recipient wins, and neither the sent text nor the stored log text carries the
  `[Dev redirect from …]` prefix. Test in Task 1.
- **Switch on, no Hubtel keys** (the state right after it is set, before part 1 configures
  Hubtel): nothing is sent; the message is simulated with reason `No Hubtel credentials`. Test in
  Task 1.
- **The owner's Doppler `dev` has the switch on while the backend test suite runs** (tests run
  through `scripts/dev-local.mjs`, which injects Doppler `dev`): the suite must still never text a
  fixture number such as `0240000081`. Test in Task 1.
- **A login code sent with the switch on**: the recipient gets the code, the SMS log keeps only
  the redaction stand-in. Test in Task 1.

---

### Task 0: Move the local database from Docker to the native PostgreSQL — DONE 2026-10-27

Added at the owner's request after the plan was approved: free the memory Docker and WSL take, so
no Docker container runs for this project. No code changed: `scripts/dev-local.mjs` already takes
`LOCAL_DATABASE_URL`, and the integration tests accept any database on `localhost`.

- [x] **Step 1: The owner creates the role and database** (needs their `postgres` password)
  `psql -U postgres -p 5434 -c "CREATE ROLE denel LOGIN CREATEDB PASSWORD 'denel';" -c "CREATE DATABASE denel OWNER denel;"`
  — the server listens on `127.0.0.1` / `::1` only.
- [x] **Step 2: The owner sets the address for their Windows user**
  `[Environment]::SetEnvironmentVariable('LOCAL_DATABASE_URL', 'postgresql://denel:denel@localhost:5434/denel', 'User')`
- [x] **Step 3: Build it** — `pnpm --filter backend db:local:setup`. Result: PostgreSQL 18.6; all
  235 migrations of `backend/migrations/meta/_journal.json` applied (last `0235_payment_sms_sends`);
  234 tables; RBAC seeded (7 roles); one login, `admin@deneldental.com`; no patient, staff or
  specialist.
- [x] **Step 4: Prove it** — an in-process sign-in (backend loaded through `dev-local.mjs`, the
  owner's servers untouched) as the admin returned 200 with a session, and
  `/api/auth/permissions` answered 200 with `isAdmin: true`. The role `denel` (not a superuser)
  created and dropped a throwaway database `denel_resetcheck`, so the native reset below works.
- [x] **Step 5: Docs** — `CLAUDE.md` (Common commands), the design §8, this plan's Task 2.

What this replaced: the Docker database (`framada-dev-db`, port 5433) and its 2026-10-26 test
records are **left untouched** in the Docker volume `denel-local_framada-dev-db`; the owner may
delete it later. Starting fresh answers Task 2's old "wipe or keep" question. `db:local:up`,
`down` and `reset` are Docker-only; the native reset is
`pnpm --filter backend db:local:reset` since the follow-up below (before it, `dropdb` + `createdb`
by hand) — and still only with the owner's say-so.

**Follow-up the same evening (owner: "fix this", after `pnpm db:local:up` kept failing on the
missing Docker and restarts did not help).** The user variable reached neither VS Code nor an
already-open cmd window, and a backend started there fell back to Docker's 5433 (every query
`ECONNREFUSED`); `db:local:up/down/reset` only knew Docker. Fixed in the dev scripts:

- `backend/scripts/own-postgres.mjs` (new): the own-Postgres address from `LOCAL_DATABASE_URL`, else
  from `backend/.db-local-url` (new, gitignored, created on this machine with the `denel` URL);
  `waitForOwnPostgres`, `resetTarget` (refuses a non-local host and the `postgres` database before
  anything is touched), `resetOwnPostgres` (`DROP DATABASE … WITH (FORCE)` + `CREATE DATABASE …
  OWNER`), `connectionError` (a refused connection said in words).
- `backend/scripts/db-local.mjs`: with an own Postgres, `up` waits until it answers, `down` has
  nothing to stop, `reset` drops and re-creates the database (then `db:local:setup` runs as before);
  no container engine is touched. Without one it uses the container exactly as before, and a failed
  `compose` now says Docker/Podman may not be running and points at `.db-local-url`.
- `backend/scripts/dev-local.mjs`: takes the address from the same lookup and prints the database
  it uses (`[dev-local] database: localhost:5434/denel (backend/.db-local-url)`) on stderr.

Checked: from **cmd without the variable** (the owner's case) `pnpm db:local:up` → `ready`, exit 0,
and `db:local:down` → "nothing to stop", exit 0; a `dev-local` child gets `localhost:5434/denel`;
a full `pnpm db:local:reset` on a throwaway `denel_resetcheck` re-created it and setup applied all
235 migrations plus the admin; a second reset emptied it (new database OID); a reset with a
connection held open succeeded and closed that connection; a remote host and the `postgres`
database were refused before any connection; nothing listening → "nothing is listening there
(connection refused)" plus the service hint; a wrong password → Postgres's own sentence, no hint;
with the address file hidden the script went back to Docker and printed the new hint (file restored
byte-identical). The throwaway was dropped, and `denel` kept its OID (107045), its one admin and
its 235 tables throughout. Biome does not cover `backend/scripts/` (ignored by its config). Two
empty stray files a test command left in `backend/` (a `>` in a test argument read by cmd as a
redirect) were removed.

---

### Task 1: The real-texts switch for local development — DONE 2026-10-27

Record (details in the executor's ledger, `.superpowers/sdd/production-walkthrough-plan/progress.md`,
gitignored): steps 1–11 done test-first; breakage checks all CAUGHT. The first full-suite run
(3374/3375) exposed a flaky integration test, `appointment-status-endpoints` "two overlapping
check-ins", which relied on two requests happening to overlap; it now holds the row lock until both
are queued, and a new test pins the serialised case (a repeated check-in is a harmless 200). A fresh
reviewer then found two Important gaps, both fixed test-first: `db:local:reset`'s local-only guard
could be bypassed by `?host=` in the address; the test suite kept the owner's redirect phone. On
review the switch was also found to make two dev tools able to text `0553424972` (not ours): the
rule now lives in `devTextsRealRecipients()` (`lib/sms.ts`), and Data Inject's "populate" and
`scripts/smoke-test-sms.ts` refuse while it is on. Closing run, targeted (owner's rule): 6 files,
154/154; typecheck 0; lint 0 errors; contract audit clean. Nothing committed.

**Files:**
- Modify: `backend/src/config/env.ts:51-55` (the Hubtel block)
- Modify: `backend/src/lib/sms.ts:79-83` and `:134-140`
- Modify: `backend/vitest.config.ts` (the `test` block)
- Test: `backend/tests/unit/sms-delivery.test.ts`, `backend/tests/unit/sms-redaction.test.ts`
- Docs: `project-docs/secrets-and-integrations.md` (inventory row + the "Local development" note)

**Interfaces:**
- Produces: env variable `SMS_DEV_SEND_TO_REAL_RECIPIENTS` (string, optional). On only when
  `value.trim().toLowerCase() === 'true'`. Read only in development; staging and production
  ignore it (they always text the real recipient).
- `sendSMS` signature unchanged.

- [ ] **Step 1: Pin the new variable in both SMS test files' `BASE_ENV`**

In `sms-delivery.test.ts` (`BASE_ENV`, next to `SMS_REDIRECT_PHONE`) and `sms-redaction.test.ts`
(its `BASE_ENV`, line ~64) add `SMS_DEV_SEND_TO_REAL_RECIPIENTS: undefined`, so the caller's
shell cannot leak in.

- [ ] **Step 2: Write the failing tests in `sms-delivery.test.ts`**

New `describe('local development with SMS_DEV_SEND_TO_REAL_RECIPIENTS', …)`, all with
`state.card = CARD` unless stated:

```ts
it('texts the real recipient, not SMS_REDIRECT_PHONE, when the switch is "true"', async () => {
  const hubtel = stubHubtel()
  const { sendSMS } = await loadSms({ SMS_DEV_SEND_TO_REAL_RECIPIENTS: 'true', SMS_REDIRECT_PHONE: '0200000009' })
  await sendSMS(PATIENT_SMS)
  expect(hubtel.map((r) => r.body.To)).toEqual(['233240000001'])
  expect(hubtel[0].body.Content).toBe('Your appointment is tomorrow')
  expect(state.rows).toEqual([expect.objectContaining({ recipient: '0240000001', content: 'Your appointment is tomorrow' })])
})

it('texts the real recipient with the switch on and no SMS_REDIRECT_PHONE', async () => {
  // loadSms({ SMS_DEV_SEND_TO_REAL_RECIPIENTS: 'true' }) → To === '233240000001'
})

it('accepts the switch in any case and with spaces', async () => {
  // ' TRUE ' → one request, To === '233240000001'
})

it.each(['1', 'yes', 'on', 'false', ''])('leaves the redirect in force for %j', async (value) => {
  // loadSms({ SMS_DEV_SEND_TO_REAL_RECIPIENTS: value, SMS_REDIRECT_PHONE: '0200000009' })
  // → To === '233200000009', Content starts with '[Dev redirect from 0240000001]'
})

it('still sends nothing without Hubtel keys', async () => {
  // state.card = null; loadSms({ SMS_DEV_SEND_TO_REAL_RECIPIENTS: 'true' })
  // → hubtel has length 0; result toMatchObject { success: true, data: { simulated: true, reason: 'No Hubtel credentials' } }
})

it('the test suite itself runs with the switch off, whatever Doppler holds', () => {
  expect((process.env.SMS_DEV_SEND_TO_REAL_RECIPIENTS ?? '').trim().toLowerCase()).not.toBe('true')
})
```

The last test reads `process.env` **before** any `loadSms` (put it first in the `describe`, and
note that `afterEach` unstubs).

In `sms-redaction.test.ts`, beside the existing dev-redirect case (line ~228), add
`'switch on: the recipient gets the code, the log keeps only the stand-in'`, built like that case
but with `loadSms({ SMS_DEV_SEND_TO_REAL_RECIPIENTS: 'true', SMS_REDIRECT_PHONE: '0200000009' })`:
the Hubtel body's `To` is the real recipient and its `Content` contains the code; the stored row's
`content` does not contain the code.

- [ ] **Step 3: Run them and see the right ones fail**

Run: `cd backend && node scripts/dev-local.mjs vitest run tests/unit/sms-delivery.test.ts tests/unit/sms-redaction.test.ts`
Expected: the three "texts the real recipient / any case" tests and the new redaction test FAIL
(the redirect still wins); the `it.each`, "no Hubtel keys" and "suite runs with the switch off"
tests PASS (they describe today's behaviour).

- [ ] **Step 4: Add the variable to `config/env.ts`**

After `SMS_REDIRECT_PHONE`: `SMS_DEV_SEND_TO_REAL_RECIPIENTS: z.string().optional()`, with a
comment in the style of its neighbour: local development only; exactly `true` (any case, trimmed)
sends every text to its real recipient, overriding `SMS_REDIRECT_PHONE`; any other value leaves
the redirect in force; staging and production ignore it; set only in the owner's Doppler `dev`
for the production-readiness walkthrough. Amend `SMS_REDIRECT_PHONE`'s comment to say it is
ignored while that switch is on.

- [ ] **Step 5: Use it in `lib/sms.ts`**

Compute `const realRecipientsInDev = isDev && env.SMS_DEV_SEND_TO_REAL_RECIPIENTS?.trim().toLowerCase() === 'true'`.
`redirectPhone` is set only when `isDev && !realRecipientsInDev`. The simulate condition becomes
`!credentials || (isDev && !realRecipientsInDev && !redirectPhone)`. Rewrite the two comments at
lines 81-82 and 134-137 so they state the rule with the switch.

- [ ] **Step 6: Run the two files again**

Run: the Step 3 command. Expected: all PASS.

- [ ] **Step 7: Force the switch off for the whole backend test suite**

In `backend/vitest.config.ts` `test`, add `env: { SMS_DEV_SEND_TO_REAL_RECIPIENTS: '' }` with a
one-line comment (tests run with Doppler `dev` injected; this keeps any test that reaches
`sendSMS` from texting a fixture number for real).

- [ ] **Step 8: Prove the guard holds with the switch on in the environment**

Run (bash): `cd backend && SMS_DEV_SEND_TO_REAL_RECIPIENTS=true node scripts/dev-local.mjs vitest run tests/unit/sms-delivery.test.ts tests/unit/sms-redaction.test.ts tests/routes/integrations-hubtel-test.test.ts`
Expected: all PASS. (`dev-local.mjs` runs Doppler with `--preserve-env`, so the shell value
reaches the run.)

- [ ] **Step 9: Breakage check — each protection must have a test that fails without it**

With `mutate.cjs` (`memory/tools/`, see its header for the spec format), one mutation at a time:
(a) `=== 'true'` → `!== undefined` in `sms.ts`; (b) drop `!realRecipientsInDev &&` from the
`redirectPhone` line; (c) drop the `env:` line from `vitest.config.ts`, run with
`SMS_DEV_SEND_TO_REAL_RECIPIENTS=true` in the environment. Expected: every mutation CAUGHT; each
file restored byte-identical. A "(no Tests line)" result is re-run alone before it is believed.

- [ ] **Step 10: Full gates**

Run: the targeted test files (the full suite only if the owner asks — Global Constraints) ·
`pnpm --filter backend typecheck` · `pnpm lint` · `pnpm audit:contracts` · the residue check
(`node scripts/dev-local.mjs node <memory/tools>/residue-check.cjs`).
Expected: suite green; typecheck 0 errors; lint 0 errors and no new warnings in the touched files;
contract audit clean; residue 0.

- [ ] **Step 11: Docs**

`secrets-and-integrations.md`: add the variable to the inventory next to `SMS_REDIRECT_PHONE`
(Doppler `dev` only, optional, what it does, never in `stg`/`prd`) and rewrite the "Local
development … never texts a real recipient" note to give both modes. Leave everything
uncommitted.

---

### Task 2: Prepare the walk

**Files:**
- Create: `project-docs/production-walkthrough/register.md`
- Create: `project-docs/staff-guide/screenshots/` (empty until the walk)
- Modify: `CLAUDE.md` (the design's row in the project-docs table: add the register's path)

**Interfaces:**
- Consumes: Task 1's switch.
- Produces: the register file and its row format, used by every later task; the screenshot
  folder; a database whose every phone number and e-mail the owner has approved.

- [x] **Steps 1–2: Wipe or keep the database** — answered by Task 0: the walk starts on a fresh
  native database holding only the admin. (The Docker database's 2026-10-26 records, among them a
  patient "Sarah Sackey" with `0200340000`, a number of unknown owner, stay in Docker and are never
  reached once Docker is off.)

- [ ] **Step 3: Contact audit**

A read-only scratch script lists every phone and e-mail in `user`, `staff`, `staff_contacts`,
`specialists` (`contact_phone`, `contact_email`), `patients` (`phone`, `email`, `guardianPhone`,
`guardianEmail`, `emergencyContactPhone`). Expected: only `admin@deneldental.com`. Run it again
before the switch is turned on if anything was added since.

- [ ] **Step 4: Turn the switch on and restart the backend** *(owner)*

Owner runs: `doppler secrets set SMS_DEV_SEND_TO_REAL_RECIPIENTS=true --project denel --config dev`
then restarts `pnpm --filter backend dev:local` in their terminal.
Check: the `:3000` process start time (`netstat -ano` → PID → `Get-CimInstance Win32_Process`)
is after the restart; `GET http://localhost:3000/api/health` answers. Nothing can be texted yet
(no Hubtel keys), which is the safe state Task 1's "no Hubtel keys" test pins.

- [ ] **Step 5: What the owner brings to part 1** *(owner)*

Hubtel Client ID, Client Secret and **approved** Sender ID; R2 account ID, access key, secret,
public and private bucket names, public bucket URL; a logo file; and for each person to be
created (doctor, receptionist, HR admin) a real name-or-alias, a real phone and a real e-mail of
someone who agreed. Sample figures for prices and taxes are invented on the spot (design §8).

- [ ] **Step 6: Visible browser check**

`browser_navigate` to `http://localhost:5173`. Expected: the owner sees a browser window with the
portal sign-in page on their screen. If the window is not visible, stop: either the Playwright
MCP is reconfigured to run headed, or the walk switches to the owner clicking while Claude guides
(design §5).

- [ ] **Step 7: Create the register**

`project-docs/production-walkthrough/register.md`: a header (purpose, link to the design, how to
read it, verdict legend), a **Flows** table with columns
`ID | Part | Flow | App → screen | What the system does | Result | Problems | Verdict | Owner's notes | Fix | Re-check | Chapter`,
a **Problems** section (`P1-01 …`: steps, what happened, what was expected, screenshot path,
severity), and a **Session log** (date, what was walked, where it stopped). Fill the Flows table
with Task 3's draft list, every Result `not walked`. IDs: flows `1.01`, problems `P1-01`.

- [ ] **Step 8: Docs**

Add the register's path to the `CLAUDE.md` row. Leave everything uncommitted.

---

### Task 3: Walk part 1 — admin setting up

**Files:**
- Modify: `project-docs/production-walkthrough/register.md`
- Create: `project-docs/staff-guide/screenshots/1.NN-<short-name>-<n>.png`

**Interfaces:**
- Consumes: Task 2's register and screenshot folder; the owner's Step 5 items.
- Produces: part 1's rows with Result and Verdict filled; problems `P1-NN`; screenshots; the
  people and settings parts 2–5 build on.

- [ ] **Step 1: Open the session**

Read the register and the design §4–§6. Show the owner the draft flow list below in plain words;
they add, drop or reorder. Write the agreed list into the register.

Draft flow list (order matters: storage before the logo, Hubtel before anyone is created):

| ID | Flow | Where |
|---|---|---|
| 1.01 | Admin signs in (portal and HR app) | portal `/auth`, HR `/auth` |
| 1.02 | Text messages: Hubtel keys, Sender ID, **Test** — the first real text, to the owner's phone | portal Settings → Integrations & APIs → Hubtel |
| 1.03 | File storage: R2 keys and storage routing; check with the logo upload in 1.05 | Integrations → R2, Storage routing |
| 1.04 | Clinic identity on messages: e-mail From, SMS sender name | Integrations → Branding |
| 1.05 | Clinic profile: name, contacts, operating hours; brand assets (logo); module visibility | Settings → Clinic Profile |
| 1.06 | Payment methods the clinic takes (cash, mobile money, card…) | Settings → Finance & Billing → Payment methods |
| 1.07 | Taxes and levies | Settings → Finance & Billing → Tax config |
| 1.08 | Services and prices, incl. the first-unit / additional-unit price | portal Services / Catalog |
| 1.09 | Specialties | Settings → Clinical & Charting → Specialties |
| 1.10 | Appointment types and automatic reminders — which run only once the built-in **cron engine** is switched on (`secrets-and-integrations.md` §4) | Settings → Scheduling; CRM & Messaging → CRM automations, SMS templates; Integrations → Cron engine |
| 1.11 | Doctor: Add specialist, then give them a login | portal Specialists |
| 1.12 | Receptionist: Add Staff with the Receptionist role and a first password | HR app → Staff → Add Staff |
| 1.13 | HR admin: Add Staff with the HR Administrator role | HR app → Staff → Add Staff |
| 1.14 | Each new person's first sign-in and forced password change | portal / HR app |
| 1.15 | Who can do what: roles and per-person access, as the owner sees it | HR app → Access Management |

Anything the patient visit (parts 2–3) later turns out to need is added to part 1 as `1.16…` and
walked then (design §3).

- [ ] **Step 2: Walk each flow, in order**

For each flow: say what it is for; drive one step at a time and say what each click does; stop at
every secret field and hand the mouse over; take the screenshots the guide will need; point out
anything odd or risky (design §4); ask the owner for the verdict; write the register row (what the
system does, Result, Verdict, owner's words). A problem gets a `P1-NN` entry and the walk
continues, unless it blocks the next flows (design §6.1). Expected per flow: a filled register row
and at least one screenshot of every screen the guide will describe.

- [ ] **Step 3: Close the session**

Write the session log line (date, flows walked, where it stopped). Give the owner the problems in
plain words, most serious first. This first session is the trial (design §5): ask the owner
whether to keep Claude driving or switch to them clicking, and record the answer in the register
header. Update the project memory file
(`denel_uat_and_training_guide.md`) with where the walk stands.
Expected: the register alone is enough for a fresh session to carry on.

---

### Task 4: Part 1 fix round and re-check

**Files:** decided per problem; appended to this plan as Task 4.1, 4.2, … before any code is
touched.

- [x] **Step 1: Go through part 1's problems with the owner — DONE 2026-10-28**

Every problem has a verdict in the register; the owner's last four answers (P1-01 fix, P1-02
leave, P1-03 also for a local test admin, three readings confirmed) are recorded; the register's
"Part 1 fix round — the list" shows nothing open. Six fix tasks, 4.1–4.6, group the changes.

- [x] **Step 2: Append the fix tasks to this plan — WRITTEN 2026-10-28, waiting for the owner's review**

Tasks 4.1–4.6 below, in this plan's format (files, interfaces, failing test first, gates, breakage
check). **The owner reviews them before anything is built.** Each task ends with the questions it
leaves to the owner (OQ-1a … OQ-6b); the answers are written into the task before it is built.

- [ ] **Step 3: Build the fixes** *(4.1–4.8 BUILT 2026-10-29; the final audit's fix wave, 4.9, runs from 2026-10-29)*

As appended, in the order 4.1 → 4.6; then 4.7 and 4.8 (added during the build, at the owner's
request and from a review finding — see "As built" below); then 4.9 (the fixes of the final
adversarial audit). Expected per fix: its test failed first and passes now; the targeted gates
below pass; its breakage check is CAUGHT.

#### As built — changes the reviews forced on the plan (2026-10-29)

The independent reviews of 4.2, 4.4 and 4.5 each changed or added work beyond the tasks as
written. What is now true, and where it is recorded:

- **Migrate first (review I1).** Production used to start the new container and then run the
  migrations; Better Auth's adapter selects every column the code declares, so between the two
  every sign-in and request failed (0232 had the same exposure; 0237 adds `session.appScope`).
  `deploy.yml` now runs `docker compose pull`, then `migrate.mjs` (on failure the previous `.env`
  is restored and the old container is untouched), then `up -d`; staging's backend deploy
  `needs: migrate-staging`. Consequence: a migration must be backward compatible with the image
  still running (additive, nullable), or be rare and documented (0236 rewrites stored SMS texts
  only the new image fills). CLAUDE.md "CI/CD → Migrate first"; header of `0236_new_system_defaults.sql`.
- **Who may take over or cut off a login (review I2).** An HR Administrator could reset the password
  of, deactivate or delete another HR Administrator, a trainer, a doctor with a staff record, even an
  Administrator's record. `canManageLoginOf` / `LOGIN_ACTION_REFUSALS` in `@denel/rbac` (one body with
  `canManageSessionsOf`) now guard `POST /api/staff/:id/reset-password`, any change of `status`
  and `DELETE /api/staff/:id` (`403 ADMINISTRATOR_ONLY`, before anything is written); the HR screens
  disable those buttons with the same sentence. Owner decision OQ-5a stands.
- **Closed doors of Better Auth (review I3, owner's decision).** The admin plugin's whole HTTP
  surface (`/api/auth/admin/*`: impersonate-user, set-role, ban-user, set-user-password, …) and
  `/api/auth/list-sessions` (it hands a caller the tokens of their other sessions) answer 404:
  each goes round a rule the app builds, and no app uses any of them. `CLOSED_AUTH_PATHS` /
  `CLOSED_AUTH_PREFIXES` / `isClosedAuthPath` in `backend/src/app.ts`; in-process `auth.api.*`
  calls and the hooks in `auth.ts` are untouched.
- **Task 4.4's two review rounds.** The refusal of a text a sender cannot fill moved from the
  screens to the one write path (`PATCH /api/reminder-templates/:id`, `PUT
  /api/appointment-type-reminders/:type`); placeholder parsing is linear and texts are capped at
  1000 characters (a 1 MB body had blocked the server for 189 s); the Bulk fill rule is one
  implementation (`fillBulkSms` in `@denel/utils`) shared by the server and both previews;
  Holidays fills per patient and sends no sender name; the 0236 guards compare slug names and the
  channel map; load failures disable Add / Edit / Delete with Try again.
- **Sign-in audit and sessions (4.2, 4.5).** Every staff sign-in is a Better Auth `session` row
  stamped with its app (`appScope`, migration 0237); the audit entry names the same app; the
  Sessions tab, My profile and `canManageSessionsOf` are documented in CLAUDE.md (RBAC section).

#### Rules for every fix task (4.1–4.9)

- **Test first, targeted tests only.** Write the test, watch it fail for the right reason, make it
  pass. Run only the test files the task names plus any file whose subject the change touches —
  **the full backend suite only if the owner asks** (owner's rule, 2026-10-27). *Owner,
  2026-10-29: "only run targeted tests; run the full suite once, after everything is done" — each
  package's whole suite runs ONCE, at Step 3b below, after the fresh reviewer's findings are
  fixed; until then, and after it, targeted tests only.*
- **Targeted gates after each task:** `pnpm --filter <package> typecheck` for each package touched ·
  `pnpm exec biome check <touched files>` (0 errors, no new warnings in the touched lines) ·
  `pnpm audit:contracts` when an API route or a frontend call changed.
- **Breakage check** (`mutate.cjs`, `memory/tools/`) of every new *rule* (not of pure wording): one
  protection at a time, the matching test must fail, the file is restored byte-identical.
- **Order matters:** later tasks may read earlier tasks' Interfaces; migrations take the next free
  numbers (0236, 0237, …) in task order.
- **Existing data:** the owner's local database already holds the sample setup from the walk (four
  payment methods, five appointment types, reminder stages, services, people). Every migration or
  default is a **no-op where the row already exists**, and never overwrites an admin's edit.
- **Backend changes need the owner's restart** of `pnpm dev:local` before they can be re-checked in
  the browser; frontend changes reload by themselves. Claude never restarts the owner's servers.
- **Nothing is committed** (owner's rule). Each task ends by writing its result into the register's
  *Fix* column and the executor's ledger.
- **Backend integration tests write to the real local database** — they are used only where a task
  names them, one file at a time, and `residue-check.cjs` must read 0 afterwards.
- **After 4.8:** the final audit — six read-only reviewers (security; data, migrations and deploy;
  patient texts and money; sync with spec and docs; UX and accessibility; test quality and the
  full-run prediction) read the whole round against the Review Focus below; every finding is fixed
  test-first (Task 4.9). *(Owner, 2026-10-29: no Opus agents — the reviewers and implementers run
  on Sonnet, and the controller reads each report against the code.)*

#### Review Focus for the fix round (what the tasks' own tests do not exercise)

1. A defaults migration overwrites or duplicates something the owner already created (payment
   methods, appointment types, the reminder stage) or an admin-edited SMS text.
2. A forced first change locks someone out (the change page failing, or the new password rule
   rejecting every password): the existing forced-change paths must still work and the recovery
   must be written down. *(Owner, 2026-10-29: the seeded admin is not forced — P1-03 is left out for
   now — so the "only admin flagged" case does not arise; re-add it if P1-03 comes back.)*
3. An audit entry or a log line carries a password, a token or a session id.
4. A session can be revoked by someone without the permission, or an admin signs themself out by
   accident.
5. An empty dark-logo slot renders a broken image, or the navy logo on the dark panel.
6. Hiding Integrations tiles makes a still-needed setup page unreachable (Hubtel, R2, Backup, Cron
   Engine and Storage Routing must stay reachable by URL and from the page).
7. The 12-character rule, now applied on every server route, rejects a legitimate existing flow
   (test fixtures, scripts, the staff Team-app sign-in that needs no password).
8. The matrix confirmation (or any new wording) promises something the code does not do.

- [ ] **Step 3b: The one full test run** *(owner, 2026-10-29: "only run it once after everything is done")*

After the fresh reviewer's findings are fixed and every task's targeted gates pass: each package's
whole suite, once — backend (`cd backend && node scripts/dev-local.mjs vitest run`, about eleven
minutes, writes to the walk's database and is rolled back; `residue-check.cjs` afterwards), portal,
hr, `@denel/utils`, `@denel/app-kit`; typecheck of every app and package; `pnpm lint`;
`pnpm audit:contracts`. Expected: everything passes, residue 0. A failure is fixed test-first and
only the failing files are run again — the whole suite is not repeated.

- [ ] **Step 4: Re-check in the browser** *(owner restarts the backend first if backend code changed)*

Walk every fixed flow again, plus every kept flow a fix touched. Expected: each fixed flow's
Re-check column reads `works`; no kept flow regressed.

### Task 4.1: Words, labels and small clean-ups

Fixes **P1-01, P1-18, P1-19, P1-22, P1-08 (the note only), the line added at 1.07, P1-28**. Seven
small changes with no new behaviour for patients or money: what a screen says, which name it shows,
and two requests / prompts that should not happen. The two shared lists (role names, what a doctor
gets) live in `packages/rbac` so the portal, the HR app and the tests read the same words. Built in
this order: **P1-22 → P1-19 → P1-18 → P1-08 + 1.07 → P1-28 → P1-01**.

**Files:**
- **P1-22 — one name per role.**
  - Modify `packages/rbac/src/index.ts`: `ROLE_NAMES: Readonly<Record<string, string>>` (the seven names of `backend/src/config/roles.config.ts`: Administrator, HR Administrator, Doctor, Receptionist, External Trainer, Lab Technician, Staff) and `roleLabel(roleId: string | null | undefined, storedName?: string | null): string` — no role → "No role"; a built-in role → its name from `ROLE_NAMES`; a custom role → its stored name, else the id in Title Case. Re-export both from `portals/src/lib/modules.ts` and `hr/src/lib/modules.ts`.
  - Replace every hand-made formatter (found by the research; the scan test below finds any that remain): `portals/src/shared/components/user-menu.tsx:27` and `hr/src/shared/components/user-menu.tsx:20-27` (`formatRoleLabel`), `hr/src/features/staff/pages/staff.tsx:440-441` (the "Hr Admin" the walk saw), `staff/pages/detail.tsx:403,791`, `staff/pages/attendance.tsx:240`, `staff/pages/performance.tsx:74`, `performance-detail.tsx:215`, `memos.tsx:94`, `staff/components/lateness-log-section.tsx:138`, `access-management/pages/index.tsx:166`, `pages/trainer/TrainingPage.tsx:367`, and `portals/src/features/access-management/pages/index.tsx:124,417`; drop the CSS `capitalize` that was patching them. The Team app's `team/src/pages/ProfilePage.tsx:611` is out of this round.
  - Three label tables that say "Admin" read `ROLE_NAMES` instead: `hr/src/lib/roles.ts:7` (also gains `hr_admin`, which the Memos audience picker could not offer), `hr/src/__mock__/team-members.ts:48`, `hr/src/features/staff/role-access.ts:19` (its test, `hr/tests/unit/role-access.test.ts:63`, pins "Admin" and is updated).
- **P1-19 — the Add specialist text says what a doctor really has.**
  - Modify `packages/rbac/src/index.ts`: `DOCTOR_PORTAL_ACCESS: ReadonlyArray<{ text: string; modules: readonly string[]; actions: readonly string[] }>` and `describeDoctorPortalAccess(): string`. Each line names the modules and the actions the doctor role really holds on them (hierarchy applied, `roles.config.ts` + the doctor bundles); the sentence is built from the lines. *Proposed wording (the drift test below decides what is true):* "Gives them the Doctor role in the clinic portal: patients and appointments (view and update); medical records, X-rays and estimates (view, add and update); orthodontic consent and insurance (view and update); services (view, and propose changes for an administrator to approve); the dashboard, labs, items, reports and analytics (view only). No payments, no staff or payroll access, and no Team app."
  - Modify `portals/src/features/specialists/components/add-specialist-sheet.tsx` (:279-284, "full clinical access — patients, appointments, records, labs, payments and consents", and the comment at :64-68) to render it. (`roles.config.ts:57` — "full access to patient and appointment data" — overstates too; left alone.)
- **P1-18 — the specialty shows its display name.**
  - Create `portals/src/features/specialists/specialty-label.ts`: `specialtyLabel(code: string | null | undefined, options: { name: string; displayName?: string | null }[]): string | null` (the option's display name, else the code with `_` → space in Title Case, else `null`) and `useSpecialtyLabel()` over `useApiQuery(['lookups', 'specialties'], listSpecialtyOptions)` — the key both specialist sheets already share. The lookup returns active rows only, hence the fallback.
  - Use it at `portals/src/features/specialists/pages/index.tsx:154` and `pages/detail.tsx:395` and `:508`; and (question OQ-1b) at `portals/src/features/analytics/pages/specialist.tsx:406` and `portals/src/features/kiosk/pages/index.tsx:416`, which show the raw code too.
- **P1-08 and 1.07 — two notes.**
  - `portals/src/features/settings/components/operating-hours-section.tsx:116-119`: "Clinic hours per day, for information only. Nothing in the system uses them: they do not limit bookings or decide when reminders are sent." (Nothing in the repo reads `operating_hours` — checked.)
  - `portals/src/features/tax-config/pages/index.tsx:254-264` (and, question OQ-1c, the HR copy `hr/src/features/tax-config/pages/index.tsx:320`): under the General Taxes intro, `<p role="note" className="mt-1 text-xs font-medium text-amber-700">The rates shown must be confirmed by the clinic's accountant before the clinic goes live.</p>`, visible while the rates are still loading.
- **P1-28 — no leave-page prompt when nothing is unsaved.** The cause (read in the code): `hr/src/shared/hooks/use-form-dirty-guard.ts:43` arms a `beforeunload` listener when the hook mounts, and `hr/src/features/staff/pages/detail.tsx:270-293` always mounts four edit sheets; a closed sheet compares its empty state to the saved record (identity `''` against `staff.fullName`, access "unassigned" against `staff.role`), so it counts as "dirty" and leaving by address prompts on every tab. (The Compensation tab registers nothing.)
  - Modify `hr/src/shared/hooks/use-form-dirty-guard.ts`: a required `open: boolean` option; `export function hasUnsavedWork(s: { open: boolean; isDirty: boolean }): boolean` (`open && isDirty`); the `beforeunload` listener is attached only while it is true. Pass `open` at the eight callers: `edit-identity-sheet.tsx:134`, `edit-access-sheet.tsx:154`, `edit-employment-sheet.tsx:121`, `edit-personal-sheet.tsx:173`, `add-document-dialog.tsx:59`, `file-leave-sheet.tsx:172`, `team-member-sheet.tsx:414`, `staff-credentials-tab.tsx:413`. (The portal has a copy of the hook with the same listener and ~15 callers; its sheets compare to empty state, so none was seen to prompt — *noted, not changed*.)
- **P1-01 — the sign-in page asks only what a signed-out visitor may read.** The two refused requests (read in the code): `portals/src/lib/branding-context.tsx:43` mounts on every route and calls `getBranding()` (`lib/actions/branding.ts:45-51`), which asks the session-guarded `/api/integrations/branding` first and falls back to `/branding/public` after the 401; and `features/auth/guards/DashboardLayout.tsx:139-145` draws the shell while it is still "checking", so `Sidebar` (`sidebar.tsx:243`) asks `/api/settings/kv/module_visibility` before `getSession()` has answered (this one shows only when the visit enters through a protected address such as `/`).
  - Modify `portals/src/shared/hooks/use-module-visibility.ts`: `useModuleVisibility(enabled = true)` passes `enabled` to the query. `Sidebar` (`sidebar.tsx:243`) and `MobileNav` (`mobile-nav.tsx:106`) take a `signedIn` flag from `DashboardShell` (true once `getSession()` returned a user — it is set before the permissions call, so the nav does not flash a hidden module).
  - Modify `portals/src/lib/actions/branding.ts`: `getPublicBranding = () => api.get<BrandingConfig>('/api/integrations/branding/public')`; `getBranding` stays for signed-in callers. Modify `portals/src/lib/query-keys.ts` (:361): `brandingPublic: () => ['settings', 'branding', 'public'] as const`.
  - Modify `portals/src/lib/branding-context.tsx`: `BrandingProvider` asks **only** `getPublicBranding` (key `brandingPublic()`); new `SignedInBrandingProvider` (same file) asks `getBranding` (key `branding()`) and merges it over `useBranding()`. Modify `DashboardLayout.tsx` to wrap its ready branch (:162-) in `SignedInBrandingProvider`. The branding form (`branding-config-card.tsx`) invalidates **both** keys on save.
- **Tests** (new unless noted):
  - portal — `tests/unit/use-module-visibility.test.tsx`, `tests/unit/branding-context.test.tsx`, `tests/unit/dashboard-layout-signed-out.test.tsx` (real `Sidebar`; mock `@/app/modules/registry`, `getSession` → null), `tests/unit/specialty-label.test.ts`, `tests/unit/add-specialist-sheet.test.tsx`, `tests/unit/settings-notes.test.tsx` (mock `api.get`); extend `tests/unit/specialists-list-page.test.tsx`; re-run unchanged `tests/unit/change-password.test.tsx` and `tests/unit/sidebar-horizontal-logo.test.tsx`. Portal tests use jsdom and Testing Library (`tests/unit/_test-utils.tsx`).
  - hr (Node only — no browser tests there) — `tests/unit/role-label.test.ts`, `tests/unit/form-dirty-guard.test.ts`; update `tests/unit/role-access.test.ts`.
  - backend — extend `tests/unit/rbac-config.test.ts` (model: the `ROLE_SCOPES` drift test at :162 and its `actionsOn` helper).

**Interfaces:**
- Produces `ROLE_NAMES`, `roleLabel`, `DOCTOR_PORTAL_ACCESS`, `describeDoctorPortalAccess` (from `@denel/rbac`); `specialtyLabel`, `useSpecialtyLabel`; `getPublicBranding`, `queryKeys.settings.brandingPublic()`, `SignedInBrandingProvider`; `useModuleVisibility(enabled?: boolean)`; `hasUnsavedWork`, and `useFormDirtyGuard`'s required `open`.
- Consumes (unchanged): the doctor role's real permissions (`resolveRolePermissions`); `GET /api/integrations/branding/public`; `listSpecialtyOptions`.

**Wording the tests assert:** operating hours — "for information only", no "yet"; tax note — "must be confirmed by the clinic's accountant before the clinic goes live"; the Add specialist text never contains "payments and consents" and never contains "payments" except in "No payments"; the role "hr_admin" reads "HR Administrator" in every list and menu.

- [ ] **Step 1: Write the failing tests**
  - `rbac-config.test.ts`: **"each line of the doctor's portal access holds exactly its actions"** (for every module in a line, the doctor role's resolved actions equal the line's); **"no module the doctor holds is missing from the list"**; **"payments, payroll and staff hold nothing for the doctor"**; **"the frontends show the same role names"** (every `ROLE_NAMES` entry equals the name in `roles.config.ts`).
  - `role-label.test.ts` (hr): `hr_admin` → "HR Administrator"; a custom role → its stored name; no role → "No role"; **"no file in hr/src or portals/src formats a role by hand"** (source scan: no `roleId`/`role` value passed through `.replace(/_/g, ' ')` or a `capitalize` class near it).
  - `add-specialist-sheet.test.tsx`: **"shows the shared access text and never says payments and consents"**.
  - `specialty-label.test.ts` and `specialists-list-page.test.tsx` (extend): **"shows the display name, never the code"**; **"falls back to a readable name for a retired specialty"**.
  - `settings-notes.test.tsx`: **"operating hours say for information only"**; **"General Taxes carries the accountant note, also while loading"**.
  - `form-dirty-guard.test.ts` (hr): **"a closed sheet is never unsaved work, even when its form differs from the record"**; **"an open edited form is"**; **"every useFormDirtyGuard call in hr/src passes open"** (source scan).
  - `use-module-visibility.test.tsx`: **"does not ask while disabled"**; **"asks once enabled"**. `branding-context.test.tsx`: **"a signed-out page asks only the public branding"**; **"the signed-in provider merges the full config over the public one"**. `dashboard-layout-signed-out.test.tsx`: **"a signed-out visit never asks the full branding or module_visibility"** (key assertion: `api.get` is never called with either path).
- [ ] **Step 2: Run them and see the right ones fail**
  Backend: `cd backend && node scripts/dev-local.mjs vitest run tests/unit/rbac-config.test.ts`
  HR: `cd hr && node node_modules/vitest/vitest.mjs run tests/unit/role-label.test.ts tests/unit/form-dirty-guard.test.ts tests/unit/role-access.test.ts`
  Portal: `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/use-module-visibility.test.tsx tests/unit/branding-context.test.tsx tests/unit/dashboard-layout-signed-out.test.tsx tests/unit/specialty-label.test.ts tests/unit/add-specialist-sheet.test.tsx tests/unit/settings-notes.test.tsx tests/unit/specialists-list-page.test.tsx tests/unit/change-password.test.tsx tests/unit/sidebar-horizontal-logo.test.tsx`
  Expected: each new test FAILS for its own reason (the helper is missing, the text is the old text, the request is made); the two re-run files PASS.
- [ ] **Step 3: Implement** in the order above.
- [ ] **Step 4: Run the same commands again.** Expected: all PASS.
- [ ] **Step 5: Gates** — `pnpm --filter portal typecheck` · `pnpm --filter hr typecheck` · `pnpm --filter backend typecheck` · `pnpm --filter @denel/rbac typecheck` (if the package has one) · `pnpm exec biome check` on the touched files.
- [ ] **Step 6: Breakage check** (`mutate.cjs`): (a) make `useModuleVisibility` ignore `enabled`; (b) make `hasUnsavedWork` ignore `open`; (c) put "payments" back into the doctor access line; (d) make `roleLabel('hr_admin')` return "Hr Admin"; (e) make `BrandingProvider` ask `getBranding` again. Each must be CAUGHT.
- [ ] **Step 7: Record** — the register's *Fix* column (P1-01, P1-18, P1-19, P1-22, P1-08, 1.07, P1-28); one ledger line.
- [ ] **Step 8: Re-check in the browser** — portal sign-in page, signed out, console open: no red 401 (typed address `/auth/login` and protected address `/`); HR Staff list shows "HR Administrator" for Dan, the name menus show the same; Add specialist's access line matches the Doctor's Access tab; Specialists list shows "General Dentistry"; click a Profile tab on a staff page and reload — no prompt; Operating Hours and General Taxes notes read as above.

**Open for the owner:**
**Owner's answers (2026-10-29): all three yes.**
- **OQ-1a — yes:** with one source for role names, the Administrator is called **"Administrator"** (its own name) where Add Staff and Edit access say "Admin" today.
- **OQ-1b — yes:** the two other places that show the raw specialty code (the specialist analytics page and the kiosk) are fixed with the same helper.
- **OQ-1c — yes:** the same accountant line goes on the HR app's copy of the tax page.

**Review Focus:** (1) a signed-in page still gets the full branding (the sidebar uses `shortName`, which the public payload lacks); (2) the sidebar does not flash a module the admin has hidden; (3) a custom role (created in the HR app) still shows its own name; (4) an open, edited staff sheet still warns on close and on reload; (5) the doctor line in Add specialist cannot drift from the real role (the test reads the role config).

---

### Task 4.2: Passwords and first sign-in — one rule, My profile, the audit trail

Fixes **P1-16, P1-23, P1-04, P1-36** (P1-36 found while reading). **P1-03 — forcing the seeded
admin to choose their own password at first sign-in — is LEFT OUT FOR NOW (owner, 2026-10-29,
answer to OQ-2a).** Consequence, so nobody is surprised later: the seeded admin keeps signing in with
the documented first password and is never forced to change it, and the production deploy keeps
re-syncing that login's password from Doppler (`backend/src/scripts/seed-admin.ts` and
`.github/workflows/deploy.yml:586-594` are **not touched**). The risk stays open in the register
(P1-03 — *to settle before go-live*); the admin-setup chapter must tell the live admin to create their
own named administrator account for daily work and to treat the seeded admin as the recovery login
(a password changed in the app is put back by the next deploy — the existing comment in
`seed-admin.ts`). The owner's rule (2026-10-28) *every account another person created must choose its
own password at first sign-in* still holds for the paths that already flag the account (Add Staff,
Add specialist, registration approval, an admin-set reset): that mechanism exists
(`user.mustChangePassword`, `requirePasswordChange` / `clearPasswordChange`, the
`enforcePasswordChange` middleware, the change page in both apps) and is not rebuilt here. The
owner's other rule stands: a first sign-in and a password change leave a record (who, when, from
where). Built in this order: **P1-16 (one rule) → P1-23 (the record) → P1-04 (My profile)**, then
P1-36 (a one-line door), so the profile page and the forced change both use the one rule.

**Files — P1-16, one rule everywhere.**
- Create `packages/utils/src/password-policy.ts` (exported from `packages/utils/src/index.ts`; precedent `crm-policies.ts`): `MIN_PASSWORD_LENGTH = 12`, `MAX_PASSWORD_LENGTH = 200`, `PASSWORD_RULE_HINT` (one sentence every screen shows), `checkPasswordPolicy(password, identifier?)` — moved **unchanged** from `backend/src/lib/password-policy.ts` (same 12 characters, same denylist `password passw0rd qwerty letmein welcome admin changeme denel framada dental clinic`, same messages), and `validatePasswordChange({ current, next, confirm, identifier?, mode: 'forced' | 'own' })` → `{ ok: true } | { ok: false; error: string }` (current present, confirm matches, new differs from current, then the policy; `mode` only changes the wording: "the password you were given" / "your current password"). `backend/src/lib/password-policy.ts` re-exports the policy and keeps `isSameAsCurrent` (argon2 verify stays on the server). `packages/app-kit/src/auth/password.ts` (its own copy: min 12 / max 128, no word list) is DELETED together with its three exports (`MAX_PASSWORD_LENGTH`, `MIN_PASSWORD_LENGTH`, `validateNewPassword`) — **controller ruling 2026-10-29: app-kit keeps no password rule and gains no new dependency** (it is not linked to `@denel/utils` today; adding the link needs a package install under the owner's running dev servers and a lockfile change). HR's forced-change page (the only user of those exports) and its My profile page import `validatePasswordChange` and `MIN_PASSWORD_LENGTH` from `@denel/utils`, which HR already depends on; app-kit's `changePassword(current, next, opts?: { mode?: 'forced' | 'own' })` changes only the wording of the wrong-current-password answer (default `forced`, unchanged). Cost if wrong: a future package that wants to validate a password must depend on utils itself.
- Server — apply `checkPasswordPolicy(password, email)` where a person sets another's password: `backend/src/routes/staff-core.ts` (:447 and :1936 now `min(10)`; :1798 has the policy but not the e-mail), `backend/src/routes/specialists.ts` (:47, :54, :264), `backend/src/routes/staff-portal.ts:1737` (no e-mail passed); `packages/types/src/staff.ts:354` `defaultPassword` becomes `min(1)` (the route owns the rule); the API documents `backend/src/lib/openapi-spec.ts` (:217 says 8, :3786 and :3859 say 10). Already right, unchanged: `routes/users.ts:117,178`, `routes/staff-registration.ts:786`.
- Server — Better Auth sets a password with **no** policy on three of its own endpoints. In the `before` hook (`backend/src/auth.ts:339`, which today only refuses "same as current") add `checkPasswordPolicy(newPassword)` for `/change-password`, `/reset-password` and `/admin/set-user-password` → `400` with the policy's sentence.
- Screens — each shows `PASSWORD_RULE_HINT` and runs the same function: portal `features/specialists/components/add-specialist-sheet.tsx` (:105, :300) and `grant-login-dialog.tsx` (:20, :62, :128), `features/auth/pages/reset-password/index.tsx` (:61-93, says 8) and its `actions.ts:12`, `forgot-password/index.tsx` (:22, :92, :211-225, says 8), `change-password/actions.ts:7` (a third copy); hr `features/staff/components/team-member-sheet.tsx` (:459 — it trims before counting, :1200), `edit-access-sheet.tsx` (:195, :403-420), `features/auth/pages/forgot-password.tsx` (:80, :203-218, says 8), `features/staff/role-access.ts:86` (own constant); `reports/src/pages/auth/reset-password/index.tsx` (:85, :121-140, says 8 — not on the owner's list, same rule). `account-creation-workflows.md` (:49, :75, :130) says 10 and is corrected.
- Tests — see the list below. **Fixtures:** `a-long-enough-password` contains the banned word "password" and is 21 characters; the nine integration files that send it (or `a-long-first-password`) through the real routes would start getting `400`. They import the EXISTING `TEST_PASSWORD` (`'Correct-Horse-Battery-93'`, already exported by `backend/tests/integration/_session.ts:15` and already a valid password) — no second constant is added; a test that needs a second, different password defines a local one that passes the policy; `portals/tests/unit/grant-login-dialog.test.tsx:84-92` gets the same kind of fix (a literal that passes the policy).

**P1-03, the seeded admin — not in this task (owner, 2026-10-29).** Nothing here touches
`seed-admin.ts`, the deploy step, the forced-change pages' copy or the local-login lines in
`CLAUDE.md`. If the owner brings it back, the design is on record: a pure `planAdminSeed({ existing,
credentialMatchesSeed, forceReset })`, the insert flagged `mustChangePassword: true`, a deploy that
leaves a password the admin chose alone, and `SEED_ADMIN_RESET_PASSWORD=1` as the one deliberate way
back in.

**Files — P1-23, the record.** Nothing is written to `audit_logs` for a sign-in or a password change today: `auditMiddleware` names the actor from the request's session, a first sign-in has no cookie yet, and `/change-password` deletes the caller's own session before the response (so neither leaves a row, and an `auth/create` row appears only when a stale cookie is sent — naming the *previous* user). Sign-ins are in `auth_events` (`app.ts:439-451`, migration 0220), but with no user id and no screen reads that table.
- Create `backend/src/lib/auth-audit.ts`: `authAuditEntry(input)` (pure: `{ module: 'auth', action: 'sign_in' | 'password_changed', entityId: userId, entityName: name, ipAddress, userAgent, changes: { appScope, wasForced?, by: 'self' } }`) and `recordAuthAudit(db, input)` (fire-and-forget, never throws, wraps `createAuditLog`). **Never put the response body or a session token in `changes`**; `redactSecrets` blanks any key containing "password" or "token", so the keys are `wasForced`, `appScope`, `by`.
- Modify `backend/src/app.ts` (the `/api/auth/*` catch-all, :301-470) and `backend/src/lib/auth-events.ts`: for `/api/auth/sign-in/*` that succeed, take the user id and the `mustChangePassword` flag from `response.clone().json()`, record the audit entry and add `userId` to the existing `sign_in` auth event; for `/api/auth/change-password`, read the caller with `getCurrentUser` **before** `auth.handler` (as `signingOut` does at :415), record `password_changed` after a success, and add `'password_changed'` to `AuthEventName` (`password_set_by_admin` is declared but never emitted — left); call `c.set('skipAudit', true)` for these paths so the misattributed generic rows stop. The client address is `clientIp(c)`, never `x-forwarded-for`. Failures stay in `auth_events` only (`audit_logs.userId` is NOT NULL and cascades on user delete).
- **P1-36 (found):** `/api/auth/sign-in/username` (the username plugin, `auth.ts:457`; the staff-ID handle) is mounted, **no app uses it** (no client calls it; the Team app signs in by phone and text code), and it sits outside the per-account lockout and the trail: `isSignIn` in `app.ts:341` matches `/api/auth/sign-in/email` only. *Recommended (OQ-2b):* the catch-all answers `404` for it. The plugin stays (it supplies the staff-ID column).

**Files — P1-04, My profile.**
- Create `packages/ui/src/blocks/profile.tsx` (exported from `blocks/index.ts`; both apps depend on `@denel/ui`): `ProfileDetails({ name, email, phone, roleName })` and `ChangeOwnPasswordForm({ identifier, onSubmit })` where `onSubmit(current, next)` resolves `{ ok: true } | { ok: false; error: string }`; it runs `validatePasswordChange({ mode: 'own', … })` first and shows `PASSWORD_RULE_HINT`.
- Portal: create `portals/src/features/profile/pages/index.tsx` and `portals/src/app/modules/profile.tsx` (route `/profile`, `navItems: []`, added to `app/modules/registry.ts`); `portals/src/app/route-access.ts` gains `SELF_SERVICE_PREFIXES = ['/profile']`, honoured by `isPortalPathAllowed` (without it a non-admin is refused the page); `portals/src/lib/permissions-context.ts` carries `roleName` (the payload already has it: `/api/auth/permissions`, `routes/auth.ts:210`); `portals/src/shared/components/user-menu.tsx` gets "My profile" above Logout (:170). The page reads name, e-mail and phone from the session user and calls `authClient.changePassword({ currentPassword, newPassword, revokeOtherSessions: true })`; on success it stays on the page and says "Password changed. You were signed out of your other devices." A wrong current password shows "Your current password is not correct."
- HR: create `hr/src/features/profile/pages/index.tsx`, add `<Route path="/profile">` inside the `HrLayout` group of `hr/src/app/router.tsx`, "My profile" in `hr/src/shared/components/user-menu.tsx` (:125), the change through app-kit's `changePassword(current, next, { mode: 'own' })` (own-mode error text). The external trainer's `/trainer/profile` stub stays.
- Server: `backend/src/auth.ts` rate rule `'/change-password': { window: 60, max: 5 }` (today only the global 100 per minute applies, :253). Note for the screen: Better Auth deletes **all** of the person's sessions on a change and issues a fresh one, so the Team-app sessions end too.

**Interfaces:**
- Produces from `@denel/utils`: `MIN_PASSWORD_LENGTH`, `MAX_PASSWORD_LENGTH`, `PASSWORD_RULE_HINT`, `checkPasswordPolicy`, `validatePasswordChange`. From the backend: `authAuditEntry`, `recordAuthAudit`. From `@denel/ui`: `ProfileDetails`, `ChangeOwnPasswordForm`. Portal `SELF_SERVICE_PREFIXES`.
- Consumes (unchanged): `user.mustChangePassword`, `requirePasswordChange`, `clearPasswordChange` (cleared at `auth.ts:200` e-mailed reset, `auth.ts:372` after `/change-password`, `staff-portal.ts:1811` Team forgot-password; `update-user` cannot clear it), `enforcePasswordChange` (portal and HR calls only; `/api/auth/*` and the public routes pass), `createAuditLog`, `recordAuthEvent`.

**Tests** (new unless noted):
- `packages/utils/src/password-policy.test.ts`: the cases of today's policy (length 12, each denylist word, repeated character, only digits, contains the e-mail's local part) **plus** `validatePasswordChange` in both modes — run `pnpm --filter @denel/utils test`.
- backend, DB-free — `tests/unit/password-routes-use-policy.test.ts` (source scan): **"every file that calls hashPassword( or setUserPassword( also calls checkPasswordPolicy("**; **"no password rule of 8 or 10 remains in routes, types or the API documents"** (fails today on `staff-core.ts` and `specialists.ts`). `tests/unit/auth-audit.test.ts` (mock `createAuditLog`): **"the entry names the user and the app, not the response"**; **"redactSecrets leaves the entry's changes unchanged"**; **"the serialised entry contains neither 'token' nor 'password'"**; **"a rejecting insert is swallowed"**. Extend `tests/unit/auth-hardening.test.ts` (the L9 block still passes through the re-export; add: **"Better Auth's three password endpoints refuse a weak password"**, with a fake `ctx`). A test that `/api/auth/sign-in/username` answers 404 (route test with the Better Auth handler mocked).
- backend, real database (writes; one file at a time, then `residue-check.cjs` must read 0; **the owner's approval of this plan is the go-ahead**): the nine files that change fixture — `tests/integration/doctor-onboarding.test.ts`, `grant-doctor-login.test.ts`, `grant-login-route.test.ts`, `specialist-create-route.test.ts`, `specialist-status-route.test.ts`, `specialist-status.test.ts`, `staff-personal-children.test.ts`, `staff-personal-data.test.ts` (18 sites), `unique-violations.test.ts` — and a new `tests/integration/auth-audit-trail.test.ts` (model: `must-change-password.test.ts` and `_session.ts`): **"a first sign-in and a password change each leave one audit row naming that person, the app and the address, and nothing else is recorded for them"**.
- app-kit — in `packages/app-kit/tests/create-auth.test.tsx`: the `validateNewPassword` block is removed (its cases live in `packages/utils/src/password-policy.test.ts` since Part A); add **"changePassword in own mode says 'Your current password is not correct.'"** and keep the forced-mode test ('The password you were given is not correct.').
- portal — `tests/unit/profile-page.test.tsx` (mock `authClient`): **"shows name, e-mail, phone and role"**; **"a wrong current password shows an alert"**; **"success calls changePassword with revokeOtherSessions: true and stays on the page"**; **"a password containing the clinic's name is refused unsent"**; **"never says 'you were given'"**. Extend `tests/unit/route-access.test.ts`: **"/profile is open to every signed-in role; /profiles is not"**. `tests/unit/password-rule-copy.test.ts` (source scan over `portals/src`, `hr/src`, `reports/src`): **"no screen states a password rule of 8 or 10 characters"**. Update `grant-login-dialog.test.tsx` (fixture); re-run `change-password.test.tsx`.
- hr has no browser tests; its copy is covered by the source scan above and its rule by the shared function.

- [ ] **Step 1: Write the failing tests** (the list above).
- [ ] **Step 2: Run them and see the right ones fail**
  `cd packages/utils && pnpm exec vitest run src/password-policy.test.ts` · `cd backend && node scripts/dev-local.mjs vitest run tests/unit/password-routes-use-policy.test.ts tests/unit/auth-audit.test.ts tests/unit/auth-hardening.test.ts` · `pnpm --filter @denel/app-kit test` · `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/profile-page.test.tsx tests/unit/route-access.test.ts tests/unit/password-rule-copy.test.ts tests/unit/grant-login-dialog.test.tsx tests/unit/change-password.test.tsx`
  Expected: each new test FAILS for its own reason (the module is missing; the route still says 10; no `/profile`); the existing L9 block and `change-password.test.tsx` PASS.
- [ ] **Step 3: Implement** in the order P1-16 → P1-23 → P1-04 → P1-36. **First** write the Better Auth `before`-hook test and see it fail, then the hook: a faulty hook is the one way this task can lock people out (every new password refused).
- [ ] **Step 4: Run the same commands again.** Then the nine integration files and `auth-audit-trail.test.ts`, one at a time, `residue-check.cjs` after each. Expected: all PASS, residue 0.
- [ ] **Step 5: Gates** — `pnpm --filter backend typecheck` · `pnpm --filter portal typecheck` · `pnpm --filter hr typecheck` · `pnpm --filter reports typecheck` · `pnpm --filter @denel/utils typecheck` · `pnpm --filter @denel/app-kit typecheck` · `pnpm --filter @denel/ui typecheck` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts` (routes and calls changed).
- [ ] **Step 6: Breakage check** (`mutate.cjs`): (a) remove `checkPasswordPolicy` from one admin-set route; (b) remove it from the Better Auth hook; (c) put `changes: { password… }`-style data into the audit entry (a key containing "token"); (d) drop `revokeOtherSessions: true`; (e) let `/profile` through `isPortalPathAllowed` for `/profiles`; (f) let `/api/auth/sign-in/username` through. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — `CLAUDE.md` (the password lines only — the local-login line stays), `project-docs/secrets-and-integrations.md`, `project-docs/account-creation-workflows.md`; the register's *Fix* column (P1-16, P1-23, P1-04, P1-36; P1-03 stays "left out for now"); one ledger line. **Owner restarts the backend** before the re-check.
- [ ] **Step 8: Re-check in the browser (after the restart)** — "My profile" from the name menu in the portal and the HR app: change a password (the owner types it), a wrong current password is refused, a weak one is refused with the same sentence on every screen (Add specialist, Grant login, Add Staff, the reset pages); the audit log shows the sign-in and the password change with the person, the app and the address; the unused staff-ID sign-in answers 404. The admin's own password is **not** changed in this re-check (P1-03 is out): use a tagged throw-away administrator or a non-admin test person for the profile page.

**Owner's answers (2026-10-29):** **OQ-2a — leave out for now** (P1-03 above). **OQ-2b — yes:** the unused staff-ID sign-in door is closed (P1-36) — nothing uses it, and it is the one password sign-in outside the lockout and the record.

**Review Focus:** (1) no password, token or session id in any audit entry, log line or error answer; (2) the 12-character rule, now on every route, does not break a legitimate flow: test fixtures, scripts, the Team-app sign-in (which has no password), **the seeded admin's sign-in** (the seed bypasses the rule by design — the rule applies only when a password is *set through the app*); (3) the profile page works for every role that signs in (a receptionist reaches `/profile`); (4) the new `before` hook runs for the three endpoints only, and a faulty hook cannot lock a flagged person out (the forced-change path for admin-created accounts still works).

---

### Task 4.3: Setup screens — the Integrations page, one sender name, two logos, a Run button that explains

Fixes **P1-05, P1-06, P1-07, P1-15**. Four small, independent changes to the setup screens; one
backend route file (`backend/src/routes/integrations.ts`) carries three of them, so they are built
in this order: **P1-15 → P1-06 → P1-05 → P1-07**. No migration (the branding config is a `jsonb`
value; a stored config without the new field reads as `null`). No change to `lib/sms.ts`.

**Files:**
- **P1-05 — a hub that tells the truth.**
  - Modify `backend/src/routes/integrations.ts`: new `GET /resend` (`verifySession()`, `checkPermission(MODULE, READ)`) returning `{ success: true, data: { configured: boolean } }` where `configured = !!process.env.RESEND_API_KEY?.trim()` — the same variable `routes/email.ts:66` checks before it sends. **The key itself is never returned.** (`GET /api/email/status` is the send *history*, not the setup; do not reuse it.)
  - Modify `portals/src/lib/actions/integrations.ts`: `getEmailIntegrationStatus = () => api.get<{ configured: boolean }>('/api/integrations/resend')`.
  - Create `portals/src/features/integrations/lib/hub-tiles.ts` (pure): `HUB_TILE_IDS`, `visibleTiles`, `emailTileStatus`.
  - Modify `portals/src/features/integrations/pages/index.tsx`: `StatusKind` gains `'not_set_up'` ("Not set up") and `'unknown'` ("Couldn't check") with styles and labels (:278-294); `STATUS_RESOLVERS` gains `'resend-email'`; the tile list rendered is `visibleTiles(INTEGRATIONS)` (:360); the Resend tile (:154-160) says "Transactional email (receipts, reports, notifications). Set on the server, not on this page." and a tile **without** `configHref` shows that sentence's short form ("Set on the server") in place of the greyed "Configure" button (:390-394); the resolver-failure fallback (:330) becomes `'unknown'`, not `'needs_config'`. The other tiles stay in `INTEGRATIONS` and their routes (`portals/src/app/modules/integrations.tsx`) are untouched — a tile comes back by adding its id to `HUB_TILE_IDS`.
- **P1-06 — the sender name lives on Hubtel's page only.**
  - Modify `portals/src/features/integrations/components/branding-config-card.tsx`: delete the "SMS Sender ID" box (:933-943) and its client check in `handleSave` (:278-281); the "Outbound channels" grid (:932) becomes `md:grid-cols-2`; add under it one line: "The name text messages come from is set on the Hubtel page." with `<Link to="/integrations/hubtel">` (import `Link` from `react-router-dom` if not there).
  - Modify `backend/src/routes/integrations.ts`: `PUT /branding` (:511-529) ignores an incoming `smsSenderId` (the stored legacy value stays as the last fallback in `lib/sms.ts`) and no longer carries the 11-character check (:521-524); **`PUT /hubtel` (:275-282) takes the rule over**: a `senderId` longer than 11 characters (after trim) → `400 { error: 'Sender ID must be 11 characters or fewer' }`, nothing saved.
  - Create `portals/src/features/messaging/lib/sender.ts`: `senderForSend(from: string): string | undefined` (`from.trim() || undefined`). Modify `messaging/components/bulk-sms-tab.tsx` (:41 `useState('')`, the send call passes `senderForSend(from)`, :153 placeholder "Leave blank to use the clinic's sender name"), and the same three lines in the unmounted `birthday-sms-tab.tsx` (:43, :136) and `followup-sms-tab.tsx` (:42, :143) so no portal screen defaults to `branding.smsSenderId` any more. Without this the Bulk SMS form would still send under the old Clinic Info value and "one place" would be false.
  - Keep `BrandingConfig.smsSenderId` (backend `lib/branding.ts:54`, portal `lib/actions/branding.ts:17`, `branding-context.tsx:28`) as a legacy fallback; add a one-line comment saying so. Update the Hubtel notes bullet in `project-docs/secrets-and-integrations.md` (:44-47: it still tells the admin to keep two values the same).
- **P1-07 — two wide-logo slots.**
  - Modify `backend/src/lib/branding.ts`: `logoHorizontalDarkUrl: string | null` after `logoHorizontalUrl` (:33), default `null` (:87), doc comment "Wide mark for DARK backgrounds (sign-in panel, kiosk). Empty = the built-in gold logo."
  - Modify `backend/src/routes/integrations.ts`: `GET /branding/public` (:481-504) adds `logoHorizontalDarkUrl` **and `shortName`** (added by the controller after Task 4.1 moved the full branding to after the signed-in shell is ready: the sidebar and the sign-in panel's "for the {shortName} team" read `shortName`, which the public subset lacked, so the built-in short name would flash — not sensitive, it is the clinic's short brand name); `POST /branding/logo` (:562-636) adds `'logo-horizontal-dark'` to `LOGO_KINDS` (:569, so it gets the logo file checks) and `ALL_KINDS` (:570-577); the object key stays `SYS/branding/${kind}.${ext}` (:597-606), so a re-upload replaces the old file. No `upload-policy.ts` change (this route has its own checks).
  - Modify `portals/src/lib/actions/branding.ts` (type :3-34; `BrandingUploadKind` :56-62) and `portals/src/lib/branding-context.tsx` (`DEFAULT_BRANDING` :15-38, `logoHorizontalDarkUrl: null`).
  - Create `portals/src/shared/components/brand-logo-on-dark.tsx`: `BrandLogoOnDark({ className })` — `useBranding()`, shows `logoHorizontalDarkUrl` when set, else the built-in `logoGold` from `@denel/assets/logo-gold.png`, and falls back to `logoGold` if the uploaded image fails to load. It **never** uses `logoHorizontalUrl` or `logoIconUrl` (they are the light-background marks).
  - Modify `portals/src/features/auth/components/auth-layout.tsx` (:65-69) and `portals/src/features/kiosk/pages/index.tsx` (the two logo blocks :259-277 and :358-376; the card there is dark: white text) to use `BrandLogoOnDark`. The sidebar (`dashboard/components/sidebar.tsx:273-280`, a light panel) keeps `logoHorizontalUrl`. HR, patient and Team apps need no change (HR uses the wide logo only on payslip documents; the Team app is out of this round).
  - Modify `branding-config-card.tsx`: `fieldMap`/`uploadingMap` (:200-215) gain the new kind; the existing slot (:425-479) is relabelled "Logo Horizontal — light backgrounds" with the hint "Wide mark for light backgrounds — the sidebar."; a second slot beside it, "Logo Horizontal — dark backgrounds", hint "Wide mark for dark backgrounds — the sign-in page and the kiosk. Leave it empty to use the built-in gold logo.", with a navy preview swatch so the admin sees how it reads, Upload and Remove like the first.
- **P1-15 — a Run button that says what happened.**
  - Create `backend/src/lib/cron/run-reply.ts` (pure): `cronRunReply(jobId, result)` → `{ status: 200 | 404 | 409; body }`.
  - Modify `backend/src/routes/integrations.ts` Run route (:806-828): call `runJob(jobId, { source: 'manual' })` **in-process** (from `../lib/cron`) instead of `fetch('http://127.0.0.1:<port>/api/internal/cron/<id>')`; no secret is read or sent (the route is already `verifySession` + `checkPermission(MODULE, UPDATE)`); if `runJob` itself throws, `logError` the detail and answer `500 { success: false, error: 'The job could not be started.' }` — never the raw message or a stack. `routes/internal-cron.ts` is untouched (QStash and the node-cron-in-QStash-mode path still use it).
  - Modify `backend/src/lib/csrf.ts:25-27`: the comment no longer lists the "Run now" self-call (QStash only).
  - Create `portals/src/features/integrations/lib/cron-run-message.ts` (pure): `cronRunOutcome(jobId, res)`. Modify `cron-engine-config-card.tsx` `runNow` (:76-86) to use it, and the line "Internal secret for manual triggers" (:142-147) to "Manual runs use your sign-in; no secret is needed." (the masked secret is still used by the internal route — keep what `PUT /cron-engine` stores, just stop presenting it as the manual-run key).
- **Tests** (new unless noted):
  - backend — `tests/routes/integrations-resend-status.test.ts`, `tests/routes/integrations-sender-id.test.ts`, `tests/routes/integrations-cron-run.test.ts`, `tests/routes/integrations-branding-public.test.ts`, `tests/unit/cron-run-reply.test.ts`, `tests/unit/branding-dark-logo-default.test.ts`; extend `tests/routes/integrations-branding-upload.test.ts`. Route tests copy the mock block of `integrations-branding-upload.test.ts` (config/env, db, logger, `verifySession`, `checkPermission`).
  - portal — `tests/unit/integrations-hub-tiles.test.ts`, `tests/unit/integrations-hub.test.tsx`, `tests/unit/branding-config-card-info.test.tsx`, `tests/unit/sms-sender-single-source.test.ts`, `tests/unit/sender-for-send.test.ts`, `tests/unit/brand-logo-on-dark.test.tsx`, `tests/unit/auth-layout-logo.test.tsx`, `tests/unit/branding-config-card-logos.test.tsx`, `tests/unit/dark-surface-logos.test.ts`, `tests/unit/cron-run-message.test.ts`; extend `tests/unit/cron-engine-card-error.test.tsx`. Re-run unchanged: `sidebar-horizontal-logo.test.tsx`, `hubtel-config-card.test.tsx`, `cron-actions.test.ts`.

**Interfaces:**
- Produces `GET /api/integrations/resend` → `{ success: true, data: { configured: boolean } }` (no key, no prefix, no length).
- Produces `HUB_TILE_IDS = ['hubtel-sms', 'resend-email', 'cloudflare-r2', 'storage-routing', 'db-backup', 'cron-engine'] as const`; `visibleTiles<T extends { id: string }>(all: readonly T[]): T[]` (keeps `all`'s order, drops any id not in the list); `emailTileStatus(res: { success: boolean; data?: { configured: boolean } } | null): 'connected' | 'not_set_up' | 'unknown'` — a failed or missing answer is `'unknown'`, **never** `'not_set_up'`.
- Produces `BrandingConfig.logoHorizontalDarkUrl: string | null` (backend, portal) and upload kind `'logo-horizontal-dark'`; `BrandLogoOnDark`.
- Produces `cronRunReply(jobId: string, r: { status: 'success' | 'failed' | 'skipped_locked' | 'unknown_job'; summary?: string; error?: string }): { status: 200 | 404 | 409; body: { success: boolean; error?: string; data: { status: string; summary?: string } } }`:
  - `success` → `200 { success: true, data: { status: 'success', summary? } }`
  - `failed` → **`200`** `{ success: false, error: <first 500 characters>, data: { status: 'failed' } }` — 200 on purpose: `lib/audit.ts` records only responses below 400, and a failed manual run must still leave its audit row
  - `skipped_locked` → `409 { success: false, error: 'This job is already running.', data: { status: 'skipped_locked' } }`
  - `unknown_job` → `404 { success: false, error: 'Unknown job.', data: { status: 'unknown_job' } }`
- Produces `cronRunOutcome(jobId, res): { ok: boolean; message: string }` — success → `"<jobId>: <summary or 'ok'>"`; failed → `"<jobId> failed: <error>"`; locked → `"<jobId> is already running — try again in a moment."`; unknown → `"<jobId> is not a known job."`; no answer at all → `res.error` or `"Run failed"`.
- Produces `senderForSend(from: string): string | undefined`.
- Consumes (unchanged): `runJob(jobId, { source })` from `backend/src/lib/cron` (`runner.ts:24-31`); `lib/sms.ts` sender resolution (explicit `from` → Hubtel KV `senderId` → `branding.smsSenderId` → `'Denel'`); `uploadToCategory`, `validateUpload`.

**Wording the tests assert:** Clinic Info line — "The name text messages come from is set on the Hubtel page."; Bulk SMS placeholder — "Leave blank to use the clinic's sender name"; Hubtel error — "Sender ID must be 11 characters or fewer"; tile labels — "Connected" / "Not set up" / "Couldn't check"; email tile — "Set on the server".

- [ ] **Step 1: Write the failing tests**
  - `integrations-cron-run.test.ts` (mock `../../src/lib/cron` so `runJob` is a spy; stub global `fetch` to throw): **"Run calls runJob in-process with source manual and never fetches"**; **"a failed job answers 200 with success:false and the reason"**; **"a locked job answers 409"**; **"an unknown job answers 404"**; **"a runner that throws answers 500 with a sentence, not its message"**.
  - `cron-run-reply.test.ts`: the four mappings above; **"an error longer than 500 characters is cut"**.
  - `integrations-sender-id.test.ts`: **"PUT /hubtel with 12 characters answers 400 and saves nothing"**; **"11 characters is saved"**; **"PUT /branding ignores smsSenderId — the stored value is unchanged"**; **"PUT /branding no longer answers 400 for a long smsSenderId"**.
  - `integrations-resend-status.test.ts`: **"configured is true when RESEND_API_KEY is set, false when blank or missing"**; **"the response never contains the key"** (set the variable to a recognisable string and search the serialised body).
  - `integrations-branding-upload.test.ts` (extend): **"the dark wide logo is stored at SYS/branding/logo-horizontal-dark.<ext> and answers that kind"**; **"an unknown kind still falls back to the plain logo"** (pins the existing behaviour).
  - `integrations-branding-public.test.ts`: **"the public payload carries logoHorizontalDarkUrl and shortName, and still no secrets"** (also pins the whitelist: the keys of the payload are exactly the listed ones).
  - `branding-dark-logo-default.test.ts`: **"a stored config written before this field reads as null"**.
  - `integrations-hub-tiles.test.ts`: **"visibleTiles keeps exactly the six, in page order"**; **"emailTileStatus: configured true → connected, false → not_set_up, failed call → unknown"**.
  - `integrations-hub.test.tsx` (mock `@/lib/actions/*` the page imports): **"shows six tiles"**; **"the email tile says Connected when the server has the key and Not set up when it does not"**; **"the email tile says Couldn't check when the call fails"**; **"the email tile has no greyed-out Configure button"**; **"a failing Hubtel check says Couldn't check, not Needs Config"**.
  - `branding-config-card-info.test.tsx`: **"Clinic Info has no SMS Sender ID box and links to the Hubtel page"**. `sms-sender-single-source.test.ts` (source scan in the style of `money-formatting-guard.test.ts`): **"no portal screen outside lib/actions/branding.ts and branding-context.tsx reads smsSenderId"**. `sender-for-send.test.ts`: blank, spaces, a value.
  - `brand-logo-on-dark.test.tsx`: **"shows the dark logo when one is uploaded"**; **"shows the built-in gold logo when the slot is empty — even if a light logo is uploaded"**; **"falls back to the built-in gold logo when the uploaded image fails to load"**. `auth-layout-logo.test.tsx`: the same two cases through `AuthLayout`. `dark-surface-logos.test.ts` (source scan): **"auth-layout.tsx and the kiosk page do not reference logoHorizontalUrl or logoIconUrl"**. `branding-config-card-logos.test.tsx`: **"two wide-logo slots, labelled for light and for dark"**; **"uploading in the dark slot posts kind logo-horizontal-dark"**.
  - `cron-run-message.test.ts` and `cron-engine-card-error.test.tsx` (extend): the five messages above; **"a failed Run shows the reason in the toast"**.
- [ ] **Step 2: Run them and see the right ones fail**
  Run (backend, DB-free): `cd backend && node scripts/dev-local.mjs vitest run tests/routes/integrations-cron-run.test.ts tests/unit/cron-run-reply.test.ts tests/routes/integrations-sender-id.test.ts tests/routes/integrations-resend-status.test.ts tests/routes/integrations-branding-upload.test.ts tests/routes/integrations-branding-public.test.ts tests/unit/branding-dark-logo-default.test.ts`
  Run (portal): `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/integrations-hub-tiles.test.ts tests/unit/integrations-hub.test.tsx tests/unit/branding-config-card-info.test.tsx tests/unit/sms-sender-single-source.test.ts tests/unit/sender-for-send.test.ts tests/unit/brand-logo-on-dark.test.tsx tests/unit/auth-layout-logo.test.tsx tests/unit/branding-config-card-logos.test.tsx tests/unit/dark-surface-logos.test.ts tests/unit/cron-run-message.test.ts tests/unit/cron-engine-card-error.test.tsx tests/unit/sidebar-horizontal-logo.test.tsx tests/unit/hubtel-config-card.test.tsx`
  Expected: every new test FAILS for its own reason (the route still calls `fetch`; the box still exists; the helper does not exist); the re-run files and the "unknown kind falls back to the plain logo" case PASS.
- [ ] **Step 3: Implement** in the order P1-15 → P1-06 → P1-05 → P1-07, smallest change first inside each.
- [ ] **Step 4: Run the same commands again.** Expected: all PASS.
- [ ] **Step 5: Gates** — `pnpm --filter backend typecheck` · `pnpm --filter portal typecheck` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts` (a route was added and a frontend call changed).
- [ ] **Step 6: Breakage check** (`mutate.cjs`; backend and portal runners): (a) put the `fetch` back into the Run route; (b) make a failed job answer 500; (c) remove the 11-character check from `PUT /hubtel`; (d) make `emailTileStatus` return `'not_set_up'` for a failed call; (e) add `'anviz'` to `HUB_TILE_IDS`; (f) let `BrandLogoOnDark` fall back to `logoHorizontalUrl`. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — the Hubtel bullet in `secrets-and-integrations.md`; the register's *Fix* column (P1-05, P1-06, P1-07, P1-15) and a new problem **P1-32** (below); one ledger line. **Owner restarts the backend** before the re-check.
- [ ] **Step 8: Re-check in the browser (after the restart)** — Integrations page: six tiles, the email tile says "Connected"; Clinic Info has no sender box and links to Hubtel; upload a dark wide logo and see it on the sign-in panel and (device pairing screen) the kiosk, remove it and see the gold logo, with the navy logo still uploaded in the light slot; Cron Run: press Run on `otp-session-cleanup` (works), and on a job that fails or is already running (the message says why).

**Found while reading — new problem P1-32 (part 4, not this round):** the portal sends `/integrations/anviz` to `https://hr.deneldental.com/attendance-device` (`portals/src/app/modules/specialists.tsx:15,66`): a hard-coded production address, and the HR app has **no** `/attendance-device` page (`hr/src/app/router.tsx` has `/attendance` and `/attendance/:staffId`; the device settings are a tab of HR `/settings`). With the Anviz tile hidden nothing in the hub leads there, but the address still redirects to a page that does not exist. Settle with the HR walk (part 4).

**Open for the owner:**
**Owner's answers (2026-10-29): both as recommended.**
- **OQ-3a — yes:** the Bulk SMS form keeps its "From" box as an optional override, **blank by default** ("leave blank to use the clinic's sender name").
- **OQ-3b — yes:** which tiles stay: Hubtel SMS, Resend, Cloudflare R2, Storage Routing, Database Backup, Cron Engine. *Hidden for now:* Google Calendar, Google Contacts, DigitalOcean Spaces, Cloudinary, Upstash, Hubtel Payments, Paystack, WhatsApp Business, **Website Bookings** (the public website's booking keys — comes back when the website goes live), **Anviz** (the attendance device — comes back with part 4) and Data Sync.
- *Caveat in plain words:* the email tile will say "Connected" when the server holds the Resend key. That proves the key is there, not that a mail reaches an inbox; a real send is checked in the Messaging walk.

**Review Focus:** (1) after the tile change, Hubtel, R2, Database Backup, Cron Engine and Storage Routing are still reachable from the page **and** by their addresses; (2) an empty dark slot never shows a broken image or the navy logo on the dark panel (and a dark logo that fails to load falls back); (3) the manual-run route no longer reads or sends the cron secret, and a job failure still leaves an audit row; (4) nothing returned to the browser contains the Resend key, the cron secret or a stack trace; (5) the Bulk SMS form really sends with no explicit sender when the box is blank.

---

### Task 4.4: A new system starts ready — payment methods, appointment types, the 24-hour reminder, one place for reminders, the clinic's name, honest placeholders

Fixes **P1-09, P1-14, P1-11, P1-12, P1-13** and two problems found while reading the code
(**P1-33, P1-34**, below) because they sit on the same screens. **The migration's audience is a
fresh production database.** The walk's database already holds every one of these rows, so the
migration must leave them alone (a no-op wherever the row or an equivalent exists) and never touch
text an administrator edited. Built in this order: **A** (defaults migration, and the two tests it
would break) → **B** (reminders in one place) → **C** (the clinic's name and the placeholders).
Migration number **0236** (the next free number; later tasks take 0237, …).

**Corrected reading of P1-09 (verified in the code).** A new system does not *refuse* a cash payment:
`unknownPaymentMethods` (`backend/src/lib/channel-accounts.ts`) accepts the canonical slugs `cash`,
`card`, `momo`, `bank_transfer`, `transfer`, `cheque`, `wallet`, `insurance` with no row. What a new
system lacks is the *choice*: the Receive Payment list shows only **active rows** of the Payment
Methods table, and a fresh table holds only Wallet credit and Insurance (migration 0213); the
clinic's own names `mobile_money` and `card_pos` are refused until a row exists. The register's
wording is corrected in Step 7.

**Names are lowercase slugs.** The lookups API stores `body.name.toLowerCase().trim()`
(`backend/src/routes/lookups.ts`), and the screen makes slugs with `toLookupSlug`
(`packages/utils/src/slug.ts`). The walk's rows are `cash`, `mobile_money`, `card_pos`,
`bank_transfer`; `follow_up`, `consultation`, `check_up`, `emergency`, `treatment` (read from the
database 2026-10-28). A migration inserting `Cash` would sit beside `cash` and double the list.

**Files — A. Defaults.**
- Create `backend/migrations/0236_new_system_defaults.sql` — one file, `--> statement-breakpoint` between statements, five sections, written in the style of `0173` (`INSERT … SELECT … WHERE NOT EXISTS`) and `0213` (`ON CONFLICT ("name") DO NOTHING`):
  1. **Payment methods:** `cash` / Cash / `1000`, `mobile_money` / Mobile Money / `1020`, `card_pos` / Card / POS / `1030`, `bank_transfer` / Bank Transfer / `1010`; each guarded by `NOT EXISTS (SELECT 1 FROM "payment_methods" p WHERE lower(p."name") = v.n OR p."glAccountCode" = v.g)` — a method an administrator already made for that channel (say `hubtel_pos` on 1030) is not doubled. The accounts 1000/1010/1020/1030 are seeded by the chart of accounts.
  2. **Appointment types:** `consultation` / Consultation / `#3B82F6`, `check_up` / Check-up / `#22C55E`, `treatment` / Treatment / `#F59E0B`, `follow_up` / Follow-up / `#8B5CF6`, `emergency` / Emergency / `#EF4444`; guarded on `lower(name)` **and** `lower(coalesce("displayName", name))` (older slug makers wrote `follow-up`).
  3. **The 24-hour reminder:** a plain template — `reminder_templates` row key `appointment:reminder`, name "Appointment — Reminder", text `Hello {patientName}, this is a reminder of your dental appointment on {date} at {time}. Please call us if you need to reschedule.` — and one `appointment_type_reminders` row (type NULL = every appointment type, `before_appointment`, 24 hours, that template, active) **only when no default 24-hour before-appointment stage exists at all** (any template, active or not).
  4. **The clinic's name in the six lab texts:** for `sent`, `in_progress`, `received`, `ready_for_insertion`, `delayed`, `cancelled`: `UPDATE "reminder_templates" SET "messageTemplate" = '<old text, " - Framada Dental" → " - {clinicName}">', "updatedAt" = now() WHERE "key" = 'lab_status:<s>' AND "messageTemplate" = '<exact old text>'`, and the same for `"lab_case_statuses"."smsTemplate" WHERE "name" = '<s>' AND "smsTemplate" = '<exact old text>'`. Exact equality: an edited text is never touched, a re-run matches nothing. Old texts are those of `0169` (`reminder_templates`) and `0165` (`lab_case_statuses`); those files are never edited.
  5. **One spelling for the shipped patient texts** (same equality rule, on `reminder_templates` by key; old texts from `0173`): `patient:welcome` → `{clinicName}`, `{patientName}`, `{patientId}`; `appointment:scheduled` → `{patientName}`; `appointment:confirm_link` → `{patientName}`, `{clinicName}`; `payment:confirmation` and `payment:with_balance` → `{patientName}`, `{treatmentTypes}`; `payment_plan:created` → `{patientName}`, `{treatmentTypes}`, `{clinicName}`. (Optional — Part C makes both spellings work, so skipping this section changes no message.)
- Modify `backend/migrations/meta/_journal.json`: append `{ "idx": 236, "version": "7", "when": 1791176400000, "tag": "0236_new_system_defaults", "breakpoints": true }` (after 0235's `1791090000000`).
- Modify `backend/tests/integration/appointment-type-reminder-sends.test.ts` and `backend/tests/integration/scheduler-sms-timezone.test.ts`: the first statement inside each `withRollback` becomes `await tx.update(appointmentTypeReminders).set({ isActive: false })` (rolled back with everything else), so the test sees only the stage it creates. **Baseline, run 2026-10-28 23:34 against the walk's database: `appointment-type-reminder-sends` fails 3 of 3 and `scheduler-sms-timezone` 1 of 1 ("expected to be called 1 times, but got 2") — the walk's own 24-hour stage sends as well.** With a seeded stage they would fail on every fresh database. (Residue after the runs: 0.)

**Files — B. One place for reminders (P1-11).**
- Delete `backend/src/lib/crm-reminder-stages.ts` (`syncCrmReminderStages`, called only from the registry's `onWrite`) and `backend/tests/integration/crm-automation-policies.test.ts`.
- Modify `backend/src/lib/settings-registry.ts` (:148-171): `reminder24h`, `reminder2h`, `reminderTemplate` leave the `looseObject` (a stored or incoming old value is still accepted — it is a *loose* object — and ignored, so a stale tab or an old export does not get a 400); the `onWrite` hook goes; the description loses "Saving also syncs the two global reminder stages".
- Modify `packages/utils/src/crm-policies.ts` (header :5, type :17-19, defaults :33-36, `normalizeCrmPolicies` :124-126) and `crm-policies.test.ts` (:22-49): the three fields go; stored extras are ignored, so there is no data migration. Modify `backend/tests/routes/settings.test.ts` (:73, :93, ~:700-775) and `backend/tests/unit/settings-registry.test.ts` (:117-119).
- Modify `portals/src/features/settings/components/crm-automations-section.tsx`: the first card (:68-125, "Quick Appointment Reminders (SMS)") becomes a short card — "Appointment reminders are set up in Scheduling → Appointment Reminders, in one place." — with `<Link to="/settings/scheduling?section=appointment-reminders">`; the component's doc comment (:25-33) and the CRM group's description in `portals/src/features/settings/settings-groups.ts:152` ("Automated 24h/2h appointment reminders, …") stop promising them.
- Modify `portals/tests/unit/branding-context.test.tsx` (Task 4.1's file): its first test pins the built-in short name `| Denel |` for a public payload without `shortName`; with the built-in default now "Denel Dental" it reads `| Denel Dental |`. Add a case: **"a public payload that carries shortName shows it"**.
- Modify `portals/src/features/settings/components/appointment-reminders-section.tsx`: (a) **P1-34** the template editor reads and writes `messageTemplate` (type :48, state :77, mutation :97, `openEdit` :165, textarea :382) — today it reads `template.content`, which the API does not return, so "Edit SMS Template" opens empty and saving changes only the name; (b) **P1-33** the stage's template picker (:342-346) lists a template only if `isReminderStageSafe(messageTemplate)` (Part C) and shows the others disabled with "needs details a reminder can't fill"; (c) the placeholder help (:385-387) is the registry's free-form list.

**Files — C. The clinic's name and the placeholders (P1-12, P1-13).**
- Modify `backend/src/lib/sms-templates.ts`: `renderSms` matches token names **case-insensitively** (the RegExp gets the `i` flag; header comment updated), and a new `clinicNameForSms(): Promise<string>` returns Clinic Info's **Short name** (`getBranding().shortName` — the field the code already documents as the name for "compact UI / SMS contexts" and that the payment-plan text, the Hubtel test text and the sign-in-code texts already read), else Clinic Info's name, else "Denel Dental". **Owner's answer to OQ-4b (2026-10-29): the name in patient texts is "Denel Dental".** So the built-in default Short name changes from "Denel" to "Denel Dental" (`backend/src/lib/branding.ts:83`, `portals/src/lib/branding-context.tsx:17`; no test pins the old default — `integrations-hubtel-test.test.ts` and `sidebar-horizontal-logo.test.tsx` pass their own values), and the walk's Clinic Info Short name is set to "Denel Dental" in Step 7. Side effect, on purpose: the sign-in-code and registration texts begin with the same name ("Denel Dental: …", `patient-otp.ts:99`, `staff-otp.ts:110`, `staff-registration.ts:409`), and the sidebar shows it where no logo is uploaded. The long clinic name ("Denel Dental Clinic", 58 mentions as a fall-back in receipts, PDFs, the Team app …) is **not** touched.
- Convert the senders that replace tokens by hand to `renderSms`, each passing the registry's canonical variables (case-insensitive matching keeps every stored legacy spelling working; `name` is also passed as `patientName` for the confirmation-link text): `backend/src/routes/patients.ts` (welcome, ~:1068), `backend/src/routes/appointments.ts` (scheduled, ~:615), `backend/src/lib/payment-receipt-sms.ts` (the two payment texts, ~:59-81), `backend/src/routes/payment-plans.ts` (plan, ~:1149), `backend/src/routes/appointment-workflow.ts` (confirmation link, ~:388 — adds `patientName`), `backend/src/lib/appointment-reminders-service.ts` (on-booking, ~:63), and `backend/src/lib/scheduler.ts` — `renderTemplate` (:43-45) becomes case-insensitive, and the stage sender (:253-266), the on-booking sender and the patient reminder (:332-347) all fill the same **free-form set**: `firstName`, `patientName`, `clinicName`, `date`, `time`, plus the aliases `appointmentDate`, `appointmentTime`. The stage sender today fills only `patientName`, `appointmentDate`, `appointmentTime`; the on-booking sender only `Patientname`, `date`, `time`.
- **Bulk SMS `{{clinicName}}` (added by the controller after Task 4.3's review).** `backend/src/lib/sms.ts` `fill` replaces `{{clinicName}}` with the resolved SENDER ID (`from`, "Denel"), and the portal's Bulk SMS preview with `from || 'Denel Dental'` — two different answers, neither the clinic's name, and now that the "From" box is blank by default the preview and the real text disagree. `fill` takes the name from `clinicNameForSms()` instead (resolved once per `sendSMS` call, and only when a message actually contains `{{clinicName}}`; a failure falls back to the plain default, never fails the send), and the preview uses `branding.shortName` from `useBranding()` (re-add that import in `bulk-sms-tab.tsx`). Tests: in `tests/unit/sms-delivery.test.ts` **"{{clinicName}} is filled with the clinic's SMS name, not the sender ID"** and **"a message without {{clinicName}} makes no branding read"**; the existing sender-resolution tests stay green. The single-brace `{firstName}`→`{{firstName}}` normalisation in the Bulk tab is unchanged.
- **`renderSms` is single-pass (controller).** Build a lower-cased map of the variables and replace every `{word}` in ONE pass, so a value that itself looks like a placeholder (a patient called `{time}`) is never expanded a second time; an unknown `{word}` is left as typed. Test: **"a value that looks like a placeholder is not expanded"**.
- **One default per template (added by the controller after reading the senders).** Today the same default text lives in the SQL seeds, in `lib/constants.ts` (`DEFAULT_SMS_TEMPLATES`) and as an inline literal fallback in each sender — that duplication is how the spellings drifted. Every `resolveSmsTemplate(db, key, fallback)` caller (the senders above plus `lib/compliance-reminders.ts`, `lib/memo-notify.ts`, `lib/task-notify.ts`, `lib/cron/jobs/lateness-policy.ts`) takes its fallback from `SMS_TEMPLATE_REGISTRY[key].defaultText` (an env override such as `WELCOME_SMS` still wins, as today); `DEFAULT_SMS_TEMPLATES` in `lib/constants.ts` is derived from the registry (or removed where nothing uses it); `tests/unit/constants.test.ts:69` (pins `{Patientname}` in `DEFAULT_SMS_TEMPLATES.appointment`) is updated to the registry's canonical spelling. Test: in `tests/unit/sms-template-defaults.test.ts` **"no sender passes a literal text as its fallback"** (a source scan of the `resolveSmsTemplate(` calls: the third argument names the registry or an env override of it, never a quoted text).
- Create `backend/src/lib/lab-sms.ts` — `renderLabTemplate(tpl, { firstName, service, expectedDate, clinicName })` moved out of `backend/src/routes/labs.ts` (:1360-1368); `composeLabUpdateMessage` (:1370+) adds `clinicName: await clinicNameForSms()`.
- Create `packages/utils/src/sms-placeholders.ts` (exported from `packages/utils/src/index.ts`; the precedent is `crm-policies.ts`): the registry below.
- Modify `portals/src/features/crm/pages/sms-templates.tsx`: the header (:225-250) stops listing four placeholders; each card and the editor (`editing?.key`, :409-414) show "You can use:" with that template's own placeholders (chips); the preview (:43-51, `renderPreview`) becomes `previewSms(key, text)`; the editor shows what the text uses that the message cannot fill, and **saving a keyed template that uses one is refused** (its sender is known, so the text would reach the patient as typed), while a free-form template only warns.
- Docs: `project-docs/settings-domain-audit.md` (S5-B: the CRM no longer syncs the two stages); `project-docs/secrets-and-integrations.md` none.

**The registry** (`SMS_TEMPLATE_REGISTRY`, canonical camelCase; matching ignores capitals):

| key | placeholders |
|---|---|
| `appointment:confirm_link` | `patientName` (also `name`), `clinicName`, `date`, `time`, `doctor`, `url` |
| `appointment:scheduled` | `patientName`, `date`, `time` |
| `appointment:reminder` (new), `crm:appointment_reminder`, and any template with no key | the free-form set: `firstName`, `patientName`, `clinicName`, `date`, `time` (aliases `appointmentDate`, `appointmentTime`) |
| `patient:welcome` | `patientName`, `patientId`, `clinicName` |
| `payment:confirmation` | `patientName`, `amount`, `treatmentTypes` |
| `payment:with_balance` | `patientName`, `amount`, `treatmentTypes`, `balance` |
| `payment_plan:created` | `patientName`, `clinicName`, `total`, `installments`, `perInstallment`, `treatmentTypes` |
| `lab_status:sent` / `in_progress` / `received` / `ready_for_insertion` / `delayed` / `cancelled` | `firstName`, `service`, `expectedDate`, `clinicName` |
| `lateness:query_1` / `query_2` / `query_final` | `lateCount`, `weekLabel` |
| `memo:new` / `memo:reminder` | `title` |
| `task:new` / `task:reminder` | `title`, `due` |
| `compliance:renewal` | `documentName`, `expiry`, `daysLabel` |

Each entry also carries a label, a sample value per placeholder (for the preview) and the shipped `defaultText` (the migration tests compare against it).

**Interfaces:**
- Produces from `@denel/utils`: `SMS_TEMPLATE_REGISTRY: Record<string, { label: string; placeholders: readonly { token: string; label: string; example: string }[]; defaultText: string }>`; `FREE_FORM_PLACEHOLDERS`; `placeholdersFor(key: string | null): readonly { token; label; example }[]` (unknown or null key → the free-form set); `placeholdersIn(text: string): string[]` (tokens as typed); `unsupportedPlaceholders(key: string | null, text: string): string[]` (as typed, matching ignores capitals and honours aliases); `previewSms(key: string | null, text: string): string`; `isReminderStageSafe(text: string): boolean` (every placeholder in the text is in the free-form set).
- Produces `renderSms(template, vars)` — same signature, now case-insensitive; `clinicNameForSms()`; `renderLabTemplate`.
- Consumes (unchanged): `resolveSmsTemplate`; `getBranding`; `appointment_type_reminders` (PUT full-replace in `routes/appointment-type-reminders.ts`).

**Tests** (new unless noted):
- backend, DB-free — `tests/unit/seed-defaults-migration.test.ts` (reads the SQL and the journal): **"seeds the four payment methods with accounts 1000 / 1020 / 1030 / 1010"**; **"every default INSERT is guarded against an existing row"**; **"every seeded name equals toLookupSlug of its display name"**; **"seeds the five appointment types with these colours"**; **"the default stage is type NULL, before_appointment, 24 hours, and only when none exists"**; **"each lab UPDATE's old text appears verbatim in 0169 / 0165 and the new text is the old with {clinicName}"**; **"each respelling's old text appears verbatim in 0173 and the new text equals the registry's default"**; **"the journal has idx 236 with a later `when` than 0235"**. `tests/unit/sms-template-defaults.test.ts`: **"the keys of the shipped templates are exactly the registry's"**; **"every default uses only its own placeholders"**; **"no default says Framada"**; **"the new default stage template is stage-safe"**. `tests/unit/sms-templates.test.ts`: **"renderSms matches placeholder names whatever their capitals"**; **"a `$` in a value is not read as a replacement pattern"** (pins the existing behaviour); **"unknown placeholders are left as typed"**. `tests/unit/lab-sms-template.test.ts`: **"fills clinicName"**; **"no braces are left in any of the six defaults once rendered"**. Extend `tests/unit/settings-registry.test.ts`, `tests/routes/settings.test.ts` (**"saving crm:automation_policies creates no reminder stages"**; **"a body that still carries the old reminder fields is accepted"**), `packages/utils/src/crm-policies.test.ts` (**"stored reminder fields are ignored"**). Re-run `tests/integration/migrations.test.ts` (DB-free; checks the files against the journal both ways).
- `packages/utils/src/sms-placeholders.test.ts`: **"every registry default uses only its own placeholders"**; **"matching ignores capitals"**; **"{doctor} is unsupported in a free-form template"**; **"a reminder stage accepts only the free-form set"**; **"previewSms leaves nothing in braces for a supported text"**.
- backend, real database (one file at a time, rolled back; `residue-check.cjs` must read 0): extend `tests/integration/appointment-type-reminder-sends.test.ts` — **"a template written with {Patientname} {date} {time} {appointmentDate} sends with every placeholder filled"**; the two edited files above must pass.
- portal — `tests/unit/crm-automations-section.test.tsx`: **"has no 24 Hours Prior / 2 Hours Prior switch and no reminder template box"**; **"links to Scheduling → Appointment Reminders"**. `tests/unit/sms-templates-placeholders.test.tsx`: **"shows a template's own placeholders"**; **"refuses to save a keyed template that uses a placeholder it cannot fill"**; **"only warns for a free-form template"**. `tests/unit/appointment-reminders-section.test.tsx`: **"the template editor opens with the template's text"**; **"saving sends messageTemplate"**; **"a template that needs {url} is not offered for a stage"**.

- [ ] **Step 1: Write the failing tests** (the list above). The migration and registry tests fail because the file / module does not exist; the settings and portal tests fail on the old behaviour.
- [ ] **Step 2: Run them and see the right ones fail**
  Backend (DB-free): `cd backend && node scripts/dev-local.mjs vitest run tests/unit/seed-defaults-migration.test.ts tests/unit/sms-template-defaults.test.ts tests/unit/sms-templates.test.ts tests/unit/lab-sms-template.test.ts tests/unit/settings-registry.test.ts tests/routes/settings.test.ts tests/integration/migrations.test.ts`
  Packages: `cd packages/utils && pnpm exec vitest run src/sms-placeholders.test.ts src/crm-policies.test.ts`
  Portal: `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/crm-automations-section.test.tsx tests/unit/sms-templates-placeholders.test.tsx tests/unit/appointment-reminders-section.test.tsx tests/unit/crm-holidays-sms-history.test.tsx`
  Expected: each new test FAILS for its own reason; the unrelated `crm-holidays-sms-history` file PASSES.
- [ ] **Step 3: Implement** A → B → C. Inside C the order is: `renderSms` and `clinicNameForSms` → registry → the lab renderer → the senders one at a time (each with its test green before the next) → the portal pages.
- [ ] **Step 4: Run the same commands again.** Expected: all PASS. Then, one file at a time, `appointment-type-reminder-sends.test.ts` and `scheduler-sms-timezone.test.ts` against the walk's database (`node scripts/dev-local.mjs vitest run tests/integration/<file>`); `residue-check.cjs` reads 0.
- [ ] **Step 5: Gates** — `pnpm --filter backend typecheck` · `pnpm --filter portal typecheck` · `pnpm --filter @denel/utils typecheck` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts`.
- [ ] **Step 6: Breakage check** (`mutate.cjs`): (a) remove the `NOT EXISTS` guard from the payment-methods INSERT; (b) drop the "no default 24-hour stage exists" condition; (c) make `renderSms` case-sensitive again; (d) let the stage picker offer a template that needs `{url}`; (e) let a keyed template with an unsupported placeholder save; (f) make a lab UPDATE match without the old-text condition. Each must be CAUGHT.
- [ ] **Step 7: The fresh-database proof, then the walk's database.**
  1. Fresh database (the local role `denel` has CREATEDB, checked 2026-10-28): create `denel_fix4_check`; run **all** migrations into it with `DATABASE_URL=<the URL in backend/.db-local-url, database name changed> FRAMADA_LOCAL_DB=1 node migrate.mjs` — twice (the second run must apply nothing); `pnpm --filter backend db:drift` against it; read back: exactly 6 payment methods, 5 appointment types, 1 default 24-hour stage whose template is `appointment:reminder`, 0 rows mentioning "Framada", the six lab texts ending " - {clinicName}"; drop the database. (Never `dev-local.mjs` or `db:local:*` for this — they point at the walk's database. Never touch the `melarc_*` databases.)
  2. *(As built, 2026-10-29: 0236 and 0237 were applied together while NO dev server was running, so no old code could read the rewritten texts and no reload could meet the missing column; a JSON copy of the affected rows was saved first.)* The walk's database, **only while no old backend code can read the result — the owner's backend restarted on the new code, or not running at all** (a migrated lab text read by the old renderer would send "{clinicName}" to a real phone): `node scripts/dev-local.mjs node migrate.mjs`; read-only check: counts unchanged (6 / 5 / 2 stages), the six lab texts now end " - {clinicName}", nothing else changed.
  3. Two pieces of the walk's own data, edited through the screens (the migration deliberately overwrites neither): re-point the 24-hour stage from "Appointment — Confirmation link" to "Appointment — Reminder" in Scheduling → Appointment Reminders; and set Clinic Info's **Short name** from "Denel" to "Denel Dental" (owner's answer to OQ-4b).
  4. Register: P1-09 / P1-14 / P1-11 / P1-12 / P1-13 *Fix* column; correct P1-09's text as above; add **P1-33, P1-34, P1-35** (below); one ledger line.
- [ ] **Step 8: Re-check in the browser (after the restart)** — Receive Payment lists Cash, Mobile Money, Card / POS, Bank Transfer (the walk's database already had them; the fresh-database proof covers the seeding); CRM → Automations has no 24 h / 2 h switches and links to Scheduling; Scheduling → Appointment Reminders: the 24 h and 2 h stages are there, "Edit SMS Template" opens with the text, the Confirmation-link template is not offered; CRM → SMS Templates: each card lists its own placeholders and a wrong one in a keyed template cannot be saved; Labs: a status text previews with the clinic's name.

**Found while reading — recorded in the register with this task:**
- **P1-33 (wrong result: a patient would get the braces).** The reminder-stage picker offers every template, but a stage fills only `{patientName}`, `{appointmentDate}`, `{appointmentTime}` (`scheduler.ts:253-266`; `renderTemplate` leaves any other `{word}` as typed). The walk's 24-hour stage uses "Appointment — Confirmation link" — `{name} {ClinicName} {date} {time} {doctor} {url}` — so the text would reach the patient with every brace in it. (`{url}` is a one-time link made only by the "send confirmation" button, `routes/appointment-workflow.ts` `POST /:id/send-confirmation`.) Fixed by B(b) and C; the walk's stage is re-pointed in Step 7.
- **P1-34 (confusing).** Scheduling's "Edit SMS Template" opens empty and saves only the name (field `content` vs `messageTemplate`). Fixed by B(a).
- **P1-35 (small).** The clinic's name in patient texts is chosen four ways: welcome — the server setting `CLINIC_NAME`, else "Denel Dental Clinic"; confirmation link — `CLINIC_NAME`, else "Denel"; payment plan — the short name; patient reminder — Clinic Info's name. One source (Clinic Info's Short name, now "Denel Dental") fixes it; Part C does this for the senders it already converts.
- *Noted, not fixed:* Bulk SMS's `{{clinicName}}` means the *sender name* (`lib/sms.ts` `fill`), and its preview says "Denel Dental" while the real text says "Denel" — a different corner (CRM → Messaging), to settle with part 2.

**Open for the owner:**
- **OQ-4a — answered 2026-10-29: yes, a plain reminder, no link.** (The question: should the automatic 24-hour text carry a **confirm / cancel link**?) A link means new code that makes a one-time link for every patient before the text goes out (the manual "send confirmation" button already does it for one appointment); that is a security-sensitive feature and belongs to the reception walk (part 2), where booking and confirming are walked together.
- **OQ-4b — answered 2026-10-29: "Denel Dental"** (not the long "Denel Dental Clinic", not the short "Denel"), for the six lab texts and every converted patient text, read from Clinic Info's Short name (see Part C).
- **OQ-4c — answered 2026-10-29: yes** — migration section 5 (the shipped patient texts re-spelled in one style, e.g. `{Patientname}` → `{patientName}`) goes in.

**Review Focus:** (1) 0236 run twice, and against the walk's database, duplicates or overwrites nothing; an edited text is untouched; (2) every shipped default, rendered by its own sender, leaves no `{…}` in the text; (3) after the CRM sync is gone, the walk's 24 h and 2 h stages still send and no stage is lost; (4) a stored CRM policy that still carries `reminder24h` etc. loads and saves without a 400; (5) the code that understands `{clinicName}` is running before the SQL that puts it in the text (production deploys the image first, then migrates; locally the owner restarts first); (6) the case-insensitive renderer cannot fill a placeholder with the wrong value (two tokens that differ only by capitals in one message type — there are none today; the registry test pins it).

---

### Task 4.5: Access screens — what the Team app really grants, a Sessions tab that works, a Save that explains

Fixes **P1-24, P1-25, P1-26**. The three screens are in the HR app's Access Management and the staff
page; the matrix screen exists twice (`hr/src/features/access-management/components/role-permission-matrix.tsx`
and `portals/src/features/access-management/components/role-permission-matrix.tsx`), so every change
to it is made in both. Built in this order: **P1-24 (the matrix tells the truth) → P1-26 (Save asks)
→ P1-25 (Sessions)**. Migration **0237** (4.4 takes 0236).

**What the code showed (verified 2026-10-28):**
- **P1-24.** `GET /api/roles/:id/permissions?scope=pwa` with no Team-app rows answers `mode: 'inherited'` and fills the grid from the **portal's** grants (`backend/src/routes/roles.ts:399-403`). What the Team app really grants comes from `resolveRolePermissions(db, roleId, 'pwa')` (`rbac/engine/BundleResolver.ts`): the role's Team-app matrix rows if any, else bundles scoped `pwa`/`all` only — **it never inherits the portal**. So the screen shows a Doctor with Appointments, Patients and X-rays in the Team app that the Team app does not give; and `scope=hr` with no rows reports "bundle" using the *portal* resolver. A doctor's "nothing" is true only because the **entry gate** refuses a Team session without the `pwa` scope (doctor: `['portal']`); the raw `pwa` resolution for doctor and HR administrator is `dashboard:read` (the `bundle_dashboard` bundle has scope `all`), so the screen must key on *the role's apps*, not on an empty grant list.
- **P1-26.** `PUT /api/roles/:id/permissions` (`roles.ts:429-487`) deletes every row of that (role, app) and inserts the ticked ones — **two statements, no transaction**, scope not validated, role not checked. Any matrix row makes the resolver ignore the role's bundles *for that app only*; per-person bundles still add on top. A save with nothing ticked deletes the rows and puts the role back on its bundles — "untick everything" means "stop using the matrix", not "no access". **`backend/src/scripts/seed-rbac.ts:164-165` deletes every built-in role's matrix rows on every run — i.e. on every production deploy and on `db:local:setup` — so a Save on a built-in role is silently undone at the next deploy**; it lasts only for custom roles.
- **P1-25.** The staff page's Sessions tab (`backend/src/routes/staff-core.ts:1296-1360`) reads and deletes the legacy `staff_sessions` table, which **no flow writes any more** (`routes/staff-auth.ts:17`, `lib/staff-session.ts:51`: sessions are Better Auth `session` rows now). So the tab is empty for **everyone** — Team-app people included, not only portal users. The Better Auth `session` table has **no column for the app** (the app exists only as the cookie prefix, `auth.ts:535-545`: portal / hr / reports / patient, else the Team app's `staff-pwa`), and the revoke route's id pattern `[0-9a-fA-F-]{36}` matches no real id (Better Auth ids are 32 letters and digits), so even a row found could not be removed. `revokeAllSessionsForUser` (`lib/account-sessions.ts:81-122`) already ends every session, the kiosk epoch and both caches.

**Files — P1-24.**
- Create `backend/src/lib/role-matrix-view.ts` (pure): `buildRoleMatrixView(input: { roleId: string; scope: 'portal' | 'pwa' | 'hr'; allPermissions: { id; module; action; description }[]; matrixRowCount: number; effective: ReadonlySet<string>; roleScopes: readonly string[]; bundleCount: number; isSystem: boolean })` → `{ roleId; scope; mode: 'matrix' | 'bundle'; appAccess: boolean; roleScopes: string[]; bundleCount: number; isSystem: boolean; permissions: { id; module; action; description; granted }[] }` (`appAccess` = the role holds that app in `role_scopes`; `bundleCount` = the role's bundles that apply to that app, per `applicableBundleScopes`).
- Modify `backend/src/routes/roles.ts` GET (:358-410): always `resolveRolePermissions(db, roleId, scope)` for the **requested** app (this also repairs `scope=hr`), feed `buildRoleMatrixView`; `'inherited'` is gone. PUT (:429-487): validate the app (`portal | pwa | hr`, else 400), the role exists (404), the role holds that app (else 400 "…does not use that app"), and make delete + insert **one transaction**.
- Modify both `role-permission-matrix.tsx` (hr :22, :262-285; portal :23, :268-291) and `hr/src/lib/actions/roles.ts:59`: when `!appAccess` there is **no grid and no Save**, only "{Role} does not use {the Team app / the portal / the HR app}. It signs in to {its apps}. Nothing is granted there." — for a built-in role add "Its apps are fixed."; for a custom role "Turn the app on under Roles to give it access." The bundle-mode badge reads "Follows its bundles"; the inherited banner and badge are deleted; an unknown mode from a stale cached page is treated as `bundle`.

**Files — P1-26.**
- Create `packages/rbac/src/matrix-copy.ts` (exported from `packages/rbac/src/index.ts`; both apps already read that package as source): `matrixSaveConfirmation(f: { roleName: string; mode: 'matrix' | 'bundle'; scope: 'portal' | 'pwa' | 'hr'; bundleCount: number; ticked: number; added: number; removed: number; isSystem: boolean; appAccess: boolean }): { title: string; description: string; confirmLabel: string; tone: 'default'; itemName: string } | null` — `null` when the role is already in matrix mode (nothing is being replaced).
  - Title: "Switch {Role} from bundles to the matrix?"
  - Body: "Today {Role} gets its access {inApp} from {N} permission bundles. Saving replaces that with exactly the {K} permissions ticked here ({A} added, {R} removed). The bundles stay attached but stop applying to {Role} {inApp}, so later changes to them will not reach {Role}. It takes effect straight away for everyone with this role. You can undo it with Return to bundles."
  - A built-in role adds: "{Role} is a built-in role: the next system update puts it back on its bundles and discards this matrix."
  - With no bundles: "{Role} has no bundles, so saving gives it its first access." If the role does not use the app: "{Role} does not use {app}, so this would not change what it can do."
  - Button: "Replace bundles".
- Modify both `handleSave`s: `const c = matrixSaveConfirmation(…); if (c && !(await confirm(c))) return` (both apps have `useConfirm` — `hr/src/shared/hooks/use-confirm.tsx`, `portals/src/shared/hooks/use-confirm.tsx` — with the same call). Add a **Return to bundles** button (while in matrix mode) = the existing `setRolePermissions(id, scope, [])` behind its own confirm ("Return {Role} to its bundles? The permissions ticked here are discarded."). A **save with nothing ticked is refused** with "Tick at least one permission, or use Return to bundles." (question OQ-5b).
- `CLAUDE.md`, RBAC bullet: matrix versus bundles, and that `seed-rbac` clears a built-in role's matrix on every run.

**Files — P1-25.**
- Create `backend/migrations/0237_session_app_scope.sql` — `ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "appScope" text;` (idempotent; old rows stay NULL and show "App not recorded") — and append `{ "idx": 237, "version": "7", "when": 1791262800000, "tag": "0237_session_app_scope", "breakpoints": true }` to `backend/migrations/meta/_journal.json`; add `appScope: text('appScope')` to `session` in `backend/src/db/schema/auth.ts` (:204).
- Create `backend/src/lib/session-app.ts` (pure): `appScopeForCookiePrefix(prefix: string): 'portal' | 'hr' | 'reports' | 'patient' | 'pwa'`. Modify `backend/src/auth.ts`: `session.additionalFields.appScope` (`input: false`) and `databaseHooks.session.create.before` returning `{ data: { appScope } }` from the build's `cookiePrefix` (a closure — no headers needed).
- Modify `backend/src/lib/issue-session.ts` (:36): pass `headers: c.req.raw.headers` to `createServerSession`, so a Team session records its device and address (today they are stored empty). *Read from the Better Auth source, not run: confirm in the integration test.* Better Auth skips its origin check for a non-`Request` call, so the guard is unaffected.
- Create `backend/src/lib/user-sessions.ts`: `listUserSessions(db, userId, currentSessionId)`, `revokeUserSession(db, userId, sessionId)`, `revokeOtherSessions(db, userId, keepSessionId)`, `getCurrentSessionId(c)` (via `getAuth(c).api.getSession`).
- Modify `backend/src/routes/staff-core.ts` (:1296-1360):
  - `GET /:id/sessions` → `{ id, app, userAgent, ipAddress, createdAt, lastActiveAt, expiresAt, isCurrent }[]` from the `session` table (`lastActiveAt` = `updatedAt`, refreshed at most daily); **never the token**.
  - `DELETE /:id/sessions/:sessionId` — the id pattern becomes `[A-Za-z0-9_-]{16,64}`; new `DELETE /:id/sessions` ("sign out everywhere").
  - Gates: list `staff:read`, revoke `staff:update`, stated with `denyUnless({ apps: ['portal', 'hr'] })`; **who may be signed out (owner's answer to OQ-5a, 2026-10-29: "No" — an HR Administrator may not sign out a Doctor or another HR Administrator):** an **Administrator** may act on anyone (never on their own current session); an **HR Administrator** only on people whose role they may already manage — Staff, Receptionist, Lab Technician, or no role (`HR_ASSIGNABLE_ROLES`, `packages/rbac/src/index.ts:127`) — so a Doctor, another HR Administrator, an External Trainer or an Administrator can be signed out only by an Administrator. One shared rule: `canManageSessionsOf(callerIsFullAdministrator: boolean, targetRole: string | null | undefined): boolean` in `packages/rbac/src/index.ts` beside `canDelegateRoleChange`, used by the routes and by the HR tab (which hides the buttons and says "Only an Administrator can sign this person out" when it returns false). How the caller is known to be a full administrator follows the existing reset-password check (`staff-core.ts:1818`).
  - Self-protection: ending your **own current** session → `400 { code: 'CURRENT_SESSION' }`; your own "everywhere" keeps the current session; if the current session cannot be identified for a self-target → `409`.
  - Revoking someone else's sessions → `revokeAllSessionsForUser` + `revokeAllStaffDevices(db, staffId)`, and revoking a single Team-app (or unknown-app) session also clears that person's trusted devices — otherwise the phone signs straight back in with no code (a trusted device, 30 days, `lib/staff-trusted-device.ts`). Audit: the existing `revoke_staff_session` and a new `revoke_staff_sessions_all`.
- HR: rewrite `hr/src/features/staff/components/staff-sessions-tab.tsx` — "Signed-in devices": app badge (Portal / HR app / Team app / "App not recorded"), device and place, last active, a "This session" badge, per-row **Sign out**, and **Sign out everywhere** (through `useConfirm`; the text says a lost phone also receives its own text codes, so the SIM must be blocked too). `describeDevice` moves to `hr/src/features/staff/session-display.ts`; `StaffSession` and a revoke-all action in `hr/src/lib/actions/staff.ts` (:339-358).

**Interfaces:**
- Produces `buildRoleMatrixView`, `matrixSaveConfirmation`, `canManageSessionsOf` (`@denel/rbac`), `appScopeForCookiePrefix`, the `user-sessions` functions, and the routes above; `GET /api/roles/:id/permissions` → `{ roleId, scope, mode: 'matrix' | 'bundle', appAccess, roleScopes, bundleCount, isSystem, permissions }`; the staff Sessions list item shape above.
- Consumes (unchanged): `resolveRolePermissions`, `applicableBundleScopes`, `revokeAllSessionsForUser`, `revokeAllStaffDevices`, `denyUnless`, the portal and HR `useConfirm`.

**Tests** (new unless noted):
- backend, DB-free — `tests/unit/role-matrix-view.test.ts`: **"a Team-app view with no rows is `bundle`, never `inherited`"**; **"the granted set is exactly the effective set passed in"** (key assertion); **"a doctor's Team-app view has appAccess false"**; **"bundleCount counts only the bundles that apply to that app"**. `tests/routes/roles-permissions.test.ts` (mocks as in `tests/routes/compliance-categories.test.ts`, plus a fake db and a mocked resolver): **"GET doctor / pwa never asks the portal resolver and grants no appointments, patients or x-rays"** (red today); **"a non-administrator gets 403"**; **"PUT with an unknown app answers 400"**; **"PUT for an unknown role answers 404"**; **"PUT for an app the role does not use answers 400"**; **"PUT replaces the rows in one transaction"**. Extend `tests/unit/rbac-config.test.ts`: **"a doctor on the Team app resolves only dashboard:read"**. `tests/unit/rbac-matrix-copy.test.ts`: **"null when the role is already in matrix mode"**; **"bundle count is singular and plural, and the zero-bundle branch"**; **"says the role, the app and the K / A / R figures"**; **"the built-in warning appears only for a built-in role"**; **"never says 'inherited'"**. `tests/unit/user-sessions.test.ts`: **"cookie prefix to app"**; **"an HR Administrator may act on Staff, Receptionist, Lab Technician and no-role people — and on no Doctor, HR Administrator, External Trainer or Administrator"** (`canManageSessionsOf`); **"an Administrator may act on anyone"**; **"the list never carries a token"**; **"'everywhere' for yourself keeps the current session"**. `tests/unit/issue-session.test.ts` (stub `getAuth` as in `session-cache.test.ts`): **"createServerSession receives the request's headers"** (red today). `tests/integration/migrations.test.ts` (DB-free) after adding 0237.
- hr (Node only) — `tests/unit/staff-sessions.test.ts`: `describeDevice` for Chrome on Windows, Safari on iPhone, and an empty agent; the app labels.
- portal — `tests/unit/role-permission-matrix.test.tsx` (mock `@/lib/api-client`): **"an app the role does not use shows the explanation, no checkboxes and no Save, and never says 'inherited'"**; **"Save shows the confirmation and sends nothing until confirmed"**; **"Cancel sends nothing"**; **"Confirm sends the ticked pairs"**; **"a save with nothing ticked is refused"**; **"Return to bundles sends an empty list after a confirm"**.
- backend, real database (writes; one file; `residue-check.cjs` must read 0; **the owner's approval of this plan is the go-ahead**) — `tests/integration/staff-sessions.test.ts` (model: `hr-admin-privilege-limits.test.ts`): sign the target in to the portal and the HR app (the hook must stamp `portal` and `hr`), insert a Team-app session and a trusted-device row; **"the list shows the three sessions with the right apps"**; **"revoking the portal session makes that cookie fail at once"**; **"ending your own current session answers 400"**; **"sign out everywhere leaves no session and no trusted device"**; **"a receptionist gets 403"**; **"an HR administrator acting on a doctor, on another HR administrator or on an administrator gets 403, and on a receptionist succeeds"**.

- [ ] **Step 1: Write the failing tests** (the list above).
- [ ] **Step 2: Run them and see the right ones fail**
  Backend: `cd backend && node scripts/dev-local.mjs vitest run tests/unit/role-matrix-view.test.ts tests/routes/roles-permissions.test.ts tests/unit/rbac-config.test.ts tests/unit/rbac-matrix-copy.test.ts tests/unit/user-sessions.test.ts tests/unit/issue-session.test.ts tests/integration/migrations.test.ts`
  HR: `cd hr && node node_modules/vitest/vitest.mjs run tests/unit/staff-sessions.test.ts`
  Portal: `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/role-permission-matrix.test.tsx`
  Expected: each new test FAILS for its own reason; `rbac-config.test.ts` and `migrations.test.ts` PASS before 0237 exists.
- [ ] **Step 3: Implement** P1-24 → P1-26 → P1-25. Add the migration last of the P1-25 steps, then run `migrations.test.ts`.
- [ ] **Step 4: Run the same commands again.** Expected: all PASS. Then `tests/integration/staff-sessions.test.ts` (one file) and `residue-check.cjs` (0).
- [ ] **Step 5: Gates** — `pnpm --filter backend typecheck` · `pnpm --filter portal typecheck` · `pnpm --filter hr typecheck` · `pnpm --filter @denel/rbac typecheck` (if the package has one) · `pnpm exec biome check` on the touched files · `pnpm audit:contracts` (routes and calls changed).
- [ ] **Step 6: Breakage check** (`mutate.cjs`): (a) restore the portal fallback in the GET; (b) drop the `appAccess` rule for the PUT; (c) let a revoke succeed for a receptionist; (d) let the current-session guard pass; (e) make `matrixSaveConfirmation` return `null` in bundle mode; (f) stop stamping `appScope`. Each must be CAUGHT.
- [ ] **Step 7: Apply 0237 to the walk's database** (`node scripts/dev-local.mjs node migrate.mjs`) **BEFORE the code that declares `session.appScope` is running** — Better Auth's adapter selects every declared column, so otherwise every request and sign-in fails (as built: applied with 0236 while no dev server ran; production and staging now migrate before the new image serves, see CLAUDE.md "Migrate first"); record: the register's *Fix* column (P1-24, P1-25, P1-26) with P1-25's finding that the tab was empty for everyone; one ledger line.
- [ ] **Step 8: Re-check in the browser (after the restart)** — Access Management → Roles → Doctor → Team-app matrix: "Doctor does not use the Team app…", no grid; Receptionist's Team-app matrix: its Team-app grants only (dashboard + my requests / training / payslips), badge "Follows its bundles"; Portal Matrix → Save on a role: the confirmation explains, Cancel changes nothing; a staff page → Sessions: sign Sarah in to the portal (owner types the password) and see the row, with the app, "This session" on the admin's own row; Sign out on Sarah's row makes her next click return to the sign-in page; Sign out everywhere; the admin cannot end their own session from this tab.

**Open for the owner:**
**Owner's answers (2026-10-29):**
- **OQ-5a — No.** An HR Administrator may not sign out a Doctor or another HR Administrator. *Reading used here — CONFIRMED by the owner 2026-10-29 ("HR Administrator signing out only Staff, Receptionist, Lab Technician or no-role people"):* they may sign out only the people whose role they may already manage (Staff, Receptionist, Lab Technician, or no role); a Doctor, another HR Administrator, an External Trainer or an Administrator is signed out only by an Administrator (see the gates above). *Note:* an HR Administrator can already cut anyone off by deactivating their staff record (`staff-core.ts:1074-1079`, no target check; not checked end to end) — this task closes only the sessions route and notes the other as a follow-up.
- **OQ-5b — yes:** a Save on the matrix with **nothing ticked** is refused, and the explicit **Return to bundles** button is the way back.
- *Noted, not changed:* the Write box on the matrix toggles create, update and delete together (it can add *delete* where the bundles deliberately withhold it); "Who can do this?" and the per-person Access tab count matrix rows of any app; the matrix screen is kept twice (portal and HR) so every future change is made twice; a Team session ended here does not keep a phone out for good — a trusted device signs back in with no text code unless its trust is revoked too (this task revokes it).

**Review Focus:** (1) a session can be ended only by someone holding `staff:update` **and** allowed by `canManageSessionsOf` (an HR Administrator cannot end a Doctor's, another HR Administrator's, a trainer's or an Administrator's), never by the person it belongs to through this route, and an administrator cannot sign themself out by accident; (2) the matrix confirmation promises only what the code does — including the built-in-role sentence; (3) after 0237 the existing Better Auth sessions still work (a NULL `appScope` is harmless) and no response ever carries a session token; (4) a role that does not use an app cannot be given a matrix for it through the PUT; (5) the Team-app view agrees with what `resolveRolePermissions(…, 'pwa')` returns for every built-in role.

---

<!-- FIX TASKS 4.1–4.5 ARE INSERTED ABOVE THIS LINE, IN ORDER -->

### Task 4.6: Doctor commission — the wording, the rate box, and the two places an internal doctor loses commission

Fixes **P1-17, P1-17b, P1-29, P1-31**. The owner's rule: *doctors are paid a commission percentage
on the services they perform* (the clinic's rate: 40%). Whether a doctor is "internal" (works for
the clinic, may hold a login; fixed once set) or "external" (visiting) does **not** decide whether
they earn commission. **No backend behaviour changes** (the commission engine,
`backend/src/lib/commission-service.ts` `computeAccrualsForInvoice`, and `PUT /api/services/:id/doctors`
are already type-blind — verified by reading); the backend gets guard tests and two comments.
**Not in this task:** P1-30 (visits attach no doctor to their lines) — the owner decides when.

**Files:**
- Modify `portals/src/features/services/components/service-doctors-section.tsx`: delete `isInternal` (:206) and make `rateDisabled = !isAdmin || row.noCommission` (:208); always render the rate `<Input>` and the "No commission" `<Switch aria-label="No commission">` (replace the Badge branch :241-265 and the empty `<div />` :267-281; drop the `Badge` import); replace the text at :191-196.
- Create `portals/src/features/specialists/components/commission-step.tsx` — move `CommissionStep` out of `portals/src/features/specialists/pages/detail.tsx` (:521-569) so it can be tested; its "no default rate" sentence (:561-564) is replaced; `receivesCommission` stays a pure function of the rate.
- Modify the wording at: `specialists/pages/index.tsx:76-77`, `specialists/components/add-specialist-sheet.tsx:170-171` (and the comment :62), `specialists/components/specialist-access-step.tsx:77` ("billed by commission"), `specialists/components/grant-login-dialog.tsx:36,96-97` (the false "employment record" claims), `portals/src/lib/actions/specialists.ts:117-125` (JSDoc; `staffRowId: string | null`).
- Create `portals/src/features/payment-plans/utils/commission-rate.ts`; modify `payment-plans/components/plan-line-items-editor.tsx`: `handlePickDoctor` (:248-254) stops writing `commissionRate: 0` for internal doctors; delete `isInternalDoctor` (:423), the "Internal doctor — no commission" label (:608-609) and the comment at :46.
- Comments only: `backend/src/db/schema/specialists.ts:9-12`, `backend/src/scripts/backfill-staff-specialists.ts:103`.
- Docs: `project-docs/account-creation-workflows.md` §C and §D, one sentence each (all specialists earn commission on what they perform; internal/external says only whether they work for the clinic and may hold a login).
- Tests (new unless noted): `portals/tests/unit/service-doctors-section.test.tsx` (model: `service-pricing-matrix.test.tsx`: mock `@/lib/actions/services` `getServiceDoctors`/`setServiceDoctors`, `@/lib/actions/specialists` `listSpecialists`, sonner; `renderWithRouter`, `installRadixPolyfills`), `portals/tests/unit/specialist-commission-step.test.tsx`, `portals/tests/unit/plan-line-commission-rate.test.ts`, `portals/tests/unit/commission-wording-guard.test.ts` (source scan in the style of `money-formatting-guard.test.ts`), extend `portals/tests/unit/specialists-list-page.test.tsx`; backend: extend `backend/tests/unit/commission-service.test.ts` (today pure math; add a fake-db block) and create `backend/tests/routes/service-doctors.test.ts` (template: `backend/tests/routes/invoices.test.ts`).

**Interfaces:**
- Produces `commissionRateFor(doctor: { defaultCommissionRate: number }, link?: { commissionRate: number | null; noCommission: boolean }): number` in `commission-rate.ts` — returns `0` when `link?.noCommission`, otherwise `link?.commissionRate ?? doctor.defaultCommissionRate`. Both `plan-line-items-editor.tsx` handlers (service pick and doctor pick) use it, so they can no longer disagree.
- Produces `CommissionStep` exported from `specialists/components/commission-step.tsx` (same props as today).
- Consumes (unchanged): `getServiceDoctors` / `setServiceDoctors` (`PUT /api/services/:id/doctors` stores `commissionRate`, `noCommission`, `withholdingTaxRate`, `isActive` as sent, rate must be 0–100, gate `services:update`).

**Wording (replacements the tests assert; plain, short, true):**
- Service wizard step 3: "Every doctor earns commission on the services they perform. Leave the rate blank to use the doctor's default rate, or enter a different rate for this service. Turn on “No commission” to waive it on this service."
- Commission tab, no default rate: "No default commission rate is set. This specialist earns commission only on services that set a rate for them. Use Edit to set a default."
- Specialists page and Add specialist intro: "…external specialists are visiting providers. All specialists are paid commission on the services they perform." (The Type labels carry no commission claim; keep them.)
- Grant login dialog: drop every mention of an employment record; say "a portal login with the Doctor role".

- [ ] **Step 1: Write the failing tests**
  - `service-doctors-section.test.tsx`: **"an internal doctor's row has a rate box and a No commission switch"** (the box with placeholder `40% (default)` is enabled, the switch exists, no "Internal" badge); **"saves the rate typed for an internal doctor"** (`setServiceDoctors('svc-1', [{ doctorId, commissionRate: 25, noCommission: false }])`); **"No commission disables the box and saves noCommission: true"**.
  - `specialist-commission-step.test.tsx`: **"a rate of 0 shows the new sentence for an internal and an external specialist, and never mentions payroll"**.
  - `plan-line-commission-rate.test.ts`: **"an internal doctor with no link gets the default rate"**; **"the link rate wins over the default"**; **"noCommission gives 0"**.
  - `commission-wording-guard.test.ts`: **"no screen says internal doctors are salaried or earn no commission"** — scans `portals/src` and `hr/src` for `salaried staff`, `typically paid via payroll`, `Internal doctor — no commission`, `don't earn commission`, `does not receive commission`, `billed by commission`.
  - `specialists-list-page.test.tsx`: the intro no longer says external specialists are "paid on commission" as a contrast.
  - `add-specialist-sheet.test.tsx` (the file Task 4.1 creates; extend it): **"Add specialist will not save a blank commission"** (OQ-6a — the field is required; 0 is allowed but must be typed) and **"the hint says 'the clinic's usual rate'"**.
  - Backend guards (**pass today**; they pin the rule): in `commission-service.test.ts`, `it.each(['internal', 'external'])` with a fake db `{ query: { invoiceLines: { findMany }, specialists: { findMany } } }`: *default 40 on a line gives 40% of `lineAfterDiscount`*; *a line rate beats the default*; *a line rate of 0 gives no accrual*; *default 0 with no line rate gives none*. In `service-doctors.test.ts` (fake `getDb` whose transaction captures `insert().values`): **"stores an internal doctor's rate and noCommission exactly as sent"** and **"answers 400 for a rate of 101"**.
- [ ] **Step 2: Run them and see the right ones fail**
  Run (portal): `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/service-doctors-section.test.tsx tests/unit/specialist-commission-step.test.tsx tests/unit/plan-line-commission-rate.test.ts tests/unit/commission-wording-guard.test.ts tests/unit/specialists-list-page.test.tsx`
  Run (backend, DB-free): `cd backend && node scripts/dev-local.mjs vitest run tests/unit/commission-service.test.ts tests/routes/service-doctors.test.ts`
  Expected: the portal tests above FAIL (box disabled / badge shown / old text / the helper does not exist); the backend guards PASS.
- [ ] **Step 3: Implement** the Files above, smallest change first: the helper and the plan editor (money), then the link row, then the Commission tab move, then the wording.
- [ ] **Step 4: Run the same commands again.** Expected: all PASS.
- [ ] **Step 5: Gates** — `pnpm --filter portal typecheck` · `pnpm --filter backend typecheck` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts`.
- [ ] **Step 6: Breakage check** (`mutate.cjs`, portal runner): (a) put `isInternal` back into `rateDisabled`; (b) make `commissionRateFor` return `0` for a doctor with no link; (c) put "salaried staff" back in the step-3 text. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — the two sentences in `account-creation-workflows.md`; the register's *Fix* column (P1-17, P1-17b, P1-29, P1-31); one ledger line.

**Open for the owner (asked at the plan review, not decided here):**
**Owner's answers (2026-10-29): both as recommended.**
- **OQ-6a — yes:** Add specialist today saves a blank Commission % as **0%** — a new doctor silently earns nothing. The field becomes required (0 is allowed but must be typed), with a hint "the clinic's usual rate". **Added to Step 1** of this task: a test **"Add specialist will not save a blank commission"**; the change is at `add-specialist-sheet.tsx:133-134`.
- **OQ-6b — part 3, not now:** P1-30 (an estimate or walk-in visit gives its lines no doctor, so nothing accrues) is settled when the visit is walked in part 3 (the alternative, a new `resolveSpecialistIdForDoctor(db, doctorId)` in `backend/src/lib/doctor-identity.ts` used by `estimate-service.ts` and `walk-in-service.ts`, posts DR 5110 / CR 2100 on every visit and needs the accountant's sign-off).
- *Noted for later, not for this round:* a doctor cannot see their own earnings (the `commissions` permission is held only by the financial bundles; payouts need it too); HR "Add Staff" and the registration approval zero a clinical practitioner's default rate unless "receives commission" is on (part 4).

**Review Focus:** (1) an old payment plan keeps its stored 0 — it must not be re-priced; (2) no new commission posts anywhere except where a specialist is already attached to a line; (3) the wording guard must not fire on the register or the docs (it scans `portals/src` and `hr/src` only).

---

### Task 4.7: "Sign out my other devices" in My profile — added at the owner's request, BUILT 2026-10-29

*Owner, 2026-10-29: "I want sign out my other devices button in My profile."*

**What it is.** A button in My profile (portal and HR app, every role that signs in there) that
ends every session of the signed-in person except the one in use, and shows first what will be
signed out.

**Built.**
- `backend/src/routes/profile-sessions.ts`: `GET /api/profile/sessions` (the caller's own sign-ins,
  never a token) and `DELETE /api/profile/sessions/others`. No id appears anywhere, so there is
  nothing to forge. The phones' trust is revoked before the sessions, in one transaction; when the
  session in use cannot be told, `409 CURRENT_SESSION_UNKNOWN` and nothing is ended; one `auth` /
  `signed_out_other_devices` audit row (no token); portal and HR app only.
- One shared block `SignedInDevices` in `@denel/ui` used by both My profile pages; the pure helpers
  (device names, grouping, sentences) are in `@denel/utils` (`session-display.ts`); the HR staff
  Sessions tab says "To sign out your own other devices, use My profile."
- Accepted beyond the brief: `revokeOtherSessions` counts only live sessions (this also fixed the
  staff tab's "everywhere" count); a "Show all N devices" toggle; repeated devices grouped in the
  confirmation.
- Tests: backend route test + real-database `profile-sessions.test.ts` (6) and `staff-sessions.test.ts`
  (13); utils, HR and portal tests; 40 breakage checks CAUGHT.

### Task 4.8: A deactivated or deleted staff record can no longer sign in — added from review finding F1, BUILT 2026-10-29

**The defect.** Deactivating or deleting a staff record closed only the Team app and the kiosk; a
password sign-in to the portal or HR app went on working, because only `banned` blocks one and only
the offboard route and the specialist's deactivation set it. "Deactivate" meant less than the
screen said.

**Built.**
- `setStaffStatus` / `softDeleteStaff` (`lib/staff-status.ts`) suspend the login (`user.banned`, reason
  "Staff deactivated") and end the sessions and the trusted phones of every staff record of the
  login, in the record's transaction. Reactivating lifts only that suspension, and not while another
  record of either side (staff or specialist) still holds it (`lib/login-suspension.ts`, shared with
  `setSpecialistActive`); offboarding keeps its own reason, "Offboarded". Any new path that changes
  `staff.status` or `staff.deletedAt` goes through these two functions.
- Nobody deactivates, suspends or deletes their own account (`400 OWN_ACCOUNT`), so the only
  Administrator cannot lock themself out.
- Sign-in answers "Your account has been deactivated. Please contact your administrator." (portal:
  only for the `BANNED_USER` refusal; other 403s stay "Invalid email or password."); the Team-app
  text-code password reset no longer texts deactivated, suspended, deleted, login-less or shared
  numbers (`lib/staff-phone.ts`); the portal specialist Access tab says "Already offboarded" only for
  an offboarded login.
- `portals/tests/unit/_source-scan.ts` was rewritten as a real scanner (it matches TypeScript's own
  parser on all 935 portal and HR files): the old helper stopped reading after a string containing
  `/*`, so 12 stretches of real code had been invisible to every source-scan guard test.
- Not done: staff who were deactivated before this change still have a working login in any database
  that holds such people (none locally). A dry-run-first one-off script is part of Task 4.9 (B3).

### Task 4.9: The final audit and its fix wave — added 2026-10-29, BUILT 2026-10-30 (browser re-check pending)

**Why.** The owner asked for a deep adversarial review and audit after everything was built: "nothing broken or left behind, everything in sync, no gaps, vulnerabilities or potential bugs, UI and user experience on point".

**The audit (2026-10-29).** Six read-only reviewers on the whole round: security; data, migrations and deploy; patient texts, money and commission; sync with the spec and the docs; UX and accessibility; test quality and the full-run prediction. 2 Critical, 41 Important, 80 Minor. Reports: `project-docs/production-walkthrough/reviews/audit-1…6`. The register ("Final adversarial audit and fix wave") lists what each lens found and what was left by decision.

**The fix wave (2026-10-30).** Nine Sonnet implementer batches, each test-first with a breakage check, each verified by the controller (tests re-run, real-database files one at a time with a residue check, all typechecks, `pnpm audit:contracts`, a scan for hidden control characters):

| Batch | Fixed |
|---|---|
| B1 | no text with an unfilled placeholder is ever sent (last line in `sendSMS`, held before the scheduler sends); `{{x}}` counts as unfilled; one clinic-time helper; the guardian's number for a child; do-not-contact enforced; `firstNameOf`; one way to write money |
| B2 | booking text truth; recare / scheduled-reminder / compliance validation; the payment reminder reads everything on the server with a cooldown; flexible-plan text (migration 0239); commission 0–100; no "PWA" in backend strings; offboarding a doctor takes them off the booking list; `PATCH /api/specialists/:id` says why a login stays closed |
| B3 | migration locks and `lock_timeout` (transaction-scoped, works behind a pooler); cleanup script for staff deactivated earlier; CI pins the deploy order; lock order login → record; migration 0238 (unique stage, session index); stage save keeps the sent-ledger; phone lookup in SQL; recovery-account note |
| F1, F2a, F2b | reminder, template and messaging screens; access screens (names, matrix, offboarding, specialist sheets); sign-in, My profile, integrations, brand assets, one vocabulary, readable error text, password messages |
| S1, S2 | who may take over or lock out a login (phone/email change, linking, role-less logins with extras, `users.ts`, specialists); a suspended login refused everywhere (kiosk, `verifySession`, Team sign-in, reminders, push), self-service profile values, cron and audit address |
| T1 | no real network from any backend test; a real source scanner for the backend and the HR tests; a real-database migration test; tests typechecked (`pnpm typecheck:tests`); load-flake hardening |

**Final review of the wave (2026-10-30).** Four more read-only reviewers read the wave's own diff (50 792 lines): no regression found; 1 Critical (the Scheduling → Reminders page's per-row Send sent nothing — pre-existing), 3 Important, 21 Minor; all fixed in batch R or by the controller, except what the register lists as left by decision.

**Migrations.** 0238 (unique reminder stage, session index) and 0239 (flexible-plan text) were applied to the walk database with the new runner on 2026-10-30; a second run applied 0, `db:drift` clean.

- [x] **Step 1: the one full run — DONE 2026-10-30 and 2026-11-05** (owner: only once, after everything; owner 2026-10-30: never the `reports` and `team` suites; the whole backend suite ran on 2026-11-05 after the owner stopped their backend: 325 files / 5,524 tests passed, 0 skipped, residue clean). Result: root self-tests 55/55, `audit:contracts`, `pnpm lint` 7/7, lint ratchet OK and tightened, typechecks of the nine packages and `pnpm typecheck:tests` 5/5, utils 238, app-kit 29, HR 289, the whole portal 183 files / 1757 tests, a clean-database migration proof (239 migrations from zero, a second run applies 0, no drift). Original plan for the steps: Order: root gates (`node --test scripts/deploy-workflow.test.mjs scripts/api-contract-audit.test.mjs`, `pnpm audit:contracts`, `pnpm lint`, `node scripts/lint-ratchet.mjs`); typechecks of the nine packages and `pnpm typecheck:tests`; the package suites (`packages/utils`, `packages/app-kit`, `hr`, `portals`); the whole backend suite with the owner's backend stopped (`cd backend && node scripts/dev-local.mjs vitest run`, the first line must name `localhost:5434/denel`, `skipped` must be 0); `residue-check.cjs` and a before/after `db-baseline.cjs` diff; the clean-database migration proof and `db:drift`. A failure is fixed test-first and only the failing files re-run.
- [ ] **Step 2: browser re-check** with `.superpowers/sdd/production-walkthrough-plan/recheck.md` (sections A–F): the owner restarts the backend first (it must run the new code), Claude drives Chrome, the owner types every password.

---

### Task 5: Part 1 chapter, into the HR app

**Files:**
- Create: `project-docs/staff-guide/01-admin-setup.md`
- In the app: one training module in the HR app

**Interfaces:**
- Consumes: part 1's register rows (only *keep* and fixed *change* flows) and screenshots.
- Produces: the chapter format every later chapter follows.

- [x] **Step 1: Write the chapter — DONE 2026-11-09** (`project-docs/staff-guide/01-admin-setup.md`: 16
  sections, 47 pictures from `project-docs/staff-guide/screenshots/ch01-*.png`, a go-live checklist and a
  "not in this chapter" list; the browser re-check and the Add Staff draft fix, register P1-62, came first)

Per flow, in the walk's order: an **SOP box** (who does it, when, the rule), then numbered steps
with screenshots, then "check that it worked", then "mistakes to avoid". Removed and undecided
flows are absent; a split-off change is described as it works today, or left out if it does not
work (design §6). Plain language for clinic staff.

- [x] **Step 2: Owner approves the chapter and its format** *(gate)* — **APPROVED 2026-11-09** ("I have gone through all and I approve it"); the layout is written into the register's header

Changes go back into the file until the owner approves. The approved layout is written into the
register's header as the chapter format for parts 2–5.

- [x] **Step 3: Load it into the HR app — DONE 2026-11-09**

HR app (`localhost:5176`) → Training (`/trainer/training`) → new module titled
`Staff guide — Admin setup`, **not published, nobody assigned**; paste the chapter into the
module's editor and upload each screenshot through it.

*How it was done:* the module was created in the HR app (Training → New module, "Publish immediately" off);
the chapter was turned into HTML (the grey boxes, numbered steps, tables and tick-boxes `☐` survive the
editor; the server's sanitiser drops `<input>`), its 47 pictures were uploaded through the editor's own
upload call (`uploadFile`: `storageCategory=staff`, `folder=training`, `profile=image`, private bucket), the
HTML was pasted into the editor and **Save content** pressed. A reload showed all 47 pictures. The
description was typed in "Edit details" (a first attempt through the Create form lost it: the browser
driver's `fill` on a `<textarea>` does not reach React's state — a driver quirk, not an app bug).

- [x] **Step 4: Confirm it stays a draft — DONE 2026-11-09**

Read-only query on `training_materials` for that title. Expected: `published = false`,
`assignedTo = []`, `publishedAt` null. Mark the register's Chapter column for part 1's flows.

*Result:* exactly one row, `published = false`, `publishedAt` null, `assignedTo = []`, no
`staff_training_progress` rows, one `section` block with 47 pictures stored as `private-file://` references
(no 75-minute signed link left in the text), the same structure as the chapter (1 H1, 19 H2, 45 H3, 15
boxes, 3 tables, 15 dividers, 11 tick-boxes). The Team app's training list skips drafts
(`routes/staff-portal.ts`: `if (!material.published) return false`). **Never press the module's Published
switch or the Assign tab's buttons:** a published module with nobody assigned goes to all staff. The
register's Chapter column is filled for 1.01–1.16. Query script: scratchpad `guide-module-check.cjs`
(read-only; prints no secrets).

- [x] **Step 5: Plan the next part — DONE 2026-11-09** (appended below: "Parts 2 and 3 — the patient
  visit", Tasks 6–9; the flow list comes from a read-only survey of the portal's code,
  `production-walkthrough/part23-screen-inventory.md`)

Append parts 2–3 (the patient visit) to this plan in the same shape as Tasks 3–5: flow list
drafted from the portal's front-desk and clinical screens, shown to the owner at the start of the
session.


---

## Parts 2 and 3 — the patient visit (planned 2026-11-09, after chapter 1 was approved)

Design §3: reception and doctor are walked together as **one patient visit**, in the order a real visit
happens, switching between their two logins; then each role's other portal work, role by role; **one fix
round** for both; **one chapter each**. Portal only. The flow list below was drafted from the portal's
code, not from memory: `project-docs/production-walkthrough/part23-screen-inventory.md` is the survey it
comes from (every screen, its permission, its button labels, what it writes and sends, the audit findings
that touch it). Its banner says which claims were re-checked against the code and which still wait for the
walk. **This plan is shown to the owner at the start of the part-2 session, which is a NEW session** (owner,
2026-11-06); the owner adds, drops or reorders flows before anything is walked.

### Task 6: Walk parts 2 and 3 — one patient visit, receptionist and doctor

**Files:**
- Modify: `project-docs/production-walkthrough/register.md` — new sections "Part 2 — Receptionist" and
  "Part 3 — Doctor", one table each with part 1's columns; **one** problem numbering, `P2-NN`, for both
  roles, because one fix round covers both (design §6)
- Create: `project-docs/staff-guide/screenshots/2.NN-<short-name>-<n>.png` (reception flows) and `3.NN-…`
  (doctor flows) while walking; the chapters' own pictures come later (Task 9)
- Read first: `project-docs/production-walkthrough/part23-screen-inventory.md`

**Interfaces:**
- Consumes: part 1's people and settings — Sarah Sackuah (Receptionist, FDM-S0001), Mathias Elorm (internal
  doctor, commission 40 %, linked to all four services), Dan (HR Administrator); four services with sample
  prices (Consultation 100, Scaling and Polishing 250, Filling 200 / 300, Extraction 150 / 350), six payment
  methods, five appointment types, the 24-hour and 2-hour reminder stages; Hubtel and R2 keys; node-cron on.
  The approved chapter format (register header).
- Produces: rows `2.NN` (reception) and `3.NN` (doctor) with Result and Verdict, problems `P2-NN`,
  screenshots, and a few invented test patients whose phone numbers and e-mail belong to people who agreed.

**One visit, two logins.** Each person works in their own private Chrome window (`isolatedContext`); the
owner types both passwords and Claude never sees them. The administrator's window stays open for set-up the
visit turns out to need (below). Say which login is acting at every step.

**Three visits, so every path is walked.**
- **Visit A — an adult, the full path (doctor-first).** Booked with "Requires estimate" ticked: register →
  book → confirmation text → arrival and check-in → seated → chart and examination → X-ray → the doctor's
  estimate → reception confirms and takes payment → treatment plan → prescription → lab → treatment done →
  visit completed → balance → receipt, statement, reversal → follow-up. Book it for today, a few hours
  ahead, so one session can run it; book a second one about 25 hours ahead and check on the next cron tick
  (every 15 minutes) that the 24-hour text arrives.
- **Visit B — a child with a guardian, reception bills directly.** "Requires estimate" off; check-in with
  the consultation fee; the doctor's "Skip" path; a payment plan; the guardian's number gets the texts; an
  insured patient only if insurers are set up.
- **Visit C — a walk-in with no booking** (optional, if time allows).

- [ ] **Step 1: Open the session**

Read the register, the design §4–§6 and §9, the inventory, and the ledger's last ~40 lines
(`.superpowers/sdd/production-walkthrough-plan/progress.md`). Ask the owner, in plain words, before any
patient is opened:

1. **Is the data already in the walk database test data?** Counts only (2026-11-09): 5 patients, 4
   appointments, 2 invoices (3 lines), 2 payments, 1 treatment plan, 1 payment plan (3 instalments), 1
   patient case, 13 SMS rows. Names must be invented and every number a consenting person's (design §9).
   Claude opens no patient record until the owner says so. **A real patient's details in the database or on
   a screenshot is a STOP condition:** ask the owner what to do.
2. **Which real numbers and addresses may the test patients carry?** Every text is a Hubtel credit and
   reaches a real phone: the welcome text at registration (always sent), a booking with "Send SMS
   notification" ticked, the 24-hour and 2-hour reminders (node-cron is on), payment confirmations,
   receipts, lab updates, the payment reminder. The first real e-mail goes to an address the owner names.
3. **Are the servers up on current code?** Backend `:3000`, portal `:5173`; Chrome tools connected; browser
   pop-ups allowed for the portal (the receipt opens a print window); the owner knows Sarah's and Mathias's
   passwords.
4. **Does the owner want to keep Claude driving?** (Confirmed in part 1.)

Then show the flow list below in plain words; the owner adds, drops or reorders. Write the agreed list into
the register (new Part 2 and Part 3 tables).

Draft flow list, in the order of a real visit (R = receptionist, D = doctor; "Visit" = which of A, B, C
walks it). *Watch for* is what the code survey saw; the walk confirms or corrects it, and a code
observation `OBS-n` is explained in the inventory.

| ID | Who | Flow | Where | Visit | Watch for |
|---|---|---|---|---|---|
| 2.01 | R | Find a patient: search by name, phone or ID; Active / Archived; tags | Patient Records → `/patients` | A | PRIVACY: phone and date of birth show to everyone who can read patients |
| 2.02 | R | Register an adult patient | Patient Records → Add Patient → Register Patient | A | SENDS the welcome text always (the toast says "sent" even if the text failed); a name equal to an existing one is refused in any letter case (OBS-1) |
| 2.03 | R | Register a child with a guardian | same sheet, "Child" (two steps) | B | the guardian's number gets the texts; the Pediatric tag is added |
| 2.04 | R | Correct a patient's details | patient → Edit Profile → Save Changes | A | the doctor is offered Edit on the list row but not on the page |
| 2.05 | R | Upload an ID or an insurance card | patient → Documents → Upload Document | A | file goes to private storage; "Delete" is offered but the server refuses it (OBS-7) |
| 2.06 | R | Book an appointment | Scheduling → New → Schedule Appointment | A, B | SENDS; "Requires estimate" routes the visit doctor-first; the "Send doctor email" box did nothing (OBS-9) and was removed in Task 8.8; no visit length and no chair (OBS-8); a past date or time (more than five minutes back, since Task 8.8), a blocked time or a clash is refused |
| 2.07 | R | Confirmation text and the patient's answer | Today card ⋯ → Send reminder; the patient's link `/c/:token` | A | SENDS; open the link in a private window as the test patient (the portal serves that page; our side is the status change) |
| 2.08 | R | Change a booking: reschedule, cancel, no-show | Appointment Details icons | B | Cancel is one click with no question and no text; Reschedule has "Notify patient by SMS" |
| 2.09 | R | Patient arrives: check in and take the consultation fee | Today card → Check In → Accept Payment → One-time payment → Record Payment | A | MONEY: lands as deposit credit, not an invoice (OBS-2); double-click must not charge twice; receipt print window |
| 2.10 | R | Check in another way: no payment (with a reason), insurance, payment plan | Accept Payment cards | B | MONEY; "Check in without payment" needs a reason of at least 3 characters |
| 2.11 | R | Walk-in with no booking | Scheduling → Walk-in → Record walk-in | C | MONEY: invoice from the catalogue; P1-30 open (no doctor on the line, so no commission) |
| 3.01 | D | Open the day | Activity → day-sheet; Scheduling (own calendar) | A | "Note pending" never clears through normal work (OBS-4); the doctor's own calendar is read-only |
| 2.12 | R | Seat the patient | Appointment Details → Seat patient | A | only reception can; the doctor's screen is read-only (OBS-3) |
| 3.02 | D | Open the chart, start a case, record the visit: complaint, histories, examination with the dental chart, diagnosis (ICD-10) | patient → Medical Records → Cases → New case → Add stage | A | PRIVACY: reception can read and write the same notes; the stage dialog says "permanently remove" but it is a soft delete; ICD-10 holds the dental set only; D14 open (a raw database message can show) |
| 3.03 | D | X-ray: add, view, share | X-rays → Add new X-ray; detail → Make shareable | A | needs X-ray types and a price per type (not set up in part 1); PRIVACY: public link plus 6-digit code that staff paste into WhatsApp; MONEY: auto-charge |
| 3.04 | D | Estimate: price the treatment, send it to reception | Activity → Create estimate (or Skip) | A, B | MONEY; "Large surcharge" confirm above twice the price; first-unit / additional-unit tariff only if an application type has it on |
| 2.13 | R | Confirm the estimate and take payment in several methods | Activity → Confirm & pay → Confirm & accept payment | A | MONEY, SENDS (one confirmation text); each method posts to its own account (carry-over 1.06); the receipt print is built from the first method only (OBS-10) |
| 2.14 | R | Payment plan, fixed and flexible | Confirm sheet → Create a plan; patient → Ledger → Payment Plans | B | MONEY, SENDS; D19 and D20 open (which payments count as plan money) |
| 3.05 | D | Treatment plan from the issued estimate | Activity → Create treatment plan → View Treatment Plan | A | greyed until reception has issued the estimate; changing an item's status re-prices it from the catalogue and replaces its id (OBS-5); the "present / accept with signature" screens are not mounted |
| 3.06 | D | Prescription | case → Add stage → Prescription; Medical Records → Prescriptions → Print | A | needs catalog items tagged Prescription (none made in part 1); stock can go below zero |
| 2.15 | R | Send work to the lab | Labs → Cases → New Case | A | only reception can (the doctor has Labs read-only); needs lab vendors, base services and a lab price (administrator screens, not set up in part 1); MONEY, SENDS; D14 open |
| 3.07 | D | Treatment done: mark the item completed | case → "Is … completed?" Yes / No / Undo | A | the payment gate only logs (OBS-6) while the reception badge says "Treatment blocked — unpaid"; commission at 40 % should accrue (carry-over 1.16) |
| 2.16 | R | Complete the visit | Appointment Details → Mark completed | A | only reception (OBS-3); a non-admin can close only a recent visit (today's or yesterday's, per the survey); nothing closes a visit by itself |
| 2.17 | R | Collect the balance | patient → Ledger → Invoices → Receive Payment | A | MONEY, SENDS; a surplus becomes wallet credit; outstanding-balance slip; one text per event |
| 2.18 | R | Receipt, statement, reversal, refund | Ledger → Transactions; Finance → Payments & Ledger; Finance → Credit Payouts | A | MONEY; a reversal needs a reason; a deposit refund is paid from the till with no second approver; walked once, on a test payment, after saying what it posts |
| 2.19 | R | An insured patient: raise a claim | Accept Payment → Insurance; Insurance → Claims | B, only if insurers are set up | MONEY; needs insurers and price lists (administrator screens) |
| 2.20 | R | Ortho consent | Ortho Consent → Download Template → Upload consent form | — | PRIVACY; the doctor can look, the server refuses his upload; paper, then a 2-page PDF |
| 2.21 | R | Book the follow-up; schedule a reminder; send a payment reminder | New Appointment (Follow-up); Scheduled Reminders → Schedule Reminder; Activities | A | SENDS; nothing in the doctor's Review stage books or reminds; the payment reminder has a cooldown |

**Set-up the visit may need, walked in the administrator's window when the visit reaches it.** Part 1 did
not set these up, so the flow that needs one stops at an empty list; the walk then switches to the
administrator, sets it up like a part 1 flow (register row `1.17…`, verdict, screenshots), and goes on. Each
one that the clinic must set up before opening is added to chapter 1 afterwards (the owner approves the
addition; the unpublished module is updated the same way it was built, Task 5 Step 3): X-ray types and a
price per type (3.03); lab vendors, base services, vendor offerings and a lab price (2.15); catalog items
tagged Prescription (3.06); insurers and their price lists (2.19); a consent template (2.20 and the
Consents screens); the first-unit / additional-unit switch on one application type (3.04 — ask the owner
whether to switch one on); and **the first real e-mail (part 1's 1.04)**: the CRM messaging pages are
administrator-only, so it is sent from the administrator's window to a test patient with an address.

**Carry-overs from part 1** (each was "not yet proven" there; prove or disprove them inside the visit):

| From | To prove in the visit |
|---|---|
| 1.04 | the first real e-mail arrives as "Denel Dental <info@deneldental.com>" (above) |
| 1.06 | each payment method (Cash, Mobile Money, Card / POS, Bank Transfer) appears when a payment is taken and posts to its own account (2.09, 2.13, 2.17) |
| 1.08 | a service goes into an estimate and a payment at its price; a per-tooth variant by tooth class; the first-unit / additional-unit price (3.04) |
| 1.10 | a reminder reaches a phone, 24 hours and 2 hours before (2.06, 2.07); the Sound & Alerts ring at the front desk |
| 1.11 | Mathias appears in the booking list; his `doctors` row is made when the scheduler is first opened (2.06) |
| 1.16 | a treatment billed to Mathias accrues 40 % commission (3.07; the payout itself is part 5) |
| 1.14 | Sarah's and Mathias's menus match what chapter 1 says; the front desk's delete rights are what she can really do (front-desk delete rule, section 14 of the chapter) |
| re-check F4 | tests-only so far: a patient flagged do-not-contact is left out of a bulk text (no portal screen sets the flag, OBS-11); the payment-reminder cooldown (2.21) |
| P1-59 | portal forms: "Leave site?" after Discard — find the cause in the fix round |

**Questions the walk will put to the owner** (policy, not facts; the owner decides on the spot and the
register records the answer — inventory section F has the reasoning):
1. Who ends a visit — only reception can seat and complete it today, nothing does it by itself (OBS-3).
2. Should the doctor raise lab work and block their own time? (Today only reception can.)
3. How far may reception go in the clinical record? (She can read and edit every note, including prescriptions.)
4. Is the check-in payment a deposit or the consultation fee? (It lands as credit with no invoice, OBS-2.)
5. Two patients with the same name: keep the refusal, or warn and allow (OBS-1)?
6. Texting consent: every new patient is texted automatically and no screen can mark "do not contact" (OBS-11).
7. The payment gate: enforce it, or leave it as a warning (OBS-6)?
8. Money authority at the desk: a reversal with any typed reason and a deposit refund with no second approver.
9. X-ray sharing by public link and code pasted into WhatsApp (7-day default expiry).
10. Messaging for reception: the menu entry opens "Administrator access only" today (inventory D1).
11. Commission on visits (P1-30): attach the booked doctor to estimate and walk-in lines so the 40 % accrues?
12. Follow-up booking: by hand at reception (today), or created from the doctor's Review stage?
13. "Send doctor email" at booking: build it or remove the box (OBS-9)? *(Decided: removed, Task 8.8.)*
14. Buttons shown but refused (Archive / Delete on payments, documents, X-rays; Ortho upload for the doctor): hide them or leave them (OBS-7)?

- [ ] **Step 2: Walk each flow, in order**

As Task 3 Step 2, plus: say which login is acting at every step; stop at every secret field and hand the
mouse over; before any step that **sends a text or an e-mail** or **moves money**, say what it will do and
to whom; a reversal or a deposit refund is walked once, on a test payment; Archive and Delete are looked
at (the question is read) and not confirmed unless the owner says; never press a bulk send or Holidays
send. Point out anything odd or risky (design §4). A problem gets a `P2-NN` entry and the walk continues
unless it blocks the next flows (design §6.1). Expected per flow: a filled register row and a screenshot of
every screen the guide will describe. Take chapter pictures only after the fix round (Task 9), so they show
the fixed screens.

- [ ] **Step 3: Close the session**

As Task 3 Step 3: the session-log line, the problems in plain words (most serious first), the memory file
(`denel_uat_and_training_guide.md`). The register alone must be enough for a fresh session to carry on.

---

### Task 7: Walk parts 2 and 3 — each role's other portal work

**Files:** the same register sections and screenshot names as Task 6.

**Interfaces:**
- Consumes: Task 6's people and test patients; the owner's answers to Task 6's questions.
- Produces: the remaining rows of Part 2 and Part 3.

Each role in its own window, the work that is not part of a visit (design §3). Draft flow list:

| ID | Who | Flow | Where | Watch for |
|---|---|---|---|---|
| 2.22 | R | Overview and its four quick buttons | Overview → `/dashboard` | by the code the seeded receptionist gets the administrator's Overview, whose figures call an administrator-only endpoint (inventory D2): confirm what she sees; the eye button hides money |
| 2.23 | R | Activities list: recare, birthday, unconfirmed, overdue; contact, complete, send a confirmation; payment reminder | Overview → Activities | SENDS; cooldown on the payment reminder |
| 2.24 | R | Scheduled reminders; block a doctor's time | Scheduling → Scheduled Reminders; panel tab Blocked → Block Time | SENDS; a blocked window refuses a booking (409) |
| 2.25 | R | Store, Inventory and Catalog | Store → Products, Sales Reports; Inventory → Receive stock, Add Item; Catalog | STOCK, MONEY; items tagged Prescription feed 3.06 |
| 2.26 | R | Expenses and petty cash | Finance → Expenses, Petty Cash | MONEY; no delete |
| 2.27 | R | Payments & Ledger overview | Finance → `/payments` (four tabs) | MONEY; "Pending Requests" are patient-app confirmations (out of scope: our side only) |
| 2.28 | R | Daily report | Clinic Reports → Daily Reports → Submit Daily Report | MONEY |
| 2.29 | R | Propose a service or a price change | Services → New service / Request change | saved as pending; the administrator approves (part 1's Services screen) |
| 2.30 | R | My profile; the "Messaging" menu entry | name menu → My profile; Messaging | the entry opens "Administrator access only" (inventory D1) |
| 3.08 | D | Overview (doctor view) | Overview → `/dashboard` | "Pending Medical Records" counts never fall (OBS-4); recent-record links open an old page |
| 3.09 | D | Medical Records lists: Cases, Estimates & Plans (promote an estimate to a plan), Prescriptions | sidebar → `/clinical/…` | the label differs between the walk ("Treatments") and the code ("Medical Records") |
| 3.10 | D | Doctor Reports (weekly) | sidebar → `/my-reports` | read only |
| 3.11 | D | Notifications and My profile | Activity → Notifications; name menu | — |
| 3.12 | D | Look-only screens: Catalog (Prescription tab), Labs (read-only), Services (propose), Ortho Consent (list, view) | their menu entries | the doctor's upload and delete are refused by the server (OBS-7); the "Block Time" hint on Unavailable points at a button he does not have (OBS-12) |

- [ ] **Step 1: Show the owner the list; they add, drop or reorder.** Write it into the register.
- [ ] **Step 2: Walk each flow, as Task 6 Step 2.**
- [ ] **Step 3: Close the session** as Task 3 Step 3. Then go straight to the fix round (Task 8).

---

### Task 8: Parts 2–3 fix round and re-check

*Written 2026-11-11, after the walk (42 flows, 45 problems), the owner's nine policy answers and their "Go" on the list. The list
in plain words, with a verdict for every flow, is the register's "Parts 2–3 fix round — the list". Its nine groups are built as
Tasks 8.1–8.16 (below, in build order), and **every problem (P2-NN, and P1-59) appears in exactly one task** — the coverage table at
the end of this task proves it. The code facts come from six read-only surveys
(`.superpowers/sdd/production-walkthrough-plan/fix8-survey-{A,B,C1,C2,D1,D2}.md`, kept in the ledger folder) and were checked
against the code by the plan's author; where a survey corrected the register, the task says so ("Register corrected").*

- [x] **Step 1: Go through the problems with the owner — DONE 2026-11-10/11.** Nine policy answers (register, "Owner's answers to
  the policy questions"); the list shown in plain words on 2026-11-11 and approved with "Go". Defaults taken without asking are
  listed under "Decisions" below for the owner to overrule.
- [x] **Step 2: Append the fix tasks to this plan — WRITTEN 2026-11-11** (8.1–8.16 below), then checked by the author's coverage
  table and by an independent Sonnet reviewer who was given the register and the plan, not the author's conclusions (its report,
  `fix8-plan-review.md` in the ledger folder; findings fixed in the tasks).
- [x] **Step 3: Build the fixes** in the order 8.1 → 8.16 — **DONE 2026-11-14.** Each task was built test-first by a Sonnet implementer, reviewed by an independent reviewer, fix-rounded, and verified by the controller (its own regression runs and its own breakage rows); then a final whole-round review in two parts (R1–R4 on Tasks 8.1–8.14; R5 and R7 on Task 8.15, the fix batches and the money fixes; Task 8.16 by its own per-task review plus the controller's breakage rows; R8 on the documents), whose findings were fixed or registered as P2-81 onward. Migrations 0240–0246 are applied in the walk database. The rulings the controller made while the owner was away are in `project-docs/production-walkthrough/fix-round-rulings.md`; the decisions still waiting for the owner are the register rows marked "decision". (The order is the dependency order; "Build order and shared files" below.)
  Expected per task: its tests failed first and pass now; its targeted gates pass; its breakage check is CAUGHT; the independent
  task review is clean.
- [ ] **Step 3b: The one full test run** — **only when the owner asks** (owner's rule since 2026-10-27; in part 1 the owner asked for
  it once, after everything was done). Recipe as Task 4 Step 3b: each package's whole suite once, `residue-check.cjs` afterwards; a
  failure is fixed test-first and only the failing files run again. The reports and team suites are never run.
- [ ] **Step 4: Re-check in the browser** — the owner restarts the backend (`pnpm --filter backend dev:local`) once Task 8.16 is done
  (earlier if a task needs it; migrations 0240–0246 are already in the walk database — each was applied when its task was built, see Rules), types every password, and Claude walks (a) every fixed
  flow, (b) every kept flow a fix touched, and (c) the "walk-again list" at the end of this task: the parts the first pass could not
  reach. Expected: each fixed flow's Re-check column reads `works`.
- [ ] **Step 5: Fix what the re-check finds** — test-first like the rest, as Tasks 8.17, 8.18, … appended here, each re-walked.
  Then Task 9.

#### Decisions that bind this round

The owner's answers (register, 2026-11-10 and 2026-11-11):

| # | Question | Answer | Built in |
|---|---|---|---|
| 1 | Check-in fee: income or deposit? | **Income** — a one-time payment is an invoice, paid, in one step | 8.1 |
| 2 | Does reception see what a lab costs the clinic? | **Yes** — no change | — |
| 3 | A visit without an estimate | **A "Create invoice" button on the day's list** | 8.1 |
| 4 | Whose commission when a line has no doctor? | **The visit's doctor on every estimate / walk-in / reception-made line**, rate from the doctor↔service link else his default (40%); reception can change or remove the doctor on a line; never changes the price; payable as the patient pays. **Consultation and X-ray earn none. The lab-commission switch stays OFF** (and pays on the margin if ever turned on) | 8.3 |
| 5 | What must a prescription show? | **All of it**: quantity, patient age and ID, prescriber's registration number, signature / stamp line, clinic address and phone, plain date | 8.16 |
| 6 | When is a lab cost recorded? | **On order** | 8.7 |
| 7 | Insurance at go-live? | **No** — hide it (reversibly) | 8.11 |
| 8 | Denel orthodontic consent wording | **The owner will supply it**; the old Framada form leaves the app now | 8.16 |
| 9 | Completed visits on the day's list? | **Yes, in a Done section** | 8.8 |

**Defaults taken without asking (the owner was told on 2026-11-11 and may overrule):** every one-time payment of any kind becomes
invoice + payment, not only the check-in fee · "Mark completed" asks a question and there is no undo (reopening a visit could
disturb commission and stock) · the "Send doctor email" box is removed (no e-mail is ever sent) · expense categories are created by
the owner or accountant (each needs the right ledger account) · the prescription drops the "Powered by" footer · the lab's cost is
booked as a liability (account 2150) at order · the reminder-link page greets the reader by first name, names the doctor and, for a child, says whose appointment it is by first name (the
text already says all of it; the endpoint is unauthenticated, so a test pins its exact fields) · reception keeps what the inventory's section F called policy questions (only reception seats and
completes a visit; only reception raises lab work and blocks time; reception can read and write clinical notes; a same-name patient is
refused; no screen sets "do not contact"; the payment gate only logs; reception can reverse a payment with a typed reason and pay a
deposit refund with no second approver; X-ray sharing is a link plus a six-digit code; the follow-up is booked by hand) — **kept as
they are, written into the guide as the rule, and asked of the owner once in plain words at the hand-off**.
**One default the owner was told is withdrawn:** *"the receptionist's Archived tab explains instead of listing"* — the survey found
the tab was empty only because the Active tab's search text carried over (Task 8.10); she keeps seeing archived patients.

#### Tasks and the register's groups

| Register group ("Fix n") | Tasks |
|---|---|
| 1 The visit's money | 8.1 |
| 2 Patient credit: one figure | 8.2 |
| 3 Doctor commission | 8.3 |
| 4 X-ray and lab charges | 8.4 (X-ray, lab price), 8.7 (lab cost at order) |
| 5 Receipts, statements, the daily report | 8.5 (dates, daily report), 8.6 (statement, internal note) |
| 6 Booking, the day's list and texts | 8.8 (day's list, booking rules), 8.9 (texts) |
| 7 What reception sees and can do | 8.10 (screens), 8.11 (insurance, money-out methods), 8.12 (outreach audience), 8.13 (leave prompts) |
| 8 The doctor's screens | 8.14 (Settings lists, chart, case words), 8.15 (one case per visit, notes, doctor's figures) |
| 9 Prescription and consent | 8.16 |
| Found after the plan was written: a rename to a name in use (P2-47, the owner's "Fix this", 2026-11-11) | 8.17 (built right after 8.1) |

#### Migrations of the round (numbered in task order; the last one today is `0239_plan_flexible_text`)

| Number | File | Task |
|---|---|---|
| 0240 | `0240_services_earns_commission.sql` | 8.3 |
| 0241 | `0241_invoice_line_commission_base.sql` | 8.3 |
| 0242 | `0242_invoice_internal_note.sql` | 8.6 |
| 0243 | `0243_lab_cost_accrual.sql` | 8.7 |
| 0244 | `0244_child_text_greeting.sql` | 8.9 |
| 0245 | `0245_insurance_hidden_by_default.sql` | 8.11 |
| 0246 | `0246_specialist_registration_number.sql` | 8.16 |

Each is additive (0240, 0244 and 0245 also change rows — switch services off, rewrite unedited texts, seed a setting — and are no-ops where the row is missing or already chosen), has its `_journal.json` entry (`idx` 240–246, `when` +86 400 000 each from
`1791435600000`) and its Drizzle edit (else `backend/src/scripts/schema-drift-check.ts` fails in CI), and is checked by
`integration/migrations.test.ts` (journal against files). **0244 rewrites stored SMS texts: deploy it outside clinic hours**
("Migrate first"). Tasks 8.1, 8.2, 8.4, 8.5, 8.8, 8.10, 8.12–8.15 and 8.17 add none.

#### Rules for every fix task (8.1–8.16)

- **Test first, targeted tests only.** Write the test, watch it fail for the right reason, make it pass. Run only the test files the
  task names plus any file whose subject the change touches. **The full backend suite only if the owner asks.** The reports and team
  suites are never run.
- **Targeted gates after each task:** `pnpm --filter <package> typecheck` for each package touched (`backend`, `portal`, `hr` …;
  `@denel/utils`, `@denel/rbac` when a shared package changed) · `pnpm exec biome check <touched files>` (0 errors, no new warnings in
  the touched lines) · `pnpm audit:contracts` when a route or a frontend call changed. Utils tests: `cd packages/utils && pnpm exec
  vitest run <file>`; portal: `cd portals && node node_modules/vitest/vitest.mjs run <files>`; backend: `cd backend && node
  scripts/dev-local.mjs vitest run <files>`.
- **Breakage check** (`mutate.cjs`, project memory `tools/`) of every new *rule* (not of pure wording): one protection at a time, the
  matching test must fail, the file is restored byte-identical (sha256 checked).
- **Order matters:** later tasks read earlier tasks' Interfaces; migrations take the numbers above; each is added to
  `backend/migrations/meta/_journal.json`.
- **Existing data:** the walk database holds patients, invoices, payments, a lab case and a plan made the old way. Nothing is
  back-filled or rewritten: old one-time payments stay credit-style payments, old invoices keep their descriptions, old chart rows are
  read as Universal. Every task says what it does to a row that already exists.
- **Backend changes need the owner's restart** of `pnpm dev:local` before they can be re-checked in the browser; frontend changes
  reload by themselves. Claude never starts, stops or restarts the owner's servers.
- **Migrations and the walk database.** The owner's backend runs `tsx watch`: it reloads on every file change, and a model that
  declares a column the database does not have yet fails every query on that table (Drizzle selects every declared column — the trap
  recorded for 0237). `pnpm dev:local` does **not** migrate, and `startup.ts` self-heals only seven unrelated schemas. So: (1) the owner
  keeps their backend **stopped** while a task is built (asked at the start of each build session); (2) right after a task writes its
  migration, the controller applies it to the walk database with `cd backend && node scripts/dev-local.mjs node migrate.mjs`
  (forward-only, additive), and says so to the owner first because it is a write to their local database; (3) before a *data* migration
  (0240's `UPDATE`, 0244's text rewrites, 0245's setting) the rows it will touch are copied out with a read-only query, so the change
  is reversible; (4) the task's DB-backed tests run only after the apply (they need the new columns, account 2150 and the widened
  `journal_entries_source_check`); (5) 0244 is applied while no old backend code can read its result (the backend stopped).
- **A test file a task names that does not exist yet is created by that task** (the plan marks only the ones it knows are new — Glob the path first: if it does not exist, it is new); a runner that reports "no test files
  found" for a named file is a failure, never green.
- **Nothing is committed** (owner's rule; git is theirs). Each task ends by writing its result into the register's *Fix* column and
  the executor's ledger, and by fixing the CLAUDE.md lines it made false (each task names them).
- **Backend integration tests write to the real local database** — used only where a task names them, **one file at a time**, and
  `residue-check.cjs` must read 0 afterwards (a test that creates `services` / `treatment_types` rows deletes them in `afterAll`:
  `sweepLeakedFixtures` sweeps only patients named `IT …`). Tests mock every sender: **real texts and e-mails are ON in this
  environment** (Hubtel keys saved, node-cron on) and the browser re-check says before any step that sends or moves money. **Never
  send Bulk SMS** (an archived patient was in its audience until Task 8.12).
- **Agents:** Sonnet only (owner, 2026-10-29: no Opus; no fable without asking). Implementers never launch agents. The controller reads
  each report against the code and records every ruling in the ledger.
- **Words a person reads** follow the guards that tests enforce (CLAUDE.md "Frontend conventions"): plain, no "PWA", "Sign out" not
  "Logout", "deactivated" / "offboarded", no "braces / placeholders / tags" in message copy; a money figure a screen could not read is
  said to be unread, never shown as zero; money through `formatCurrency` / `centsToInput`.
- **Go-live items that are not code** are collected under "Not code" at the end of this task, not hidden in a task.

#### Review Focus for the fix round (what the tasks' own tests do not exercise)

1. **Money counted twice, or not at all, across screens.** The check-in fee is now an invoice: it must appear once in revenue, once in
   the daily report, once in the statement and once in the period report, and **not** on 2200 Patient Deposits. A reviewer re-derives
   the walk's numbers (Efua: charges 700.00, received 780.00, reversed 80.00, closing 0.00 after Task 8.1) on all four screens.
2. **Commission accrues where it should not or twice:** on a Consultation or X-ray line, on a plan made from an estimate (issue and
   plan), on a line whose doctor was removed; the books balance (5110 / 2100) in every case and changing a doctor never changes a price.
3. **A text with an unfilled detail reaches a patient:** the old image between `migrate` and `up -d`, an admin-edited stored template,
   a child with no guardian name, a reminder with details and a patient with no upcoming appointment.
4. **A stale browser tab or the old image posts the old body** (check-in without lines, an edit that re-sends the date, a lines-less
   payment): refused with a sentence or harmless — never half-written (no invoice without its payment, no payment without its invoice).
5. **A running old image meets a new migration** (0240–0246 are additive; 0243 adds an account and widens a CHECK; 0244 rewrites stored
   texts): nothing the old image reads is removed, renamed or re-typed.
6. **Hidden is not removed:** insurance, the Surgical consents entry, archived patients — each is reachable again by its one switch or
   URL where designed, and an administrator keeps every power she had.
7. **Old data in the owner's walk database** (credit-style payments, Universal-numbered charts, estimate notes in invoice descriptions,
   a lab case with no booked cost) keeps working and prints.
8. **What jsdom cannot prove:** print windows and pop-ups, the doctor's real sidebar names, the 15-minute reminder tick, a real text
   arriving — these are proved in the browser re-check (Step 4), each with the owner told before anything is sent.

#### Build order and shared files

The tasks are ordered so that a file edited by several tasks is edited in this sequence (read the file again before editing):

| File / area | Tasks, in order |
|---|---|
| `one-time-payment-sheet.tsx` | 8.1 (lines, Create invoice), 8.13 (dirty guard) |
| `accept-payment-card-grid.tsx`, `accept-payment-sheet.tsx` | 8.1 (invoice prop), 8.11 (Insurance card) |
| `receive-payment-dialog.tsx` | 8.1 (no draft invoices), 8.13 (`posted` flag); its method picker via 8.11 |
| `reception-lens.tsx` (+ its test) | 8.1 (Create invoice, Collect Payment), 8.8 (Done), 8.10 (badge wording) |
| `upcoming-appointments-column.tsx` | 8.1 (cancel notice), 8.8 (filters, Done), 8.10 (Block-Time hint) |
| `service-lines-editor.tsx` | 8.1 (`toEstimateLineInput`), 8.3 (doctor select), 8.4 (hide linked X-ray services) |
| `features/services/pages/index.tsx` (Services form) | 8.3 (commission switch), 8.4 (X-ray type) |
| `estimate-service.ts` | 8.3 (doctor, rate), 8.6 (internal note) |
| `routes/worklist.ts` | 8.1 (invoice route, `loadVisits`), 8.3 (`lineDoctors`), 8.8 (day-list statuses), 8.9 (doctor name on the lenses), 8.15 (`attachPlanToVisitCase`, weekly report) |
| `appointment-checkin.ts`, `appointment-workflow.ts` | 8.1, 8.8, 8.9 |
| `daily-report-form.tsx`, `routes/reports.ts` | 8.5 (totals, endpoint, payload), 8.7 (gate removed), 8.10 (checked-in count), 8.11 (method pickers) |
| `routes/dashboard.ts` | 8.5 (revenue, receptionist's Today's Payments), 8.10 (`appointmentDayFigures`, receptionist), 8.15 (doctor) |
| `add-stage-sheet.tsx` | 8.13 (dirty guard), 8.14 (chart, selects, placeholder), 8.16 (Quantity box) |
| `lib/scheduler.ts`, SMS registry | 8.9 only |
| `payment-method-select.tsx` | 8.11 only (the refund dialog uses `excludeMethods` until then, 8.2) |
| `refund-dialog.tsx` | 8.2, 8.11, 8.13 (dirty guard) |
| `confirm-estimate-sheet.tsx` | 8.3 (per-line doctor), 8.5 (receipt date), 8.6 (note from the doctor) |
| `lib/payment-service.ts` | 8.1 (draft refusal), 8.2 (credit, refund), 8.7 (threshold call removed) |
| `routes/payments.ts` | 8.1 (`lines`), 8.2 (`/credit`), 8.5 (ISO dates) |
| `routes/patients.ts` | 8.17 (the rename check and the add route's use of it; built right after 8.1), 8.2 (ledger refund direction), 8.6 (statement feed removed), 8.8 and 8.9 (welcome text: same block) |
| `lib/walk-in-service.ts` | 8.1 (link, status), 8.3 (doctor, rate) |
| `routes/services.ts` | 8.3 (`earnsCommission`), 8.4 (`xrayTypeId`) — the same POST / PATCH / approve |
| `routes/labs.ts`, `lib/lab-case-billing.ts` | 8.3 (doctor lookup, margin), 8.4 (`clinicPrice`), 8.7 (accrual) |
| `db/schema/operations.ts` | 8.3 (`services`), 8.7 (`lab_cases`) |
| `routes/appointments.ts` | 8.8 (guards), 8.9 (text builder call) |
| `add-appointment-sheet.tsx`, `add-patient-sheet.tsx`, `add-walk-in-sheet.tsx` | 8.1 and 8.8 (content), 8.13 (dirty guard) |
| `routes/patient-cases.ts` | 8.15 (list, stage route, New case), 8.16 (prescription endpoints) |
| `packages/utils/src/date.ts` | 8.8 (`clinicStamp`), 8.16 (`ageInYears`) |
| `lib/ledger-service.ts`, `routes/invoices.ts` | 8.1 (invoice-number lock, manual invoice), 8.2 (`getWalletBalance`, FIFO apply-credit) |
| `appointment-action-dialogs.tsx` | 8.9 (reminder preview), 8.10 (the no-payment dialog's message) |
| `add-xray-sheet.tsx`, `lab-case-form-dialog.tsx`, `add-expense-sheet.tsx`, `edit-expense-sheet.tsx` | 8.4 / 8.11 (content), 8.13 (dirty guard) |

---

### Task 8.1: The visit's money — a one-time payment is an invoice, paid; "Create invoice"; the walk-in pays its own invoice

Fixes **P2-15, P2-27, P2-30** (owner answers 1 and 3). Evidence: `fix8-survey-A.md`. **Register corrected:**
(a) P2-27 — "Collect Payment" on an issued-unpaid estimate has **never worked**: it posts to `/confirm`, which
refuses an issued invoice (404 "No draft estimate found for this visit", `routes/worklist.ts:682-697`), so the card's
second button is dead today; this task makes it open Receive Payment (invoice). (b) P2-30 — the walk-in's invoice is
not linked to its visit (`createWalkIn` leaves `invoices.appointmentId` empty, `walk-in-service.ts:192-210`, and does
not stamp the visit), so the lens cannot show "View invoice / Collect Payment" for it. (c) The reception lens picks
a visit's invoice from an unordered list (`loadVisits`, `worklist.ts:142-158`), so a draft left by a split confirm can
reach "Collect Payment".
**Decided (owner answers + the survey's recommendations; the owner may overrule):**
1. A payment that names service lines becomes **price the lines on the server, issue the invoice, pay it — in the
   caller's transaction.** Income at once, a paid invoice in the ledger, a receipt that names the invoice, nothing on
   2200 Patient Deposits. A body with **no** lines behaves as today (a deposit / stale tab); `lines` together with
   `invoiceId` or `paymentPlanId` is a 400. Wallet top-up (deliberate no-invoice deposit) and the patient-app confirm
   (already invoice-based) are untouched. The only caller of check-in with a payment is the portal's one-time sheet (the other
   check-in modes, `noPaymentReason` and `paymentRecordedElsewhere`, are unchanged); `reports/lib/actions/payments.ts:15` posts a
   lines-less body to `POST /api/payments`, which behaves as today (and the reports app is read-only by rule).
2. Check-in **requires** `lines` (400 `CHECKIN_PAYMENT_NEEDS_SERVICES` without). A total that does not match the
   priced lines is 400 `CHECKIN_PAYMENT_REJECTED` naming both figures (tax is included in the server total). The
   check-in invoice is **not** linked through `invoices.appointmentId` (that slot belongs to the estimate and linking
   it would hide the visit from "Create invoice" logic); check-in keeps **one method** for now. `payment.amount` (still required by
   `checkInSchema`, `appointment-workflow.ts:226`) is a **check value only**: it must equal the server's priced total, which is what
   is posted; the client's `treatments` is ignored (the helper rebuilds `payments.treatments` from the invoice lines) and `description`
   stays as the receipt and SMS wording.
3. "Create invoice" may take a **part payment** (`coverage:'up_to_total'`, an overpayment is refused).
4. The walk-in gets an invoice-aware chooser (keeps "Payment plan"), not a bare Receive Payment dialog.
5. SMS senders do not change: one text per request with the server's total; the new route uses
   `sendPaymentConfirmationSms` (deduped in `payment_sms_sends`).
6. **Tax is part of the server's total, so it is part of the sheet's.** `computeLine` adds the line's tax to the total
   (`invoice-service.ts:534-535`: `taxAmount = lineAfterDiscount.percent(taxRate)`; the rate is `lib/service-tax.ts:30-41` — the sum
   of the service's stacked taxes, else the blended standard rate for `taxStatus = 'standard'`, else 0), but the sheet's preview stops
   at `subtotal + surcharge − discount` (`service-lines-editor.tsx:148`) and the sheet submits only when the methods equal that preview
   (`one-time-payment-sheet.tsx:407-412`). With the exact-total rule a taxed service could be paid through the sheet **or** the server,
   never both. So `GET /api/services` (the list both pickers read) returns each service's effective `taxRatePct` (computed on the
   server with `serviceTaxRatePct`, so the portal needs no tax configuration), `ServiceCatalogOption` and `ServiceLine` carry it (the route loads the rate map with `loadTaxRateMap` and the blended standard rate as `estimate-service.ts:122-124` does), `previewServiceLine`
   applies the same step with the same `Money.percent` rounding, and the sheet's total, each method's default amount and Create
   invoice's default all come from that figure. *Not determined:* whether any live service is taxed (the walk's four default to
   exempt) — the design must hold the moment one is.

**Files:**
- Create `backend/src/lib/visit-invoice.ts` — `invoiceAndPay`, `visitInvoiceLinesSchema`, `VisitAlreadyInvoicedError` (below).
- Modify `backend/src/lib/appointment-checkin.ts` (`CheckInPaymentInput`/`CheckInResult` :43-53, :69-76 add `invoice`; the payment step :141-162 calls the helper in the same transaction and try/catch: Drizzle faults stay 500, refusals stay `CHECKIN_PAYMENT_REJECTED`); `backend/src/routes/appointment-workflow.ts` (`checkInSchema` :224-235; audit `changes` :306-311 add `invoiceId`); `backend/src/lib/openapi-spec.ts` (:532-598, :2151-2202, and the new route).
- Modify `backend/src/routes/payments.ts` (`POST /` :592-612: when `lines` is present, run the helper inside **one** `db.transaction(async (tx) => invoiceAndPay(tx, …))` with `coverage:'exact'` — the route holds the pool `db`, and `createEstimateDraft` (`estimate-service.ts:87`), `issueInvoice` (`invoice-service.ts:145`) and `recordLegacyPayment` (`payment-service.ts:572`) each open their own transaction, so without the outer one a failing payment would leave an issued invoice behind: revenue, AR and commission).
- Modify `backend/src/routes/worklist.ts`: new `POST /:id/invoice`; `loadVisits` (:142-158) ranking + `visitPaidTotal`.
- Modify `backend/src/lib/walk-in-service.ts` (draft gets `appointmentId: appointment.id`, :192-210; the visit insert gets `estimateStatus:'invoiced'`, :147-159).
- Modify `backend/src/lib/ledger-service.ts` (`generateInvoiceNumber`, :55-70): inside a transaction take `pg_advisory_xact_lock` before reading MAX — check-in now creates invoices on the hot path and two simultaneous visits would otherwise collide on `23505` → 500 (audit D21: closed here for the paths this task adds and for the manual invoice; payment-plan creation and the backfill script still call it with the pool handle — `payment-plans.ts:354,365,376` via `ledger-service.ts:316,356`, `scripts/backfill-legacy-billing.ts:146,208` — and keep D21's behaviour: a collision is a `23505` and a retry works).
- Modify `backend/src/routes/invoices.ts:801-802` (a manual invoice calls `generateInvoiceNumber(db)` **outside** any transaction, so the new lock would be released at once): run the number and the insert in one `db.transaction`.
- Modify `backend/src/routes/appointment-workflow.ts` (new read-only `GET /:id/paid-total`, below). Create in `lib/visit-invoice.ts`: `visitPaidTotalOf(db: DB, appointmentId: string): Promise<number>` and the grouped `visitPaidTotals(db: DB, appointmentIds: string[]): Promise<Map<string, number>>` — `loadVisits` (private in `worklist.ts:105`) uses the grouped one (one query for the whole day list, not one per row), the route uses the single one.
- Modify `backend/src/routes/services.ts` (the `GET /api/services` list: each row gains `taxRatePct: number` from `serviceTaxRatePct`, tax rule 6 above) and the portal's service type / `ServiceCatalogOption`.
- Modify `backend/src/lib/payment-service.ts:364` (`postPayment` refuses a `draft` invoice as it refuses `void`: a draft could be marked paid with no AR entry) and `portals/src/features/payments/components/receive-payment-dialog.tsx:274-276` (exclude `draft` invoices from the payable list).
- Portal: `shared/components/service-lines-editor.tsx` (export `toEstimateLineInput(line: ServiceLine): EstimateLineInput` = the `mappedLines` body inline at `create-estimate-sheet.tsx:102-123`: quantity from `previewServiceLine(l).quantity`, amount-type surcharge/discount in pesewas via `inputToCents`, percent as typed; the estimate sheet uses it too); `one-time-payment-sheet.tsx` (:293-322: `lines: lines.map(toEstimateLineInput)` in the `createPayment` body and in the check-in `payment`; keep `treatments`/`description` for the receipt and SMS wording; fix the comments :53-59, :285-289 "pays no invoice"; new prop `invoiceForVisitId?` — title "Create invoice", checkbox "Take payment now" default on, calls `createVisitInvoice`; paid → `generatePaymentReceipt({ paymentId })`); `lib/actions/appointments.ts:70-76` (`CheckInPaymentPayload`); `lib/actions/worklist.ts` (`createVisitInvoice(id, body)`); `activity/components/reception-lens.tsx` (:97, :138-225: the button, "Collect Payment", the paid-at-check-in text), `activity/components/shared.tsx:41` (`EstimateBadge` tests `'partial'` but invoices say `partially_paid`: accept both); `appointments/components/add-walk-in-sheet.tsx` (:291-294 keep `invoice:{id,invoiceNumber,balance}` from `res.data.invoice`, :494-511 pass it on); `payments/components/accept-payment-sheet.tsx` (:97-107, :148-158) and `accept-payment-card-grid.tsx` (:40-69): an `invoice` prop replaces the One-time card by "Pay invoice INV-… (GH₵X due)" → `ReceivePaymentDialog patientId invoiceId` (seed the first source's amount with the balance); the two cancel dialogs — Activity's `activity/components/cancel-visit-dialog.tsx:57-67` (it works on a worklist visit) and Scheduling's inline dialog in `appointments/components/upcoming-appointments-column.tsx:383,611-654` (it works on `AppointmentLike` rows, which carry no billing data; region only — Tasks 8.8 and 8.10 edit this file too). Both need the paid total, so each reads `GET /api/appointment-workflow/:id/paid-total` when it opens (`denyUnless(c, user.id, { apps: ['portal'], anyOf: [[MODULES.PAYMENTS, ACTIONS.READ]] })`, answer `{ paidTotal: number }`, the same SUM as `visitPaidTotal`); a viewer without `payments:read` simply sees no notice.
- Tests: see Step 1.

**Interfaces:**
- Produces `invoiceAndPay(db: DB, input: { patientId: string; appointmentId?: string | null; linkToVisit?: boolean; lines: EstimateLineInput[]; sources?: LegacyPaymentSource[]; coverage: 'exact' | 'up_to_total'; description?: string | null; paymentDate?: Date; transactionId?: string | null; sendNotification?: boolean }, userId: string): Promise<{ invoice: typeof invoices.$inferSelect; payments: LegacyPaymentResult['payments']; paymentGroupId: string | null }>` (types: `estimate-service.ts:35-44`, `payment-service.ts:486-517`). Steps, all on the caller's `tx` — **the helper is always called with a transaction handle, never the pool** (nested calls become savepoints): (1) with `appointmentId`: lock the visit `FOR UPDATE` (as `appointment-checkin.ts:89-93`), refuse cancelled / no-show, throw `VisitAlreadyInvoicedError` if a non-void invoice has `invoices.appointmentId` = it; (2) `createEstimateDraft(tx, { patientId, lines, note: null })` — pass `patientId`, **not** `appointmentId` (that branch deletes the visit's draft estimates and stamps `estimate_ready`, `estimate-service.ts:93-108,286-292`); `note: null` keeps internal text off `invoices.description`; it prices variant, tooth class, quantity, surcharge, discount, tax and the stepped tariff exactly as estimates do; (3) `linkToVisit`: set `invoices.appointmentId` and `appointments.estimateStatus = 'invoiced'`; (4) `issueInvoice(tx, id, userId, { entryDate: now })` (`invoice-service.ts:139`); (5) with `sources`: `exact` = the sum must equal `invoice.total`, else `PaymentInputError("The services come to GHS 100.00 (tax included); the payment methods add up to GHS 90.00")`; `up_to_total` allows a part payment and refuses an overpayment; then `recordLegacyPayment(tx, { patientId, sources, invoiceId, appointmentId, description, treatments: the invoice lines as { treatmentId: serviceId, name: description, amount: lineTotal }, … }, userId)`; (6) re-read the invoice. `EstimateValidationError` wording ("an estimate needs…") is mapped to payment wording. `payments.treatments` stays: written once, on the group's first payment, because the Payments page label and revenue-by-treatment read it (`analytics.ts:116-139`).
- Produces `visitInvoiceLinesSchema` (zod: `serviceId` uuid, `quantity > 0`, `variantName`, `toothClassId` uuid, `specialistId` uuid|null — the place Task 8.3 fills, surcharge/discount `{ type, value >= 0, reason? }`). A **negative** surcharge value is refused (it would act as a discount with no eligibility gate, `invoice-service.ts:524-527`).
- Produces `POST /api/worklist/:id/invoice` — body `{ lines, sources?: [{ method, amount, externalReference? }], description?, sendSms? }`; access: `denyUnless(c, user.id, { apps: ['portal'], anyOf: [[MODULES.PAYMENTS, ACTIONS.CREATE]] })` **and** a second `denyUnless` for `[MODULES.APPOINTMENTS, ACTIONS.UPDATE]` (both needed; reception has both, the doctor only the second). One transaction: lock the visit row; 409 `VISIT_NOT_BILLABLE` unless `checked_in` / `in_chair` (Task 8.8 widens the guard to `completed`, with its own test); 409 `ESTIMATE_PENDING` if `estimateStatus` is `awaiting_estimate` / `estimate_ready` or a draft is linked; 409 `VISIT_ALREADY_INVOICED` (with the number) if a non-void invoice is linked; else `invoiceAndPay({ linkToVisit: true, coverage: 'up_to_total' })`. Double click: the row lock makes the second request wait, then it finds the first invoice and gets 409; the sheet also uses `useSubmitGuard`. Answer `{ invoiceId, invoiceNumber, total, status, paymentIds, paymentGroupId, smsError? }`.
- Produces on each worklist visit `visitPaidTotal: number | null` (**`null`, and the sum not even read, for a caller without `payments:read` — a doctor — as decided in the 8.1a review, 2026-11-11: the lists follow the permission of `GET /:id/paid-total`, never 0**; pesewas: SUM of the integer `payments.amount` of posted incoming **non-wallet** rows whose `appointmentId` is the visit, cast to number — money received; `visitPaidTotalOf`) so the row says "GH₵100 paid at check-in" and the sheet can warn before invoicing Consultation twice. `loadVisits` ranking, by what can still be done: (1) the newest issued or partly paid invoice (→ "View invoice / Collect Payment"); (2) else a draft — the doctor's estimate **or the remainder a split confirm leaves behind** (`worklist.ts:726-743` inserts a new draft on the same visit; → "View estimate / Confirm & pay"); (3) else the newest paid invoice (the visit leaves the lens, :97). `void` and `written_off` invoices are ignored. The lens chooses its buttons from the **chosen invoice's own status**, not only from the visit's `estimateStatus`; **a draft never reaches "Collect Payment"**, and a visit with an issued part and a remaining draft offers the draft once the issued part is paid.
- Consumes: nothing from an earlier task. **Task 8.3 later** passes the visit's doctor through this helper (`appointments.doctorId` is `doctors.id`; lines want `specialists.id`).

**The rules (what the tests pin):**
- After this task a check-in payment is: a `payments` row `posted`, `incoming`, `appointmentId` = the visit, `allocatedAmount` = amount, `unallocatedAmount` 0, one `payment_allocations` row to a `paid` `one_time` invoice (`appointmentId` null, `description` null), a `paymentGroupId` only for several methods; journal DR 1200 AR / CR revenue at issue, then DR cash / CR 1200; **no** wallet movement, nothing on 2200.
- The reception lens shows **Create invoice** when `v.type !== 'estimate' && !v.estimateInvoiceId && (v.status === 'checked_in' || v.status === 'in_chair') && v.estimateStatus !== 'awaiting_estimate'`; a visit that already has an invoice shows "View invoice / Collect Payment" (existing block :186-203; a visit whose invoice is paid leaves the lens, :97 — unchanged). "Collect Payment" opens `ReceivePaymentDialog patientId invoiceId` **without** `appointmentId` (that prop suppresses the receipt, `receive-payment-dialog.tsx:460`). Inline errors use `text-destructive-text`; money through `formatCurrency` / `centsToInput` (`money-formatting-guard.test.ts`).
- The walk-in's payment step offers "Pay invoice INV-… (GH₵X due)" and "Payment plan"; **never** the One-time card for a visit that already has an invoice (it would issue a second invoice and leave the first open). With no visit the server cannot tell a new service from an old invoice, so the one-time sheet shows a soft notice when the chosen patient has outstanding invoices (ledger `outstandingInvoices`, `routes/patients.ts:652-665`).
- **Undoing a mistaken check-in payment** (walked through by the survey): (a) Cancel Visit / Cancel appointment changes the status only — the payment stays posted, the invoice paid, the income booked; both cancel dialogs now say it when `visitPaidTotal > 0`: "GH₵100 was paid for this visit. Cancelling does not return it: reverse the payment in Payments & Ledger, or ask an administrator for a refund." (b) Payments & Ledger → Reverse payment (reception may, `payments:update`) puts the invoice back to `issued`, so the ledger reads "Outstanding GH₵100" until an **administrator** voids it (Refunds & Reversals → Credit notes & voids → Void; `payments:delete`); the reverse dialog's confirmation text says so. The owner's authority policy (inventory F8) is **not** changed; an optional "reverse and cancel the invoice" is left for the owner (register).

- [ ] **Step 1: Write the failing tests** (model in brackets)
  - **Helper**, DB-backed, `withRollback` [`admin-v1-walk-in.test.ts`; `makeService`, journal helpers] `backend/tests/integration/visit-invoice.test.ts`: **"paid in full → invoice paid, payment unallocatedAmount 0, one allocation, no wallet row"** · **"books DR 1200 / CR revenue at issue, then DR cash / CR 1200; nothing on 2200"** · **"two methods → one group, allocation in order, treatments on the first payment only"** · **"150.00 + 10% − 5.00 = 160.00 equals previewServiceLine"** · **"a stepped line (100 + 2 × 60) = 220"** · **"a wallet source of 100 pays a 100 invoice; a wallet amount over the total is refused with nothing recorded"** · **"short or over methods → the sentence with the total, nothing recorded"** · **"an unknown payment method (D23) rolls the invoice back"** · **"an inactive or non-discount-eligible service → a sentence"** · **"invoices.description is null"** · **"a visit already invoiced → VisitAlreadyInvoicedError"** · **"a cancelled visit is refused"** · **"issue-only and up_to_total leave issued / partially_paid"** · **"a negative surcharge is refused"** · **"a taxed line (15%): invoice.total includes the tax and the exact-total sentence says so"** · a route test **"GET /api/services returns taxRatePct: stacked taxes summed, the blended rate for 'standard', 0 for exempt"** (model the services route tests) · **"two invoices issued in parallel get different numbers"** (the advisory lock) — **not** in `withRollback` (one transaction: an advisory transaction lock is re-entrant there, so it would pass with no lock at all); use `withCommittedFixtures` as `tests/integration/concurrency.test.ts:1-10` does; and **"a manual invoice takes its number inside its transaction"** (`routes/invoices.ts:801-802`).
  - **Routes**, DB-backed with committed fixtures (local DB only; patients named `IT …` are swept by `sweepLeakedFixtures`, but the `services` / `treatment_types` rows a test creates are not: delete them in `afterAll`; `residue-check.cjs` reads 0) [`appointment-check-in.test.ts`, `payments-split.test.ts`, `worklist-confirm-split.test.ts`]: **"check-in with lines → a paid invoice and an allocated payment, invoices.appointmentId null, the response names the invoice"** · **"a double click → one invoice and one payment"** · **"if queueing the doctor note fails there is no invoice either (journal count unchanged)"** · **"check-in without lines → 400 CHECKIN_PAYMENT_NEEDS_SERVICES"** · **"POST /api/payments with lines + sources → an invoice and a group; a mismatch, or a refused second method, → 400 and zero invoices and zero journal entries kept"** · **"lines together with invoiceId → 400"** · `payment-receipt.test.ts`: **"a lines-shape receipt has one invoiceNumber, items = the invoice's lines, balance 0, unallocatedAmount 0"**; `worklist-visit-invoice.test.ts` (new): **"issues, links and stamps the visit invoiced"** · **"pay now → paid and allocated"** · **"pay later → issued, no payment"** · **"Promise.all of two requests → one invoice"** · **"a linked draft → 409 ESTIMATE_PENDING and the draft survives"** · **"a booked or cancelled visit → 409 VISIT_NOT_BILLABLE"** · **"no payments:create → 403"** · **"specialistId reaches invoice_lines"** · **"GET /reception returns the linked invoice and ranks it: the draft only while estimate_ready, issued-unpaid over paid, a split-off draft never chosen after a confirm"** · **"visitPaidTotal sums the visit's posted incoming non-wallet payments"** · **"GET /:id/paid-total returns the same figure; 403 without payments:read"**. `postPayment` **"refuses a draft invoice"**.
  - **Walk-in** [`admin-v1-walk-in.test.ts`]: **"the walk-in invoice carries appointmentId and the visit reads invoiced"** · **"paying it by draft + post leaves it paid and the wallet 0"**.
  - **Change** the pins: `appointment-check-in.test.ts` — every test that sends `payment: PAY` (`PAY` at :141, about 14 cases, e.g. 'records the payment against the visit, checks the patient in and queues the doctor note', 'sends the receipt SMS when asked, and a failed SMS never undoes the check-in', 'a payment method nobody has set up is refused, and the check-in rolls back', 'if queueing the doctor note fails, there is no payment, no check-in and no ledger entry', 'two simultaneous requests (a double-click) take exactly one payment', 'a receptionist cannot check in a visit from a previous day') needs `lines` and a catalogue service fixture priced 15000; the comment at :291-292 ("unallocated cash is stored as credit") becomes false; its `recordLegacyPayment` mock (:41-57) still works if the helper imports from `./payment-service`. `payment-receipt.test.ts` > 'a one-time payment that paid no invoice' > 'lists the items it recorded, without inventing an invoice' stays true for lines-less bodies and old rows — retitle "legacy" and fix its header (:1-10). `routes/payments.test.ts` mocks `payment-service` wholesale (:32-40): add a mock for the new module. Portal `one-time-payment-service-lines.test.tsx` (header :6-9 "nothing on the server re-prices" turns false) and `one-time-payment-check-in.test.tsx` use `objectContaining` / `toMatchObject` and survive an added `lines`.
  - **Portal** (jsdom, DB-free): `toEstimateLineInput` cases in `service-lines-editor.test.ts` (the `create-estimate-sheet.test.tsx` tests 'sends the quantity, variant, surcharge and discount a doctor set, in pesewas' must pass **unedited**); `one-time-payment-service-lines.test.tsx` / `one-time-payment-check-in.test.tsx`: **"the sheet sends lines in both modes"** · **"a standard-rated line previews exactly the server's invoice total (one shared set of constants in this test and in `visit-invoice.test.ts`)"** · **"check-in pays a taxed line"** · **"Create invoice defaults to the tax-inclusive total"**; a new `reception-lens.test.tsx` (Task 8.8 extends it) [model `doctor-lens-view-plan.test.tsx`]: **"Create invoice shows by the rule and not otherwise"** · **"Collect Payment opens a Receive Payment probe with invoiceId"** · **"the badge reads for partially_paid"** · **"after a split confirm and payment of the issued part the lens offers the remainder as Confirm & pay"** · **"a void invoice is ignored by the ranking"**; `add-walk-in-payment-link.test.tsx` (its `createWalkIn` mock gains `invoiceNumber`): **"the sheet is handed the invoice"**; a new `accept-payment-sheet-invoice.test.tsx` [model `accept-payment-sheet-check-in.test.tsx`]: **"with an invoice the first card opens the Receive Payment stub with invoiceId and patientId; One-time is never rendered; Plan still is"**; the cancel dialogs: **"say the fee was paid when visitPaidTotal > 0"**; `receive-payment-dialog.test.tsx`: **"a draft invoice is not offered"**.
- [ ] **Step 2: Run and see the right ones fail** — backend DB-free: `cd backend && node scripts/dev-local.mjs vitest run tests/routes/payments.test.ts`; DB-backed, **one file at a time** (`visit-invoice`, `appointment-check-in`, `payments-split`, `payment-receipt`, `worklist-visit-invoice`, `admin-v1-walk-in`), `residue-check.cjs` after each; portal: `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/service-lines-editor.test.ts tests/unit/one-time-payment-service-lines.test.tsx tests/unit/one-time-payment-check-in.test.tsx tests/unit/reception-lens.test.tsx tests/unit/add-walk-in-payment-link.test.tsx tests/unit/accept-payment-sheet-invoice.test.tsx tests/unit/receive-payment-dialog.test.tsx tests/unit/create-estimate-sheet.test.tsx`. Expected: the new cases FAIL (helper missing, 404 route, no button, wallet credit instead of an invoice).
- [ ] **Step 3: Implement**, in this order: the `generateInvoiceNumber` lock and the `postPayment` draft refusal; `visit-invoice.ts`; the check-in; `POST /api/payments` with `lines`; the new route and `loadVisits`; the walk-in link; then the portal (mapper, one-time sheet, lens, chooser, walk-in, cancel notice).
- [ ] **Step 4: Run the Step 2 commands again.** Expected: all PASS, and the changed pins above flipped on purpose.
- [ ] **Step 5: Gates** — `pnpm --filter backend typecheck` · `pnpm --filter portal typecheck` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts` (the new portal action's path must match the route exactly; the check-in and payments bodies grew).
- [ ] **Step 6: Breakage check:** (a) pay without allocating (`unallocatedAmount` > 0 again); (b) skip the visit-row lock; (c) drop the `VisitAlreadyInvoicedError` check; (d) let `exact` accept a short total; (e) pass `appointmentId` into `createEstimateDraft` (it would delete the visit's drafts); (f) remove the advisory lock; (g) show the One-time card when an invoice is given; (h) remove the `postPayment` draft refusal; (i) rank a draft above an unpaid issued invoice; (j) let `visitPaidTotal` count a wallet-method payment; (k) drop the outer `db.transaction` of `POST /api/payments`; (l) drop `taxRatePct` from the list. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — CLAUDE.md "Payments, receipts and pricing (Step 10)" bullets 1–2: a one-time payment with `lines` is an invoice + an allocated payment; the receipt fallback (`buildTreatmentFallbackAllocation`, kept) is for old rows; the new route; `lib/openapi-spec.ts`; comments `receipt-allocations.ts:1-15`, `routes/payments.ts:481-483,549-566`, `payment-service.ts:519-540`, DFA §8.15/§8.16 F91 and `part23-screen-inventory.md` OBS-2; the register's *Fix* column (P2-15, -27, -30); one ledger line.

**Review Focus:** (1) two quick clicks on Record Payment or Create invoice make one invoice and one payment; (2) a failed payment method leaves no invoice behind; (3) a check-in invoice never hides the visit from a later estimate; (4) the receipt of an old no-invoice payment still prints; (5) the server total (tax included) and the sheet's preview agree for the clinic's services — **not determined by the survey** which live services are standard-rated: a new service defaults to `exempt` (`operations.ts:683`), so check the clinic's rows in the re-check.

---

### Task 8.2: Patient credit — one figure, so a deposit can be refunded

Fixes **P2-41**. Evidence: `fix8-survey-A.md`. **Register corrected (incomplete):** the refund list is not the only
reader of the dead figure — `GET /api/payments/patient/:patientId/credit` (`routes/payments.ts:972-993`) reads it too,
so even a listed patient would show "Available patient credit GH₵0" with the amount box and the button disabled
(`refund-dialog.tsx:61-66,150,222`; `invoice-composer.tsx:137-142`). **Decided:** the wallet (`patient_wallets.creditBalance`,
rows in `wallet_transactions`) is the one credit figure — it is what the ledger's Wallet card, Receive Payment's "wallet
credit available", `postRefund`'s own check and `lib/reconciliation.ts` (GL 2200 against SUM(wallets)) already use.
`patient_balances.deposit_balance` (no caller of `applyDelta` ever passes `deposit`, `lib/patient-ar-service.ts:28-53`)
stays in the table and in `recomputeFromLedger` (the old image may read it) but **nothing reads it any more**.
`payments.unallocated_amount` is history, not live credit: why it stayed 150 for a patient whose wallet says 50 — a
Receive Payment "Wallet credit" source is a NEW `wallet`-method payment whose post only calls `debitWallet`
(`payment-service.ts:396-406`); nothing lowers the payments that created the credit (only `applyCreditToInvoice` does,
:778-785, and the portal does not use it). **No migration, no backfill.**

**Files:**
- Modify `backend/src/lib/payment-service.ts`: `getPatientsWithCredit` (:1233-1247) selects from `patientWallets` joined to `patients`, `gt(patientWallets.creditBalance, 0)`, ordered by it; keep the key `depositBalance` (`PatientWithCredit`, `payments-v2.ts:80-86`; route `routes/payments.ts:178-193`; screen `refunds.tsx:84-86`). `applyCreditToInvoice` (:678-798) stops ignoring `debitWallet(...).success` (:790-798): a short wallet used to still post DR 2200 / CR 1200 and the GL drifted — it now rejects and changes nothing. `postRefund` (:939-1058) refuses a method of `wallet` or `insurance` and any method nobody has set up (a "refund by wallet" would post DR 2200 / CR 2200), each with a sentence.
- Modify `backend/src/lib/ledger-service.ts`: new read-only `getWalletBalance(db: DB, patientId: string): Promise<number>` (`getOrCreateWallet` writes, so it cannot serve a GET). `routes/payments.ts:972-993` answers `depositBalance` from it; `arBalance` still from `patient_balances`.
- Modify `backend/src/routes/invoices.ts:591-625` (the FIFO `POST /api/invoices/:id/apply-credit`): cap `remaining` at the wallet and filter `direction = 'incoming'` (a posted refund row has `unallocatedAmount = amount`, `payment-service.ts:988`, and would be picked up).
- Modify `backend/src/routes/patients.ts:701-728` (`completedPayments`: the ledger's transaction list ignores `direction`, so a posted refund shows as "+GH₵ payment"; show an outgoing payment as a refund, minus; the `ledgerEntries` feed at :786-849 is Task 8.6's to delete, so leave it alone) and :711 → `portals/.../patient-ledger-tab.tsx:883-887` (the per-payment note "→ Credit: GH₵X" is relabelled "Added to wallet GH₵X": history, not what is left).
- Modify `portals/src/features/payments/components/refund-dialog.tsx:155` (`excludeMethods={['wallet', 'insurance']}`, the pattern of `wallet-topup-dialog.tsx:192`; Task 8.11 later swaps it for `purpose: 'cash_methods'`).
- Comments only: `backend/src/routes/patients.ts:191-195`, `lib/patient-ar-service.ts:1-14` (they call the dead column the deposit figure).
- Tests: see Step 1.

**Interfaces:**
- Produces `getWalletBalance(db, patientId): Promise<number>` (pesewas). `PatientWithCredit.depositBalance` is now the wallet balance (same key, same type).
- The deposit refund end to end (walked by reading, **not** in the first pass): after the two reads nothing else blocks it. Permission `payments:create` (`routes/payments.ts:942`), which reception holds (`bundles.config.ts:203-209`); the page needs only `payments` (`route-access.ts:63`). Cash leaves with no second approver and no required reason (notes optional, default 'Refund'); the audit middleware logs it (`app.ts:353`). **Owner policy unchanged** (inventory F8: keep as it is; written into the guide).

- [ ] **Step 1: Write the failing tests** (DB-backed `withRollback`; models `patients-with-credit.test.ts`, `patient-balance-consolidation.test.ts`; the route tests over `paymentsApp` modelled on `payments-split.test.ts`)
  - **Change** `backend/tests/integration/patients-with-credit.test.ts` > 'returns only patients with a positive deposit balance, with a numeric balance': it seeds `patientBalances` (:30,43) — rewrite it to seed `patientWallets`.
  - Add: **"a wallet of 25050 with no patient_balances row is listed"** · **"deposit_balance > 0 with a wallet of 0 is not listed"** · **"one scenario — cash deposit, a wallet-method payment of 40, a refund of the rest: the list, GET /credit and the ledger walletBalance agree at each step"** · **"applyCreditToInvoice on a payment with stale unallocated_amount rejects and leaves GL 2200 unchanged"** · **"the FIFO apply-credit route caps at the wallet and ignores outgoing rows"** · **"postRefund refuses wallet, insurance and an unknown method with a sentence and records nothing"** · **"a posted refund appears in the ledger transactions as a refund, not a payment"**. `backend/tests/routes/payments.test.ts` (401 / 403 only) is unaffected.
  - Portal jsdom: `refund-dialog.test.tsx`: **"Available patient credit shows the wallet figure and enables the button"** · **"the method list has no Wallet credit and no Insurance"**.
- [ ] **Step 2: Run and see the right ones fail** — one DB-backed file at a time: `cd backend && node scripts/dev-local.mjs vitest run tests/integration/patients-with-credit.test.ts` (then `residue-check.cjs`); then the payments route test; `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/refund-dialog.test.tsx`. Expected: the new cases FAIL (empty list, GH₵0, a drifted GL).
- [ ] **Step 3: Implement** the Files above, smallest first: `getWalletBalance` and the two reads; the `applyCreditToInvoice` and FIFO guards; `postRefund` refusals; the ledger list; the dialog.
- [ ] **Step 4: Run the Step 2 commands again.** Expected: all PASS.
- [ ] **Step 5: Gates** — typecheck `backend`, `portal` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts`.
- [ ] **Step 6: Breakage check:** (a) read `patientBalances` again in `getPatientsWithCredit`; (b) read it again in `/credit`; (c) let `applyCreditToInvoice` ignore a failed debit; (d) remove the FIFO cap; (e) let `postRefund` accept `wallet`. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — CLAUDE.md "Payments, receipts and pricing": one line — refunds and the credit list read the wallet (`patient_wallets`), never `patient_balances.deposit_balance`; the register's *Fix* column (P2-41); the walk-again list item W1 now has a path; one ledger line.

**Review Focus:** (1) a patient with wallet credit and no `patient_balances` row is refundable, and a refund leaves GL 2200, the wallet and the list equal; (2) the refund screen offers no method that moves no money (wallet, insurance); (3) the old `deposit_balance` rows cause no reading anywhere.

**Seen, not fixed (register):** `routes/wallet.ts:38-105` writes wallet credit with no journal entry (no screen calls it); reversing an old payment whose credit was already spent clamps the wallet debit but reverses the whole GL entry (inferred from `payment-service.ts:1111-1160`, not run); `reversePayment` never puts a wallet-method payment's money back into the wallet (`:1147-1160`) — the statement's invariant breaks in that scenario.

---

### Task 8.3: The visit's doctor on every line — consultation and X-ray earn nothing — the lab switch pays on the margin

Fixes **P2-16, P2-46** (owner answer 4). Evidence: `fix8-survey-B.md`. **Register corrected:** (a) P2-16 — the
payment-plan route "does it right" only because its editor auto-picks a doctor when the service has **exactly one** link
(`plan-line-items-editor.tsx:224-237`) and computes the rate in the browser (`commission-rate.ts:10-16`); the server
trusts it (`payment-plan-service.ts:302-303`). The per-link `no_commission` cannot carry the owner's rule: a doctor with
no link gets `commission_rate NULL` and the engine pays the 40% default (Mr Dan would earn 40% of every consultation).
(b) P2-46 has **two** defects: `resolveLabCommission` (`lab-case-billing.ts:49-71`) looks the specialist up by
`specialists.userId = <value>` but the case form sends a `doctors.id` (`lab-case-form-dialog.tsx:550-554`), so it never
matches — **no lab commission accrues even with the switch ON**; and if it did match the rate would be taken on the whole
`lineAfterDiscount` (`commission-service.ts:98`): GHS 900 charge, GHS 400 cost, 40% → 360, not 200.
**Decided (owner answer 4 + survey recommendations; the owner may overrule):**
- The **server** decides the doctor: the browser sends `specialistId` only to override (omitted = the visit's doctor,
  `null` = no doctor). The visit's doctor is `appointments.doctorId` (`doctors.id`, which has EITHER `specialistId` OR
  `userId`) mapped to `specialists.id`; a standalone estimate (no appointment) takes the author's specialist, else none.
  `resolveSpecialistIdForDoctor` does **not** exist yet (the opposite direction does, `doctor-identity.ts:68-85`).
- A service that earns nothing — category `xray` or `lab`, or `services.earnsCommission = false` — keeps the doctor on
  the line with **rate 0** (the engine skips `rawRate <= 0`, `commission-service.ts:95`; the doctor stays for
  revenue-by-provider, `financial-analytics.ts:692-709`). Otherwise the `service_doctors` link: `noCommission` → 0, link
  rate → it, no link → NULL (the engine pays the doctor's default live; **never snapshot the default** — the line column
  is `integer`, the default `numeric(5,2)`). Do **not** also set `providerId`: revenue-by-provider sums both lists and a
  line with both counts twice.
- **Consultation:** nothing in the code identifies it (no tag, constant or treatment type), so the migration applies a **cheap default**: `UPDATE services SET "earnsCommission" = false WHERE lower(btrim(name)) = 'consultation'` — the walk's Consultation service is caught; the administrator can switch it back in Services, and a differently named consultation service ("Initial consultation") is switched off by hand. Without that default every check-in Consultation invoice (Task 8.1) would accrue the doctor's 40% until someone remembered the switch (`commission-service.ts:88-91`; a new service defaults to on). It stays a go-live and a re-check item (walk-again W22: read `specialist_commissions` after a consultation line is billed; Task 9 Step 0 adds the switch to chapter 1). X-ray and lab services are set off by the migration and by the code rule.
- The **lab switch stays OFF** (owner). If it is ever turned on it pays on the **margin**: a nullable
  `invoice_lines.commission_base` (pesewas) — exact, unlike an effective rate (40 × 500/900 = 22.22…% cannot live in the
  integer column: 22 → GHS 198.00, GHS 2.00 short; `numeric(5,2)` → 199.98).
- Accrual is **at issue**, posting DR 5110 / CR 2100 inside the invoice's own journal entry (`invoice-service.ts:292-310`)
  with a `specialist_commissions` row (`accrued`, payable 0); each payment makes `commissionAmount × paid/total` payable
  (`commission-service.ts:206-216`). So "20 walk-ins" is 20 journal entries each carrying a 5110/2100 pair: the expense is
  recognised at issue — the **accountant's sign-off** is a go-live item (plan OQ-6b, "Not code").

**Files:**
- Create `backend/migrations/0240_services_earns_commission.sql` + journal: `ALTER TABLE services ADD COLUMN IF NOT EXISTS "earnsCommission" boolean NOT NULL DEFAULT true;` then `UPDATE services SET "earnsCommission" = false WHERE (category IN ('xray','lab') OR lower(btrim(name)) = 'consultation') AND "earnsCommission";` (every other service keeps earning exactly as today; the old image ignores the column). Create `backend/migrations/0241_invoice_line_commission_base.sql` + journal: `ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS commission_base integer;` (NULL = the whole line = today; no backfill). Drizzle: `schema/operations.ts` beside :680 and `schema/invoice-lines.ts` beside :66 (else `schema-drift-check.ts` fails in CI). **Apply gate:** once this file, its `_journal.json` entry and the Drizzle edit are written, the implementer stops and reports; the controller tells the owner, copies out the rows a data migration will touch (0240's `UPDATE`), applies it (`cd backend && node scripts/dev-local.mjs node migrate.mjs`) and only then lets this task's DB-backed tests run (Rules, "Migrations and the walk database"). Until then only DB-free tests (SQL text, journal, pure functions) run, and they fail for the stated reason.
- Modify `backend/src/lib/doctor-identity.ts`: add `resolveSpecialistIdForDoctor(db: DB, doctorId: string): Promise<string | null>` (`doctors.specialistId`, else the specialist whose `userId` = `doctors.userId`) and `resolveSpecialistIdForUser(db: DB, userId: string): Promise<string | null>`.
- Create `backend/src/lib/line-commission.ts`: `NO_COMMISSION_CATEGORIES = ['xray', 'lab']` and `resolveLineCommission(tx: DB, a: { service: { id: string; category: string; earnsCommission: boolean }; chosenSpecialistId: string | null | undefined; visitSpecialistId: string | null }): Promise<{ specialistId: string | null; commissionRate: number | null }>` (rule above; an unknown `chosenSpecialistId` is refused with a sentence — today a bad id surfaces as an FK error).
- Modify `backend/src/lib/estimate-service.ts` (:220-229, :259 → the helper; `createEstimateDraft` gains `visitSpecialistId?: string | null`, resolved once before the loop from `appt.doctorId` at :93-98, and `invoiceAndPay` (Task 8.1) passes it from the visit's `doctors.id`) and `backend/src/lib/walk-in-service.ts` (:255-267, :270, :292 → the helper; `visitSpecialistId` from `input.appointment.doctorId`, :96-98). `walk-in-service` keeps its own pricing loop (it duplicates `createEstimateDraft`'s and has no surcharge, :212-295): **patch that one place** — `resolveLineCommission` replaces the inline block — and do **not** route it through `createEstimateDraft` in this round (`estimate-service.ts:31` imports `ADA_GROUP_REVENUE_CODE` from `walk-in-service.ts`, so that would be a circular import until the constant moves, and the two use different error wording, `walk-in-service.ts:125,298` vs `estimate-service.ts:84,265`).
- Modify `backend/src/lib/commission-service.ts:98` (`computeAccrualsForInvoice`): `gross = Money.from(min(commissionBase, lineAfterDiscount))` when `commission_base` is set, and the stored `grossAmount` is the base; `recomputeForInvoice` is untouched.
- Modify `backend/src/lib/lab-case-billing.ts`: `resolveLabCommission` (:49-71) takes the value as a `doctors.id` through `resolveSpecialistIdForDoctor`, falling back to a `specialists.id` (older rows; **not determined** whether existing `lab_cases.assignedDoctorId` rows hold `doctors.id` or `specialists.id`, so accept both) and leaves the rate NULL so the engine reads the default; `createInternalLabInvoice` / `createExternalLabInvoice` (:80-162, :173-250) get a `labCost` argument (callers `routes/labs.ts:957-977` pass `caseRow.labCost`) and write `commissionBase = max(0, patientCharge − labCost)` when a commission resolves.
- Modify `backend/src/routes/worklist.ts` confirm (:656-868): optional `lineDoctors: Record<lineId, string | null>` applied to `draft.id`'s lines through the helper before `issueInvoice` (:753); an unknown doctor, or a line that belongs to no draft of this visit → 400 sentence; a key naming a line left out of this confirm (the split-off remainder) is ignored. Modify `backend/src/routes/services.ts`: POST (:914-941, :964-997), PATCH `updateServiceSchema` (:1023-1060) **and** `CHANGE_REQUEST_FIELDS` (:1079-1106 — the approve step :1224-1226 silently drops fields not listed). `backend/src/lib/openapi-spec.ts:635-667` (confirm body) and :2268-2303 (services body).
- Portal: `shared/components/service-lines-editor.tsx` (`ServiceLine` :28-45, props :176-181): opt-in `doctors?: { specialistId: string; name: string }[]` and line field `specialistId?: string | null`; the select shows only when `doctors` is given (markup of `plan-line-items-editor.tsx:502-526`; **send no rate, the server decides**). The doctor's estimate sheet passes nothing; the **Create invoice** sheet of Task 8.1 passes the directory. `activity/components/confirm-estimate-sheet.tsx:253-270`: a per-line doctor select (names from `listSpecialistDirectory`, `lib/actions/specialists.ts:68`, `payments:read`), sending `lineDoctors` for changed lines only (`lib/actions/worklist.ts:119-131`, key present only when non-empty). The walk-in (`add-walk-in-sheet.tsx`) has its own line list: a compact select (doctors already loaded by `useAppointmentPickers`; rows carry `specialistId`, `routes/doctors.ts:109-114`), `specialistId` sent only on change. Services form `features/services/pages/index.tsx`: `ServiceRow` (:81-113), payload (:317-338), a switch beside :571-582 **"Pays doctor commission"** (off and disabled for X-ray and Lab; the wording guard `commission-wording-guard.test.ts` forbids "don't earn commission" / "does not receive commission"), label in `CHANGE_FIELD_LABELS` (:154-181).
- Tests: see Step 1.

**Interfaces:** Produces `resolveSpecialistIdForDoctor`, `resolveSpecialistIdForUser`, `resolveLineCommission`, `NO_COMMISSION_CATEGORIES`, `services.earnsCommission`, `invoice_lines.commission_base`, `lineDoctors` on the confirm body. Consumes Task 8.1's `invoiceAndPay` (it already carries `specialistId` in `visitInvoiceLinesSchema`). **Order:** after Task 8.1; Task 8.4 edits the same Services-form hunk (X-ray type) — land this first.

- [ ] **Step 1: Write the failing tests** (model in brackets)
  - DB-free [`commission-service.test.ts` fakeDb]: **"resolveSpecialistIdForDoctor — specialist-sourced → its specialist, user-sourced → that user's specialist, neither → null"** · **"resolveLineCommission — omitted chosen = the visit's doctor, rate null"** · **"null chosen = no doctor"** · **"link rate 25 → 25"** · **"a noCommission link → 0"** · **"earnsCommission=false keeps the doctor, rate 0"** · **"category xray with earnsCommission=true → 0"** · **"an unknown chosen id is refused with a sentence"**; engine: **"base 50_000 on a 90_000 line at 40% accrues 20_000 with gross 50_000"** · **"a base above the line is held to the line"** · **"base 0 earns nothing"** · **"a null base is unchanged"**. Optional guard [`no-raw-sqlstate-checks.test.ts` style]: **"only line-commission.ts reads serviceDoctors to set a line rate"**.
  - DB-backed, `withPostingRollback` [`admin-v1-walk-in.test.ts`; give its `makeService` an `earnsCommission` option]: **"a walk-in line with no specialistId accrues the visit doctor's default at issue (20000 × 10% = 2000 on 5110/2100)"** · **"a Consultation (earnsCommission=false) line accrues nothing for a doctor with no link"** · **"an explicit null removes the doctor"** · **"20 walk-ins: Σ specialist_commissions = 10% of the lines, balances accrued = same, payable 0; paying one in full makes only that one payable"**. Estimate [`service-stepped-pricing.test.ts`]: **"an appointment estimate's lines carry the appointment doctor's specialist"** · **"a standalone estimate carries the author's specialist or none"**. Route, committed fixtures [`worklist-confirm-split.test.ts`]: **"confirm with lineDoctors changes or removes the doctor before issue and accrues for the new one"** · **"lineDoctors naming a line of another visit or no line → 400; naming a line left out of this confirm is ignored"** · **"split at confirm moves the lines with their doctor"** · **"changing a line's doctor never changes the price or the invoice total"** · **"a payment plan made from an estimate accrues once (at issue), not twice"** · **"migration 0240 switches off xray, lab and a service named exactly 'Consultation' (any case, trimmed) and leaves every other service on"** (a SQL-text test, then a DB-backed check after the apply). Services [`services-stepped-routes.test.ts`]: **"admin POST / PATCH stores earnsCommission; a non-admin edit becomes a change request and approval applies it"**. Lab [`admin-v1-xray-charge.test.ts` helpers; insert `clinicSettings` `{ key: 'lab_commission_enabled', value: true }`]: **"case cost 40000 / charge 90000, doctor assigned by doctors.id → one commission row of 20000"** · **"switch off → none"** · **"assignedDoctorId given as a specialists.id also resolves"**. Plus Task 8.1's `visit-invoice.test.ts`: **"a Create-invoice line with no specialistId accrues for the visit's doctor; a Consultation line does not"**.
  - Portal jsdom [`confirm-estimate-sheet-lines.test.tsx`; `service-doctors-section.test.tsx` for the Services form — no test of `ServiceFormDialog` exists]: **"changing one line's doctor sends lineDoctors for that line only"** · **"the commission switch is off and disabled for X-ray and Lab; the payload carries earnsCommission"**. **Pins that stay green only because `specialistId` is omitted unless overridden:** `create-estimate-sheet.test.tsx` 'sends the quantity, variant, surcharge and discount a doctor set, in pesewas' and 'sends the tooth class chosen, and a discount amount in pesewas' (exact line objects); `payment-sms-actions.test.ts` 'asks for the text when told to, with the payments' pins the confirm body exactly (add `lineDoctors` only when given). **Fixtures to watch:** every DB test that issues an estimate or walk-in for a doctor/author with a specialist row and a non-zero default rate now also posts 5110/2100 (still balanced) — `admin-v1-walk-in` (its `makeSpecialist` defaults to 10%), and check `estimates-clinical-access`, `treatment-plan-quoted-prices`, `admin-v1-analytics-gl`.
- [ ] **Step 2: Run and see the right ones fail** — `cd backend && node scripts/dev-local.mjs vitest run tests/unit/commission-service.test.ts tests/unit/migration-locks.test.ts`; DB-backed one file at a time (`admin-v1-walk-in`, `service-stepped-pricing`, `worklist-confirm-split`, `services-stepped-routes`, `admin-v1-xray-charge`, `visit-invoice`), `residue-check.cjs` after each; `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/confirm-estimate-sheet-lines.test.tsx tests/unit/service-doctors-section.test.tsx tests/unit/create-estimate-sheet.test.tsx tests/unit/payment-sms-actions.test.ts tests/unit/commission-wording-guard.test.ts`. Expected: new cases FAIL for the right reason (helper missing, no accrual).
- [ ] **Step 3: Implement**, backend first (migrations → identity → helper → engine → estimate/walk-in/invoice/lab → routes), then the portal.
- [ ] **Step 4: Run the Step 2 commands again.** Expected: all PASS; the "watch" fixtures re-run and still balanced.
- [ ] **Step 5: Gates** — typecheck `backend`, `portal` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts` (confirm body, services body, new field on the services list).
- [ ] **Step 6: Breakage check:** (a) ignore `earnsCommission`; (b) drop the xray/lab category rule; (c) default a missing `chosenSpecialistId` to none; (d) pay a base-less lab line on the whole charge; (e) look the lab doctor up by `userId` again; (f) set `providerId` as well as `specialistId`. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — CLAUDE.md "Backend conventions": `resolveLineCommission` is the one rule for a line's doctor and rate (estimates, walk-ins, reception-made invoices; the plan route and manual lines still take a client-sent doctor and rate — a later task can make the plan route call it); `services.earnsCommission`; `invoice_lines.commission_base`; the lab switch sentence in `lab-vendors-tab.tsx:200-204` now true; `lab-case-billing.ts:36-41`; chapter 1's Services text (Task 9 Step 0: the new switch, Consultation off); `project-docs/staff-guide/01-admin-setup.md` lines 372 and 543-548; the register's *Fix* column (P2-16, P2-46); one ledger line.

**Review Focus:** (1) a payment plan made from an estimate reuses the estimate's lines (`payment-plan-service.ts:269-271`) and now accrues once — never twice (issue and plan); (2) line splitting at confirm moves lines **with their doctor** (`worklist.ts:745-749`); (3) a user-sourced `doctors` row with no specialist resolves to no doctor — silently no commission, said in the re-check; (4) changing a line's doctor never changes the price; (5) the X-ray auto-charge and the lab invoice lines carry no commission for X-ray / lab services.

**Seen, not fixed (register):** the external-lab case fills `referringDoctorId` with a `doctors.id` but `invoices.billToSpecialistId` is an FK to `specialists.id` (`migrations/0078:23`), so the external invoice insert likely fails inside the swallowed try/catch (`labs.ts:980-983`); the plan route trusts browser-sent rates; manual invoice lines still take a client-sent `specialistId`/`commissionRate` (`routes/invoices.ts:400-425`); editing `patientCharge` on a saved lab case does not re-price its issued invoice.

---

### Task 8.4: An X-ray is charged, and a lab case starts at the clinic's price

Fixes **P2-13, P2-12, P2-14, P2-19**. Evidence: `fix8-survey-B.md`. **Register corrected:** none that changes the fix.
**Decided:** an X-ray earns no commission (Task 8.3's category rule covers X-ray services sold through estimates and
walk-ins; `chargeInternal` carries no doctor, `xray-charge-service.ts:263-279`). The vendor offering's **"Price to
patient"** (`lab_services.clinicPrice`, `vendor-detail.tsx:463-474`) is the **one** place a lab price lives: a Services
entry in category Lab is read by **no** lab-case code (`services.labServiceId` is read only by `GET /api/services/lookup`,
which no screen calls) — it is only a pickable catalogue line. **To stop the same X-ray being billed twice**
(an X-ray service added to an estimate **and** the auto-charge on save — the header note of `xray-charge-service.ts:28-34`),
a service of category `xray` that is linked to an X-ray type is **not offered** in the estimate, walk-in and one-time
service pickers ("charged when the X-ray is saved"). Express tier: the form keeps `clinicPrice × units` whatever tier is
picked while the cost rises, so the margin shrinks or turns negative — **pass the extra express cost through**
(`clinicPrice + (expressCost − regularCost)` per unit, inside the shared function; the survey's option A).

**Files:**
- Modify `portals/src/features/services/pages/index.tsx` (**after Task 8.3**, same hunk): for category X-ray an "X-ray type" select from `GET /api/xrays/types` (`queryKeys.xrays.types()`, enabled only for xray); `xrayTypeId` in the payload (null otherwise, like `labBaseServiceId` :337) — the backend already accepts it (POST `services.ts:928,978`, PATCH :1029, change requests :1084).
- Modify `backend/src/lib/xray-charge-service.ts:96-125` (`resolveXrayPrice` gets `ORDER BY createdAt, id`, what `getXrayDailySummary` uses at :431; `XrayChargeResult` gains optional `invoiceNumber`, in scope at `chargeInternal` :242) and `backend/src/routes/services.ts` (POST, admin PATCH and approve answer **409** with a sentence when another active xray service already uses the type; a soft-deleted service is already out — delete sets `isActive=false`, :1381; restore, `POST /:id/restore` :1443, gets the same refusal; "active" means `isActive` and approved — a pending change request does not count; with no unique index two administrators can still race, and the `ORDER BY` keeps the price deterministic).
- Create `portals/src/features/xrays/utils/charge-message.ts` — `xrayChargeMessage(charge: XrayCharge | null, o: { typeChosen: boolean }): { tone: 'success' | 'warning'; text: string }` using `formatCurrency` (the money-formatting guard bans `.toFixed(2)`). `POST /api/xrays` already answers `charge` = `{ charged, kind: 'invoice'|'direct'|'skipped', invoiceId?, amount? (pesewas), reason?: 'skipped'|'zero_amount'|'no_price'|'no_revenue_account'|'closed_period' }`, or `null` if the charge threw (`routes/xrays.ts:233-246`); the screens drop it. Modify `add-xray-sheet.tsx:102-109` and `xrays-tab.tsx:81,124-125` to capture `charge` from the raw response and toast it; one shared predicate `isBillableByHand(service: { category: string; xrayTypeId?: string | null }): boolean` (`!(category === 'xray' && xrayTypeId)`, beside `getServices` in `portals/src/lib/actions/services.ts`) drops linked X-ray services from the editor's catalogue loader (estimates, one-time payments, Create invoice) **and** from the walk-in sheet's own list (`add-walk-in-sheet.tsx:18,95,130-140,195-196`, which has its own `getServices({ activeOnly: true })` + `addService`). The server does not forbid it (API users).
- Modify `portals/src/features/xrays/components/add-xray-sheet.tsx:33,155,255-259` (P2-12: type doctors as `{ id; user?: { name?: string | null } | null; name?: string | null }`, show `d.user?.name ?? d.name ?? 'Unknown doctor'`, drop `|| doctorId` — store nothing rather than an id; `/api/doctors` rows carry the name in `user.name`, `routes/doctors.ts:109-114`; the doctor is stored as a text line in the notes, no column).
- Modify (P2-14) `add-xray-sheet.tsx:108` and `xrays-tab.tsx:82,85`: `invalidates: [queryKeys.xrays.all]` (prefix of list, types, patient, today-count — the "X-RAYS TODAY" query is keyed `['xrays','today-count',date]`, `xrays/pages/index.tsx:124-139`, and only the list was refetched); `xrays/pages/index.tsx:273-285` and `detail.tsx:187,212` show the date only, plus "Added h:mm a" from `uploadedAt` (the sheet sends `capturedAt` as local midnight, `add-xray-sheet.tsx:151`, hence "12:00 AM"; works for old rows, no data change).
- Modify (P2-19) `backend/src/routes/labs.ts:428-443` (`GET /api/labs/service-catalog` builds each offering without `clinicPrice`; add `clinicPrice: vs.clinicPrice ?? null` — the frontend type already has it, `labs/types.ts:88`, and the form reads it, `lab-case-form-dialog.tsx:236-250`); create `packages/utils/src/lab-pricing.ts` — `defaultPatientCharge(a: { clinicPricePerUnit: number | null; unitCount: number; labCost: number; expressExtraPerUnit?: number }): number` (pesewas; `clinicPrice × units` + the express extra, else the lab cost) used by the form's effect and by `labs.ts:906` (`patientCharge = Number(body.patientCharge ?? labCost)` → the helper; **internal cases only** — an external case's charge stays the lab cost, schema comment `operations.ts:296-298`); fix the copy that says otherwise: `labs/pages/index.tsx:30-31` and "Defaults to lab cost" at `lab-case-form-dialog.tsx:737-739`. The Services form for category Lab (`features/services/pages/index.tsx:447-450`) keeps its `amount` (it prices the service when it is added to an estimate or a payment) and gains the hint under it: "Used when this service is added to an estimate or a payment. A lab case uses the price set on the vendor's page."
- Tests: see Step 1.

**Interfaces:** Produces `xrayChargeMessage`, `defaultPatientCharge`, `services.xrayTypeId` writable from the screen. Consumes Task 8.3's Services-form changes.

- [ ] **Step 1: Write the failing tests** (model in brackets)
  - DB-backed route [`services-stepped-routes.test.ts`]: **"POST / PATCH store xrayTypeId"** · **"linking a type already used by another active xray service answers 409"** · **"approve applies xrayTypeId"** · **"restoring a second service for a used type answers 409"**. DB-backed [`admin-v1-xray-charge.test.ts`, all existing cases stay green]: **"with two linked services resolveXrayPrice picks the oldest"** · **"autoChargeXray returns invoiceNumber"**. Route [mock rbac, mount `labsApp`; model `services-stepped-routes.test.ts`]: **"service-catalog returns clinicPrice for an offering that has one and null otherwise"**; **"POST /cases with no patientCharge on an internal case defaults to clinicPrice × units"**.
  - Pure: `portals/tests/unit/xray-charge-message.test.ts`: **"a charged invoice names the amount and the invoice"** · **"no_price with a type says an administrator must price it"** · **"no_price without a type says to choose a type"** · **"closed_period warns"** · **"null warns"**. `packages/utils/src/lab-pricing.test.ts` [`first-name.test.ts`]: **"clinic price × units"** · **"falls back to the lab cost"** · **"the express extra is added per unit"**.
  - Portal jsdom [`service-doctors-section.test.tsx`; `lab-case-link-refresh.test.tsx` mocks `@/lib/api-client`; `add-walk-in-payment-link.test.tsx` has the Radix select polyfills]: **"the X-ray type select appears only for category X-ray and the payload carries xrayTypeId"** · **"AddXraySheet shows 'Charged GH₵40.00' / 'Nothing was charged' after save"** · **"Taken by lists 'Dr. Mensah' from user.name; choosing it saves 'Doctor: Dr. Mensah', never an id"** · `XraysListPage`: **"after the sheet saves, the today-count query is requested again"** · **"a row captured at midnight shows its date and the upload time, not 12:00 AM"** · `LabCaseFormDialog`: **"an offering with clinicPrice 90000 and cost 40000 fills Patient charge 900.00; with none it fills the cost"** · **"express tier adds the extra cost"** · **"the Services form shows the lab-price hint for category Lab only"** · the service pickers: **"an X-ray service linked to a type is not offered in an estimate, in the walk-in list or in Create invoice"** (one case each).
- [ ] **Step 2: Run and see the right ones fail** — DB-backed, one at a time (`services-stepped-routes`, `admin-v1-xray-charge`) with `residue-check.cjs`; `cd backend && node scripts/dev-local.mjs vitest run tests/routes/labs-service-catalog.test.ts`; `cd packages/utils && pnpm exec vitest run src/lab-pricing.test.ts`; `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/xray-charge-message.test.ts tests/unit/service-doctors-section.test.tsx tests/unit/add-xray-sheet.test.tsx tests/unit/xrays-list-page.test.tsx tests/unit/lab-case-link-refresh.test.tsx`. Expected: new cases FAIL for the right reason.
- [ ] **Step 3: Implement**, smallest first: `clinicPrice` and `defaultPatientCharge`; the doctor names; the invalidation and the date; `resolveXrayPrice` + the 409; the Services-form type select; the message and the picker filter.
- [ ] **Step 4: Run the Step 2 commands again.** Expected: all PASS.
- [ ] **Step 5: Gates** — typecheck `@denel/utils`, `backend`, `portal` · `pnpm exec biome check` · `pnpm audit:contracts` (the catalogue and services bodies changed) · the money-formatting guard.
- [ ] **Step 6: Breakage check:** (a) drop `clinicPrice` from the offering; (b) remove the `ORDER BY`; (c) allow a second service for one type; (d) invalidate only the list; (e) offer a linked X-ray service in the estimate picker. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — `labs.ts:5-6` header and :773-775 are Task 8.7's; here: `portals/src/features/labs/pages/index.tsx:30-31`; the register's *Fix* column (P2-12, -13, -14, -19); chapter 1 (Task 9 Step 0): "an X-ray service needs its X-ray type"; one ledger line.

**Review Focus:** (1) the double-billing guard — an X-ray saved for a patient whose estimate already lists the same X-ray; (2) an old lab case keeps its charge (nothing re-prices a saved case or its issued invoice); (3) two services for one type is refused with a sentence, not an FK error.

**Seen, not fixed (register):** the kiosk X-ray capture inserts directly and is never billed (`routes/kiosk.ts:1187-1244`); an X-ray uploaded as External books DR cash although no cash is taken (`xray-charge-service.ts:188-197`).

---

### Task 8.5: Receipt dates, and the daily report counts only money that came in

Fixes **P2-05, P2-35**. Evidence: `fix8-survey-C1.md`. **Register corrected:** (a) P2-05 — a **reprint** does not carry the
reprint's date (the dialog path uses `createdAt`, `routes/payments.ts:516`); only the **immediate print** uses browser
"now" (`receipt.ts:617`). The second "Date:" on the estimate-confirm receipt is not an appointment date:
`confirm-estimate-sheet.tsx:222` passes `appointmentDate: new Date()` (now). (b) P2-35 — the date box **does** start at
today in the code (`daily-report-form.tsx:84`, `localDateISO()`); the zeros come from `paymentsQuery.data ?? []` with no
loading or error state, so the cards say "No payments recorded" (`:132-133`, `:534-540`) — *why it looked empty in the
walk is not determined*; and a failed payments load lets the form submit zeros. (c) **A real blocker found on the way:**
`POST /api/reports` appears unable to accept the portal's real payload — `balances` is an **array**
(`daily-report-form.tsx:390-396`, `report-detail-content.tsx:117`, `reports/lib/db/schema.ts:339`) but the schema is
`z.record(...)` (`routes/reports.ts:66`) and zod 4.3.6 refuses arrays; and `restockedItems[].inventoryId: null` fails
`.optional()` (`:49` vs `daily-report-form.tsx:69-71`). Backend tests send `{}`. *Read from the zod source, not run*: Step 1
proves it first. If it is real, the daily report **cannot be submitted at all today**.
**Decided:** the payment's own moment is `payments.createdAt` (`db/schema/billing.ts:149`, `timestamp` NOT NULL; JSON gives
ISO-8601 UTC; `postedAt` differs by milliseconds; `paymentDate` is a `date` the cashier may back-date and is **not**
printed). Money documents write dates with the project helper `formatDateTime` (`@denel/utils`, en-GB, `Africa/Accra`,
"10 Nov 2026, 18:05", 24-hour — the survey's option A; keep the key `generatedAt`, rename nothing). **"Money received" has
seven definitions in the code today** (daily-report form = every row by local `createdAt` day, digest = incoming any status,
`dashboard.ts:86-93` and `financials.ts:76-82,189` = posted any direction or method, `period-report-service.ts:234-242` =
incoming + posted by `paymentDay`, patient app = incoming + posted, SMS group); **none excludes wallet-method rows.** The
one definition, now: **incoming AND posted AND `method <> 'wallet'` AND the payment day** (`paymentDay`, which matches the
GL day in `glDayReconciliation`, `routes/reports.ts:201-212`; Accra is UTC). A **patient refund paid out of the till** (a deposit refund, Task 8.2) is subtracted from the **expected till balance**, not from "money received": the form's per-method check is Σ balances = `totalPayments − refundsTotal − totalExpenses`. A wallet-method payment is a transfer from credit already counted when it was received.

**Files:**
- Modify `backend/src/routes/payments.ts:268,409-411,516` (`.toLocaleString()` → `.toISOString()` for `generatedAt` and `appointmentDate`; an older frontend still parses ISO).
- Modify `portals/src/shared/utils/receipt-display.ts`: add `formatReceiptDate(value: string | null | undefined): string` = `formatDateTime(value)` (from `@/lib/utils`; unparseable text is returned unchanged so markup stays escaped; null/empty = `formatDateTime(new Date())`); delete both local copies (`receipt.ts:58-65`, `receipt-view-dialog.tsx:104-111`) and import it. `receipt.ts:588-620`: keep `res.data.generatedAt` and use it (fallback `new Date().toISOString()` for no `paymentId` or a failed fetch — the payment was just made); `receipt.ts:561-570` and `columns.tsx:261-270` pass `appointmentDate` as ISO; `columns.tsx:285` → `new Date(payment.createdAt).toISOString()`; the second row is labelled **"Appointment:"** (`receipt.ts:319-322`, `receipt-view-dialog.tsx:302`) through `formatReceiptDate`; delete `appointmentDate: new Date()` at `confirm-estimate-sheet.tsx:222`. The balance slip (`receipt.ts:711`) keeps a correct "now" (a slip is a now-document). **Conflict zone with Task 8.1** at the two call sites (`one-time-payment-sheet.tsx:353`, `confirm-estimate-sheet.tsx:215`): re-read them first.
- Create `backend/src/lib/received-payments.ts`: `paymentDay` (moved from `period-report-service.ts:234`), `receivedOn(from: string, to: string): SQL` (the definition above), pure twin `isMoneyIn(p: { direction: string; method: string }): boolean` (the statement uses it, Task 8.6).
- Modify `backend/src/lib/digest.ts:111-132` ("Payments received" uses `receivedOn(day, day)`; the "Payment reversals" block :138-153 stays) and adopt the one definition in the other money-received readers. Each needs a small conversion (their windows are `Date`s on `createdAt` — `dashboard.ts:75` — or `utcDayRange` — `financials.ts` — while `receivedOn(from, to)` takes ISO clinic days on the payment day), so it is a few lines each, not one: `lib/period-report-service.ts:234-242` (import instead of its private copy), `routes/dashboard.ts:86-93` (admin "Total Revenue" counts outgoing and wallet rows) **and :205-214 (the receptionist's "Today's Payments": every posted row incl. wallet and refunds — Task 8.10 starts showing it to her)**, `routes/analytics.ts:142-155` (monthly revenue = all posted rows) and `routes/financials.ts:76-82,189`. **Deliberately left** (read in the re-check, W21): `routes/financial-analytics.ts:621,1076` and `routes/clinic-ledger.ts:57`. If a test pins the old number for a wallet-method or outgoing payment, change it on purpose and say so in the ledger.
- Modify `backend/src/routes/reports.ts`: new `GET /daily-payments?date=YYYY-MM-DD` (`isIsoDate`; gate `reports:create` **or** `reports:read` — the doctor role holds `reports:read` through the analytics bundle and deliberately no payments access, `routes/estimates.ts:1-9`) returning `{ totalPayments: number, paymentCount: number, refundsTotal: number, refundCount: number, payments: Array<{ id: string; patientName: string | null; methodLabel: string; amount: number; at: string }>, paymentsHidden: boolean }` (pesewas; `refundsTotal` = posted outgoing `partyType='patient'` payments of the day). **The rows only for a caller with `payments:read`** (patient names, methods and amounts sit behind it, `routes/payments.ts:106-111`; the existing `daily-expense-total` returns an aggregate only because reception lacks `expenses:read`); without it `payments` is `[]`, `paymentsHidden` is true and the totals are still returned. In `POST /` set `totalPayments` from the same query after the insert (as :498 does for expenses — today the server stores the client's figure untouched, :352) and **re-check** that the typed balances add up to `totalPayments − refundsTotal −` the server's expenses: a payment recorded between load and submit → **409** "A payment was recorded while you were filling the report. Reload the figures." Make the schema accept the portal's real payload (an array of `{ method, amount }` for `balances`; `inventoryId: null`) and export `createDailyReportSchema` (`reports.ts:59`). Create `loadPaymentMethodLabels(db: DB): Promise<Map<string, string>>` in `lib/channel-accounts.ts` next to `unknownPaymentMethods` (`displayName ?? name`, fallback title-case of the slug): it serves `methodLabel` here and Task 8.6's statement.
- Modify `portals/src/features/reports/components/daily-report-form.tsx` (:132-138, :270-276, :303: the endpoint instead of `getPayments()` — which is `GET /api/payments`, the first 100 rows, newest first, no filter — and the browser-local day; show "-" and disable Submit while the figure is unread; the per-method check becomes `sum(typed balances) == totalPayments − refundsTotal − totalExpenses`, :389-418, with "Refunds paid out" shown as its own line; the report-detail page is gated `reports:read` and, without rows, says the list is not available to the viewer) and `report-detail-content.tsx:77-94,216-243` (the same endpoint; it re-lists the day from live payments under the frozen total). `lib/openapi-spec.ts` (the new route). **Task 8.7 owns the lab-expense gate in the same two files** (form: `labReady` query and mutation :195-218, gate in `handleSubmit` :337-344, UI :676-716, button :814; server: gate `reports.ts:169-183,315-326`). Mine: form :84, :132-138, :270-312, :503-542; server near :352 / :498 and the new route after :283. `handleSubmit` and `POST /` are shared — this task lands first.
- Tests: see Step 1.

**Interfaces:** Produces `formatReceiptDate`, `receivedOn`, `isMoneyIn`, `paymentDay`, `GET /api/reports/daily-payments`. Consumes nothing; **creates** the payment-method label loader (`loadPaymentMethodLabels`, `lib/channel-accounts.ts`) that Task 8.6 reuses; Task 8.6 consumes `isMoneyIn`.

- [ ] **Step 1: Write the failing tests**
  - **First, prove the blocker (DB-free):** `backend/tests/unit/reports-create-schema.test.ts` — parse the portal's real payload (balances array; `restockedItems: [{ inventoryId: null, … }]`) with the create schema (`createDailyReportSchema`, `reports.ts:59` — export it): **"accepts the payload the daily report form really sends"** (expected RED if the survey is right). Then DB-backed, committed fixtures, local only, delete the far-future report in `afterAll` (`sweepLeakedFixtures` sweeps only `IT …` patients) [`payment-receipt.test.ts` for the mounted route with `lib/rbac` mocked] `reports-create.test.ts`: **"POST /api/reports for a far-future day with the portal's real payload is accepted and totalPayments is the server's figure, not a forged one"** · **"typed balances that do not add up to the server total − refunds − expenses → 409 with the reload sentence"**.
  - Pure `portals/tests/unit/receipt-display.test.ts`: **`formatReceiptDate('2026-11-10T18:05:00Z')` = `10 Nov 2026, 18:05`** · **"day 3 and day 13 print as dates, never swapped or raw"** · **"markup comes back unchanged"** · **"null = now (fake timers)"**. `receipt-print.test.ts` (stand-in window): **"generatePaymentReceipt with generatedAt '2026-11-10T18:05:00.000Z' and the clock at 2027-01-01 prints 'Date: 10 Nov 2026, 18:05'"** · **"without a paymentId prints now"** · **"with no appointmentDate exactly one 'Date:'"**; keep 'text people typed > is printed as text, never as markup'. `receipt-slip.test.tsx`: **"header 'Date: 10 Nov 2026, 18:05'; with appointmentDate a row 'Appointment:'"**. A guard [copy `screen-text-guards.test.ts:190-199`]: **"receipt files build no generatedAt from toLocale…String"**. DB-backed `payment-receipt.test.ts`: **"generatedAt === row.createdAt.toISOString(), ISO-shaped, identical when fetched twice; the wallet receipt too; with makeAppointment (`_fixtures.ts:85`) appointmentDate is ISO"**.
  - DB-backed, `withRollback`, far-future day like `admin-v1-phase5.test.ts:450`: `received-payments.test.ts` — posted cash, posted mobile money, reversed mobile money, posted wallet, draft, outgoing refund, outgoing supplier payment, a back-dated `payment_date`: **"receivedOn counts only posted incoming non-wallet payments, the back-dated row on its payment_date"** · **"the digest block equals it"** · **"the dashboard revenue, the period report and financials exclude a wallet-method payment"** · **"the receptionist's Today's Payments and the monthly revenue exclude a refund and a wallet-method payment"**. DB-free [model `routes/petty-cash-balance.test.ts`] `reports-daily-payments.test.ts`: **401** · **403 without reports:create or reports:read** · **400 on a bad date** · **the shape** · **"without payments:read it returns totals and no rows (paymentsHidden)"** · **"refundsTotal counts only posted outgoing patient payments"** · **"a caller with reports:read and no payments access gets totals without rows"**. Acceptance for the walk's 10 Nov: **70000 pesewas, 5 rows** (cash 100, 120, 80, 300 and the walk-in 100); digest "Payments received" 5 / GHS 700.00; the reversals block still 1 / GHS 80.00. **After Task 8.1** the same day reads 80000 / 5 rows (the lab invoice is paid 400 in cash instead of wallet 100 + cash 300); the 50.00 top-up in Task 8.6's variant belongs to a later day (on the same day it would add one row and 5000).
  - Portal jsdom [`confirm-estimate-sheet-lines.test.tsx` + `_test-utils.tsx` `renderWithRouter`]: `daily-report-form.test.tsx` — **"the date starts at localDateISO()"** · **"the endpoint pending or failed shows '-' and Submit is disabled"** · **"with data it shows 700.00 and 5 cards"** · **"the balance check expects total − refunds paid out − expenses"**.
- [ ] **Step 2: Run and see the right ones fail** — `cd backend && node scripts/dev-local.mjs vitest run tests/unit/reports-create-schema.test.ts tests/routes/reports-daily-payments.test.ts`; DB-backed one at a time (`payment-receipt`, `received-payments`, `reports-create`) with `residue-check.cjs`; `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/receipt-display.test.ts tests/unit/receipt-print.test.ts tests/unit/receipt-slip.test.tsx tests/unit/screen-text-guards.test.ts tests/unit/daily-report-form.test.tsx`. Expected: the new cases FAIL (and `reports-create-schema` settles the blocker either way).
- [ ] **Step 3: Implement**, in the survey's order: P2-05 (independent, smallest) → `received-payments.ts` + the endpoint + the form + the schema → the other consumers.
- [ ] **Step 4: Run the Step 2 commands again** + the changed-on-purpose pins. Expected: all PASS.
- [ ] **Step 5: Gates** — typecheck `backend`, `portal` · `pnpm exec biome check` · `pnpm audit:contracts` (a new route, and the receipt payload's dates). Do **not** add `receipt.ts` to the UX-22 guard unless `formatDueDate` (:638-642) also leaves date-fns.
- [ ] **Step 6: Breakage check:** (a) re-introduce `toLocaleString` for `generatedAt`; (b) count a wallet-method payment; (c) count a reversed payment; (d) let the form submit while unread; (e) take `totalPayments` from the client again; (f) drop the `paymentDay` clause from `receivedOn`; (g) let `receivedOn` count outgoing rows; (h) forget the refunds in the till check. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — CLAUDE.md: the receipt bullet ("`generatedAt` and `appointmentDate` are ISO-8601; money documents write dates with `formatDateTime`") and a bullet for `lib/received-payments.ts` as the one definition of money received; the register's *Fix* column (P2-05, -35, flows 2.09, 2.13, 2.17, 2.18, 2.27, 2.28); the walk-again item W5; one ledger line. *Not determined:* the production backend's locale and zone (only the comment at `packages/utils/src/date.ts:108-110` says en-US; no `LANG`/`TZ` in the Dockerfile or `render.yaml`) — ISO strings make the receipt independent of it.

**Review Focus:** (1) a payment on the 3rd and on the 13th of a month prints the right date, in any browser language; (2) a back-dated payment counts on its `payment_date`; (3) the report cannot be submitted from a failed load; (4) the form's total, the digest, the detail page and the Payments page agree for the same day.

---

### Task 8.6: The patient's statement adds up, and the doctor's note stays internal

Fixes **P2-21, P2-22** (and two things in the same PDF: the patient app's header "1970-01-01 –" and its download
name `framada-statement.pdf`). Evidence: `fix8-survey-C1.md`. **Register confirmed:** all four statement defects, with
causes — (1) `status` / `reversedAt` are never read (`routes/patient-statements.ts:87-90,140-145`); (2)
`postPayment` writes a wallet row for the same event as the payment row (`creditWallet(…,'payment',payment.id)` for an
unallocated part, `debitWallet(…,'payment',payment.id)` for a wallet-method payment, `payment-service.ts:396-421`), and
`kindDirection` makes payment, wallet credit and wallet applied all "credit" (`:180-185`), which `statement-html.ts:104-106`
adds up — the walk's 980 was payment rows 780 (100+120+80+80+100+300, including the reversed 80 and the wallet-method 100)
plus "Wallet credit" 100 plus "Wallet applied" 100, against charges of 600; (3) ``p.description ?? `Payment - ${p.method}` ``
(`:143`) prints the slug because Receive Payment and the estimate confirm send no description; (4) `describeInvoice` returns
`inv.description` (`:128-137`) = the estimate note. **Also wrong, not in the register:** a refund (`payment-service.ts:982`)
and draft payments print as "Payment received"; credit notes are missing, so the PDF cannot reconcile for a patient who has one;
`payments.description` also holds reception's typed notes and `[Ledger Adjustment by …]` tags and must not be printed; a charge
is dated at creation, not at issue (`issuedAt`, `invoice-service.ts:319`).
**Decided:** a **net-position** statement — one line per money movement; positive = the patient owes; `effect` = signed
pesewas (the survey's model, below); the builder is a pure function in `lib/`; both PDFs (the clinic's Statements tab and the
patient app's) use it. P2-22 takes the survey's **option A**: a nullable `invoices.internal_note` column; the invoice
`description` stays null for an estimate-made invoice; a statement's text comes from the invoice **lines**, never from
`invoices.description` or `payments.description`. Service names are **not** stored in `description` (reception can untick lines
at confirm, `worklist.ts:703-751`, so a stored list would go stale).

**The model (`effect` = signed cents):**
- invoice: `invoices.amount`, not archived / draft / void, at `issuedAt ?? createdAt`: +amount; text = the distinct invoice LINE names ("Filling"; "Zirconia crown (Lab case LC-000001)"), the plan sentence for `plan_total`; `written_off` invoices stay **out** of the statement exactly as today (`patient-statements.ts:151-154`), and so do credit notes that reference them — a lone legacy write-off therefore prints nothing, as before.
- payment received: `direction='incoming'`, `method<>'wallet'`, status posted or reversed, at `createdAt`: −amount; text "<Method label>, PMT-…, for INV-…" (from `payment_allocations`) or "kept as credit on account".
- payment reversed: the same row with `status='reversed'`, at `reversedAt`: +amount, "Payment reversed, <method>, PMT-…" (no reason text).
- paid from account credit: `method='wallet'`: effect **0**, shown as a note ("GH₵100.00 of your credit applied to INV-…"), in no total — a transfer; the money counted when received.
- refund (`direction='outgoing'`, `partyType='patient'`, posted): +amount. Credit note (`credit_notes` posted): −amount at `postedAt` (use `cn.amount`; it settles amount plus proportional tax, `credit-note-service.ts:205-235` — exact for tax-exempt dental services), no reason text.
- wallet rows: only `sourceType='adjustment'` (`routes/wallet.ts:52`, no payment row exists) as "Credit added/removed by the clinic"; `payment`, `refund`, `credit_note` mirror other rows and `invoice_charge` is the same transfer as "paid from credit": never shown.
- totals: Opening (sum before the window), Charges, Payments received (gross), Payments reversed, Refunds, Credit notes, Closing = opening + window. Callout: **Amount due now** (the existing anchor, sum of open invoice balances, kept) and **Credit on account** = `patient_wallets.creditBalance`. Invariant for a window ending now: closing = amountDue − creditBalance, **for a patient with no `written_off` invoice** (a part-paid write-off keeps its payments on the statement while its charge and its `amountDue` are excluded, as today).
- method label: `payment_methods.displayName ?? name` (`billing.ts:437-441`; seeds `mobile_money` "Mobile Money", `card_pos` "Card / POS", `wallet` "Wallet credit" in `0213`, `0236`), fallback title-case of the slug.

**Acceptance (the walk's patient; statement 1–10 Nov generated before the top-up; times illustrative):** lines — Opening 0.00 · 17:40 Cash PMT-1 −100.00 (credit on account) · 17:50 INV-3 Filling +200.00 · 18:05 Cash −120.00 · 18:05 Mobile Money −80.00 · 18:15 Mobile Money reversed +80.00 · 18:16 Cash −80.00 · 18:30 INV-4 Zirconia crown +400.00 · 18:40 Cash −300.00 · 18:40 note "100.00 of your credit applied to INV-4" (effect 0). Running balance −100, +100, −20, −100, −20, −100, +300, 0. Totals: charges 600.00, received 680.00, reversed 80.00, closing 0.00, "No balance due", credit on account 0.00. With the 50.00 top-up (cash, unallocated): received 730.00, closing −50.00, credit on account 50.00. **After Task 8.1** (the check-in fee is an invoice + payment; the lab invoice paid 400 in cash): charges 700.00, received 780.00, reversed 80.00, closing 0.00 — the same rules, no code difference.

**Files:**
- Create `backend/src/lib/statement-lines.ts` — `buildStatementLines(src: StatementSource, window: { from: Date; to: Date }): { opening: number; entries: StatementEntry[]; totals: StatementTotals }` (pure, style of `lib/receipt-allocations.ts`; sums with `Money` from `@denel/utils`; uses `isMoneyIn` from Task 8.5's `lib/received-payments.ts`).
- Modify `backend/src/routes/patient-statements.ts`: `buildLedgerEntries` (:76-229) keeps its name and `{ entries, amountDue }` and adds `opening`, `totals`, `creditOnAccount`; it loads the extra rows (allocations, invoice-line names, credit notes, `payment_methods`, wallet) and calls the builder. Generate: `POST /patient/:id` (:276-396; the dialog sends `…T00:00:00` / `…T23:59:59.999`, `generate-statement-dialog.tsx:44-48,73-74`).
- Reuse the payment-method label loader that Task 8.5 created in `lib/channel-accounts.ts` (`loadPaymentMethodLabels`).
- Modify `backend/src/lib/statement-html.ts` (:77-243): `StatementEntry` gains `kind`, `reference`, `effect`; add a **Balance** column (CSS `td.bal` exists, :167), the totals block (:231-235) and the credit callout; drop the `direction` totals (:101-106). Both callers (`patient-portal.ts:705-720`) keep working. Patient app: `patient-portal.ts:700-726` uses window `new Date(0)`..now, so the header prints "1970-01-01 –" (:703, `statement-html.ts:193`) → "All activity to <date>"; the download name `framada-statement.pdf` (:724) → `denel-statement.pdf`.
- `backend/src/routes/patients.ts:786-849` builds the same defective feed; the portal reads only its type (`features/patients/types/ledger.ts:87`): delete the feed if a Grep finds no caller, else leave it and say so in the ledger.
- Migration `backend/migrations/0242_invoice_internal_note.sql` + journal: `ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "internal_note" text;` + `db/schema/billing.ts` (`invoices`, near :175) `internalNote: text('internal_note')`. Safe: nullable, no default, no rewrite, a no-op on re-run, the old image never selects it; `invoices` is not a Better Auth table (`unit/migration-locks.test.ts:432`) and the runner already sets a 15 s lock timeout. Between migrate and `up -d` the old image still writes notes into `description` (seconds). **Apply gate:** as in Task 8.3 — the implementer stops after the file, journal entry and Drizzle edit; the controller applies the migration to the walk database (owner told first) before this task's DB-backed tests run.
- Modify `backend/src/lib/estimate-service.ts:157` (`description: null, internalNote: note`); `backend/src/routes/estimates.ts:31-38,78-93` return `note`; draw it as "Note from the doctor" on `view-estimate-sheet.tsx` (it has the field in its type, :11, and does not draw it) and `confirm-estimate-sheet.tsx`; `routes/treatment-plans.ts:166` (the Estimates & Plans row title) falls back to `invoiceNumber` (check the list's null handling); `routes/patient-portal.ts:251-273` reads `db.query.invoices.findMany({ where … })` with **no `columns`** and returns the rows whole, so after migration 0242 the patient app would receive `internalNote` — the text P2-22 says must stay internal (the app draws only number / type / status / total, `PaymentsPage.tsx:363-403`, but it is sent). Give it an **explicit column list** (or `description`, `internalNote` and `treatments` all `false`) and Grep every other invoice read that reaches the patient app (`routes/patient-portal.ts`, `routes/app-payments.ts`; `patient-portal.ts:556` is a `findFirst` that is not returned). No backfill (a note cannot be told from other descriptions); the statement fix already protects old rows.
- Tests: see Step 1.

**Interfaces:** Consumes `isMoneyIn` (Task 8.5). Produces `buildStatementLines`, the label loader, `invoices.internal_note`, `note` on the estimate endpoints.

- [ ] **Step 1: Write the failing tests**
  - Pure, DB-free [`unit/receipt-allocations.test.ts`] `backend/tests/unit/statement-lines.test.ts`: **"the acceptance rows give the exact lines, effects, running balance and totals — both variants"** · **"a reversal gives two lines"** · **"a wallet-method payment has effect 0 and is in no total"** · **"wallet rows of payment / refund / credit_note / invoice_charge never appear; adjustment does"** · **"a draft payment is absent"** · **"a refund adds, a credit note subtracts"** · **"opening = the sum before the window"** · **"the method label comes from the lookup, with a fallback for an unknown slug"** · **"an invoice whose description is a note prints its lines"** · **"a payment's own description is never printed"**. `statement-html.test.ts`: **"has 'Mobile Money' not mobile_money, 'Payment reversed', Opening and Closing; not the note text; names escaped"**.
  - DB-backed, `withRollback` [`patient-balance-consolidation.test.ts` + `_fixtures.ts`] `patient-statement-reconciliation.test.ts`: replay the walk with the real services (`recordLegacyPayment`, `makeDraftInvoice` + `issueInvoice`, `createDraftPayment` + `postPayment`, `reversePayment`): **"closing = amountDue − wallet; totals as the acceptance"** and a second scenario **"a credit note over the cap (the excess becomes wallet credit), a deposit refund and a reversal: closing = amountDue − wallet"** (the credit-note line uses `cn.amount` while AR is credited amount plus proportional tax, `credit-note-service.ts:204-235,288` — exact for tax-exempt services, which is what the clinic sells; said in the test's comment). Committed fixtures, local only [model `patient-reminders-feed.test.ts`; `getSessionPatient` and `pdf-render` mocked] `patient-portal-statement.test.ts`: **"GET /api/patient-portal/statement answers 200 with the new totals in the HTML and a real period header"**; **"no `internalNote`, `internal_note` or `description` key in `/api/patient-portal/payments` or any other patient-app invoice payload"**.
  - P2-22: DB-backed `withRollback` [`service-stepped-pricing.test.ts`, `createEstimateDraft` direct]: **"note 'secret' gives description null and internal_note 'secret'"**; committed fixtures [`estimates-clinical-access.test.ts`]: **"GET /api/estimates/:id returns note"** — **change on purpose** the pinned key lists in `lists the patient's estimates, with no payment figures` (:284-286) and `views one estimate with its lines and no payment history` (:308-324) to include `note`. Portal jsdom: **"the estimate view and the confirm sheet draw 'Note from the doctor'"**; **"a null invoice title falls back to the invoice number"**.
  - Neither `buildLedgerEntries` nor `renderStatementHtml` is pinned by an existing test (the only hit is a comment about the `amountDue` formula in `patient-balance-consolidation.test.ts:5,27`, which stays true).
- [ ] **Step 2: Run and see the right ones fail** — `cd backend && node scripts/dev-local.mjs vitest run tests/unit/statement-lines.test.ts tests/unit/statement-html.test.ts`; DB-backed one at a time (`patient-statement-reconciliation`, `patient-portal-statement`, `service-stepped-pricing`, `estimates-clinical-access`) with `residue-check.cjs`; `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/view-estimate-sheet.test.tsx tests/unit/confirm-estimate-sheet-lines.test.tsx`. Expected: new cases FAIL for the right reason.
- [ ] **Step 3: Implement**, in the survey's order: the migration and the estimate service (P2-22); then `statement-lines.ts`, the loader, the route and the HTML (P2-21).
- [ ] **Step 4: Run the Step 2 commands again.** Expected: all PASS.
- [ ] **Step 5: Gates** — typecheck `backend`, `portal` · `pnpm exec biome check` · `pnpm audit:contracts` (estimate payload, patient-app payload).
- [ ] **Step 6: Breakage check:** (a) count a reversed payment as received; (b) count a wallet-method payment; (c) print `invoices.description`; (d) print `payments.description`; (e) drop the opening balance; (f) put `description` or `internalNote` back in a patient-app invoice payload. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — the register's *Fix* column (P2-21, -22, flow 2.18); chapter 2's Statements section is written from the fixed PDF (Task 9); one ledger line. Stored statements stay as generated; an administrator can delete the walk's (`patient-statements.ts:450-502`).

**Review Focus:** (1) a patient with a credit note, a refund and a reversal gets a statement whose closing equals amount due minus credit; (2) a window that ends before today still has the right opening balance; (3) no internal text (estimate note, payment notes, adjustment tags) reaches the PDF or the patient app; (4) `reversePayment` never puts a wallet-method payment's money back into the wallet (`payment-service.ts:1147-1160`), so that scenario breaks the invariant — **not this task's to repair** (written in the register).

---

### Task 8.7: The lab's cost is booked when the case is ordered

Fixes **P2-36** (owner answer 6: the lab cost is recorded **on order**, so no report waits for it). Evidence:
`fix8-survey-B.md`. **The biggest accounting change of the round — the accountant signs it off before go-live** (a new
liability account, "Not code"). **Register corrected:** a case "ordered today and not yet delivered" blocks the report
only once the patient has paid at least its cost (`checkExpenseThresholdForInvoices` stamps `expenseReadyAt` when the
invoice's `paidAmount >= labCost`) **or** after 14 days (`applyTwoWeekFallback`); it is not "any case ordered today".

**The mechanism today (verified, end to end):** ordering (`routes/labs.ts:829-1022`) creates the case and the patient invoice
(DR 1200 / CR 4170) and books nothing for the cost. `expenseReadyAt` is stamped by (a) `checkExpenseThresholdForInvoices`
(`lib/lab-case-billing.ts:263-295`), called from `postPayment` (`payment-service.ts:456-466`), and (b) `applyTwoWeekFallback`
(:305-331, `createdAt` + 14 d) lazily from `GET /cases` (`labs.ts:766-768`) and `GET /cases/expense-ready` (:785-791) and
nightly by the cron `lab-fallback-daily` (`lib/cron/registry.ts:54-61`). The gate: the list `GET /cases/expense-ready`
(`labs.ts:776-802`), the form block (`daily-report-form.tsx:337-344`, section :676-716) and the server 409
(`routes/reports.ts:171-183, 315-326`). Clearing: `POST /cases/:id/clear-expense` (`labs.ts:1194-1256`, `labs:update`, run by
whoever submits the report) inserts an `expenses` row {category `lab_work`, amount = body or `labCost`, status paid,
`createdById` = that user}, sets `externalExpenseId`, then `ensureExpensePosted` (`lib/expense-service.ts:97-147`) posts
DR 5210 Lab Fees (`migrations/0201_expense_category_gl_mapping.sql:72`) / CR the method's cash / MoMo / bank channel,
best-effort; that row also lands in the day's expense total (`reports.ts:243-283`).

**Decided (the survey's Option A; the owner may overrule — option B "book at payment and just remove the gate" contradicts
"on order"; option C "one suppliers row per vendor + AP bill" never lets the cash paid reach the day's expense total):**
accrue the cost **at order**: DR the account the `lab_work` category is mapped to (`resolveExpenseAccountId`,
`expense-service.ts:55-66`, falling back to **5210 Lab Fees**, so an admin re-mapping the category moves the accrual too) / CR a
**new non-control liability account 2150 Lab Fees Payable**. Not 2000 Accounts Payable: it is a control account that needs a
supplier party (`gl-service.ts:272-283`) and is reconciled to `supplier_balances` (`lib/reconciliation.ts:58-66`); lab vendors
are not suppliers. Paying the lab later is DR 2150 / CR cash. The report stops waiting: the gate, the payment-threshold check, the
14-day fallback and its cron job are removed; the section stays as a **non-blocking** "Lab bills to pay". A cost edited after
booking is **adjusted** (a delta entry), not frozen.

**Files:**
- Create `backend/migrations/0243_lab_cost_accrual.sql` + journal + `db/schema/operations.ts` (near :299-303): `lab_cases."costBookedAt" timestamp` and `"costBookedAmount" integer NOT NULL DEFAULT 0` (net accrued, pesewas); account `2150 Lab Fees Payable` (liability, Current, not control, credit; `ON CONFLICT (code) DO NOTHING`; pattern `0147_net_salaries_payable.sql:11-22`); widen `journal_entries_source_check` with `lab_case_cost` (pattern :43-70) and the union in `backend/src/lib/gl-service.ts:38-61`. Additive; the old image never writes the new source; no backfill — a case already cleared is skipped by code, the rest are booked when they are cleared or when their next edit books them (below). Not a table Better Auth reads. **Apply gate:** as in Task 8.3 — the implementer stops after the file, journal entry and Drizzle edit; the controller applies the migration (owner told first) before the DB-backed tests run.
- Modify `backend/src/lib/finance-accounts.ts:11-44`: `LAB_FEES_EXPENSE: '5210'`, `LAB_FEES_PAYABLE: '2150'`.
- Create `backend/src/lib/lab-cost-accrual.ts`: `bookLabCaseCost(db: DB, labCaseId: string, userId: string): Promise<{ posted: boolean; reason?: 'no_cost' | 'already_booked' | 'paid_directly' | 'closed_period' }>` (one transaction: DR expense / CR 2150 for `labCost`, stamp the two columns; skip when already booked, cost ≤ 0 or `externalExpenseId` is set); `adjustLabCaseCost(db: DB, labCaseId: string, userId: string)` (a delta entry with a fresh `sourceDocId`; an entry is unique per source id); `reverseLabCaseCost(db: DB, labCaseId: string, userId: string)` (the net amount back). **Guards:** adjust and reverse are **no-ops unless `costBookedAt IS NOT NULL`** (a case cleared the old way has `externalExpenseId` set and `costBookedAmount` 0 — an edit would otherwise post a delta equal to the full cost on a cost `clear-expense` already expensed: a double expense and a stranded 2150); reverse resets both columns (else "leaving `cancelled` books again" would skip as already booked); all three lock the case row `FOR UPDATE` (delta entries use fresh ids, so `gl-service.ts:83-97` cannot de-duplicate them). **A case that was never booked** (`costBookedAt IS NULL AND externalExpenseId IS NULL` — one that predates 0243, or whose order-time booking failed in its try/catch) **is booked in full by its next PATCH of units / `labCost` / status, or by clear-expense**, through `bookLabCaseCost`; adjust and reverse stay no-ops for it.
- Modify `backend/src/routes/labs.ts`: `POST /cases` after the insert (:947, try/catch like the invoice step — a failure books nothing and is booked later); `PATCH /cases/:id` (:1051-1063) when units / `labCost` change → adjust, and when the status becomes `cancelled` with nothing paid → reverse (already paid: leave, correct by hand; leaving `cancelled` books again); `DELETE /cases/:id` (:1258-1299) → reverse the accrual after the existing paid-expense reversal; `clear-expense` → book first if unbooked, stamp the expense `accountId` with 2150's id (`ensureExpensePosted` honours a stamped id, `expense-service.ts:110-116`) so it posts DR 2150 / CR cash, and post any difference to 5210 so 2150 clears. Returned, received, inserted, redo, delayed: no entry. `clear-expense` inserts straight into `expenses` with any `paymentMethod` (`labs.ts:1217-1231`) and `normalizeMethod` posts `wallet` / `insurance` to Cash (`expense-service.ts:44-52`): it refuses them with `payOutMethodRefusal(method: string): string | null` (new in `lib/expense-service.ts`; "An expense is paid by cash, bank transfer, card or mobile money."), which Task 8.11 reuses in the expense routes and the CSV import. Header and comments: `labs.ts:5-6`, :773-775.
- Remove the gate and the fallback: `daily-report-form.tsx:337-344`; `reports.ts:315-326` and `countUnclearedLabExpenses` (:169-183); the threshold call `payment-service.ts:456-466` (+ import :57); `applyTwoWeekFallback` and its calls (`labs.ts:768, 791`, `cron/jobs/lab-fallback.ts:31`), the cron entry (`registry.ts:57`) and the job file. Keep the `expenseReadyAt` column (the old image reads it) but stop writing it; update `portals/src/lib/actions/labs.ts:3-20`, `lab-case-billing.ts:1-18,252-261` (the header and the threshold comments), `lib/openapi-spec.ts:3498` (describes `expense-ready` as threshold / fallback cases), `operations.ts:299-303`.
- Modify the section `daily-report-form.tsx:676-716`: a non-blocking "Lab bills to pay" (no red; copy :689-692) fed by `GET /cases/expense-ready` re-filtered to `externalExpenseId IS NULL AND status <> 'cancelled' AND COALESCE("labCost","cost",0) > 0` (the path is kept: no openapi / contract-audit edits; no write on a GET). Meeting point with Task 8.5: both edit `handleSubmit` and `POST /` — 8.5 landed first.
- Tests: see Step 1.

**Interfaces:** Consumes `FINANCE_ACCOUNTS`, `resolveExpenseAccountId`, `ensureExpensePosted`, `postJournalEntry`; Task 8.5's `POST /` and the form. Produces the three accrual functions and account 2150.

- [ ] **Step 1: Write the failing tests** (DB-backed, `withPostingRollback`; model `admin-v1-xray-charge.test.ts` helpers; one file at a time)
  - `lab-cost-accrual.test.ts`: **"ordering a case with cost 40000 posts DR 5210 / CR 2150 40000 and stamps costBookedAt"** · **"booking twice posts once"** · **"raising the cost to 45000 posts a 5000 delta"** · **"cancelling an unpaid case nets 2150 to zero"** · **"cancelling a paid case leaves the books"** · **"clear-expense after booking posts DR 2150 / CR cash and nothing on 5210"** · **"clear-expense for another amount trues up to 5210"** · **"a legacy case with externalExpenseId is not booked"** · **"re-mapping the lab_work category moves the debit"** · **"a closed period books nothing and says so"**.
  - Route test [model `worklist-confirm-split.test.ts`]: **"POST /api/reports succeeds with a booked, unpaid lab case"**. Route tests for the wiring (new; model `worklist-confirm-split.test.ts`): **"POST /cases books the cost"** · **"PATCH units / labCost posts the delta (lowering the cost posts the reverse delta)"** · **"PATCH status cancelled on an unpaid case reverses"** · **"DELETE of a booked-and-cleared case nets 2150 and 5210 to zero"** · **"clear-expense refuses wallet and insurance with the pay-out sentence"** · **"adjust and reverse on a case cleared the old way (externalExpenseId set, costBookedAt null) post nothing"** · **"a case never booked (the order-time booking failed) is booked in full by its next edit"**. **Delete on purpose** `admin-v1-phase5.test.ts` > 'admin-v1 §10.4 — lab-expense gate › counts an uncleared expense-ready lab case, and stops counting once cleared' (:324-372; it imports `countUnclearedLabExpenses`, :53); `admin-v1-labs-gl.test.ts` > 'sums lab_work and lab-inventory expenses recorded that day' stays green (only `lab-summary.ts:27,43` special-cases `lab_work`); no test covers the threshold or the fallback.
  - Portal jsdom: **"submit is not blocked by listed lab bills"** · **"the section lists them without red and says what to do"**.
- [ ] **Step 2: Run and see the right ones fail** — `cd backend && node scripts/dev-local.mjs vitest run tests/integration/lab-cost-accrual.test.ts` (alone; `residue-check.cjs` after), then the reports route test; `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/daily-report-form.test.tsx`. Expected: FAIL (nothing booked; the gate still blocks).
- [ ] **Step 3: Implement**, in this order: migration and accounts; `lab-cost-accrual.ts`; the labs routes; remove the gate, the threshold and the fallback; the portal section.
- [ ] **Step 4: Run the Step 2 commands again** + `admin-v1-phase5.test.ts` (alone) and `admin-v1-labs-gl.test.ts`. Expected: all PASS.
- [ ] **Step 5: Gates** — typecheck `backend`, `portal` · `pnpm exec biome check` · `pnpm audit:contracts` · the schema-drift check (`backend/src/scripts/schema-drift-check.ts` fails in CI without the Drizzle edit) · `integration/migrations.test.ts` (journal against files).
- [ ] **Step 6: Breakage check:** (a) skip the order-time booking; (b) debit 5210 only; (c) let a cancelled paid case reverse; (d) keep the gate; (e) post `clear-expense` to 5210 twice. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — CLAUDE.md "Backend conventions": the lab cost is accrued at order (DR expense / CR 2150), paid later DR 2150 / CR cash, and never roll the image back below this release once accruals exist (the 0236 precedent); the register's *Fix* column (P2-36, flow 2.28); the walk-again item W14; the **"Not code"** list gains "the accountant signs off account 2150 and the order-time accrual"; one ledger line.

**Review Focus:** (1) a lab case ordered and cancelled the same day leaves 2150 at zero; (2) a lab bill paid in cash on the day it was ordered appears once in the expense total, not twice; (3) an old case with `externalExpenseId` set is never booked again; (4) the report submits with a case ordered today and not yet delivered; (5) the old image running between migrate and `up -d` meets a column and an account it never reads; (6) "recorded on order" is delivered as a **liability entry**, not an `expenses` row: the day's expense total shows the cost when the lab is paid, not when it is ordered (said to the owner at the hand-off).

**Seen, not fixed (register):** `daily-expense-total` counts non-paid expenses too (`reports.ts:269-279`); editing `patientCharge` on a saved lab case does not re-price its issued invoice.

---

### Task 8.8: The day's list, the booking rules and the visit's notes

Fixes **P2-04, P2-45, P2-24, P2-29, P2-07, P2-33**, plus two things the survey found on the way: the welcome
toast that says "sent" whatever happened (**E1**) and the walk-in that vanishes from Today's list the moment it
is recorded (**E2**: `upcoming-appointments-column.tsx:374-377` drops every arrived visit whose time has
passed — the same edit as P2-24). Evidence: `fix8-survey-C2.md`. **Register corrected:** none for this task.
**Decided (owner answer 9 and defaults):** completed visits stay on the day's list under **Done**; "Mark
completed" asks first and has **no undo** (the server already refuses reopening, `ALLOWED_STATUS_CHANGES.completed = []`);
a booking may be at most 5 minutes in the past (the form seeds "now"); "Send doctor email" is removed.

**Files:**
- Create `packages/utils/src/appointment-time.ts` (+ `appointment-time.test.ts`, export from `packages/utils/src/index.ts`).
- Create `packages/utils/src/appointment-type-label.ts` — move `humanizeTypeName` and `appointmentTypeLabel` out of `backend/src/lib/appointment-type-label.ts` unchanged (that file re-exports them; `backend/tests/unit/appointment-type-label.test.ts` stays green); add a copy of its tests next to the moved file.
- Modify `packages/utils/src/date.ts` (add `clinicStamp` next to `clinicDate`, :165-171).
- Modify `backend/src/lib/appointment-status.ts` (constants + `noShowTooEarly`).
- Modify `backend/src/routes/appointments.ts`: POST after :300 (before `checkDoctorAvailable` :307); PATCH after :455 (no-show) and after :499 (time moved).
- Modify `backend/src/routes/website-bookings.ts` after :301 (convert to appointment).
- Modify `backend/src/routes/appointment-workflow.ts`: `/transition` inside the transaction after :118; the no-show/cancel note at :159-163; pass `name: user.name` at :282-289.
- Create `backend/src/lib/visit-note.ts`; modify `backend/src/lib/appointment-checkin.ts` (`CheckInInput.user` gains `name?: string | null`, :57; the note at :183-186).
- Modify `backend/src/routes/worklist.ts` (:55-56 and :112, :343, :598) and the `POST /:id/invoice` guard that Task 8.1 adds (`completed` allowed).
- Modify `backend/src/routes/patients.ts` (:1070-1089, the welcome text).
- Modify `portals/src/features/appointments/components/add-appointment-sheet.tsx` (past-time check :181-203; remove :433-446, state :71 and :89, the 5th argument :219, the e-mail line :313-328) and `portals/src/lib/actions/appointments.ts:52-67` (drop the `sendDoctorEmail` parameter and body key).
- Modify `portals/src/features/appointments/appointment-actions.ts` (`actionsFor`); both callers pass the visit date (`appointment-detail-dialog.tsx:287`, `upcoming-appointments-column.tsx:690`).
- Modify `portals/src/features/appointments/components/appointment-detail-dialog.tsx` (Mark completed asks, :655-663 and `runTransition` :471-502, model the no-show dialog :1044-1089; title :709 and Type :923 use the label; the Google Calendar block :763-817 fetched and drawn only for `isAdmin`, :236-249).
- Modify `portals/src/features/appointments/components/upcoming-appointments-column.tsx` (:128, :365-379 filters; Done section; header).
- Modify `portals/src/features/activity/components/doctor-lens.tsx` (:120, :125-135) and `reception-lens.tsx` (:68 header count, :96-98 paid filter, :132, :138-148, and Task 8.1's Create-invoice rule): Done section; raw type; `appointment-alert-monitor.tsx:108` (raw type).
- Create `portals/src/shared/utils/appointment-type-label.ts` (`useAppointmentTypeLabel`).
- Modify `portals/src/features/patients/components/add-patient-sheet.tsx:254` (the three toasts).
- Tests: see Step 1.

**Interfaces:**
- Produces `isBookingTimePast(date: Date, now: Date = new Date(), graceMinutes = 5): boolean` (`@denel/utils`; `date.getTime() < now.getTime() - graceMinutes*60_000`; an invalid date is `false`). Do **not** put it in `backend/src/lib/validate-date.ts`: two route tests mock that module with a fixed export list.
- Produces in `backend/src/lib/appointment-status.ts`: `BOOKING_TIME_PAST = { error: 'That time has already passed. Choose a time from now on.', code: 'APPOINTMENT_TIME_PAST' }`; `NO_SHOW_TOO_EARLY = { error: "This appointment hasn't started yet, so it can't be marked as a no-show.", code: 'APPOINTMENT_NOT_STARTED' }`; `noShowTooEarly(appointmentDate: Date, now: Date): boolean` (`appointmentDate > now`, no grace).
- Produces `visitNoteLine(input: { label: string; text: string; by: string; at: Date }): string` → `"<label>: <text> (<by>, <clinicStamp(at)>)"`, e.g. `Checked in without payment: follow-up, covered (Sarah, 10 Nov 18:42)`; `by = firstNameOf(user.name)`. `clinicStamp(d: Date): string` = the day and short month written as `clinicDate` writes them ("10 Nov", no year), a space, and the time as 24-hour `HH:mm` formatted with `hourCycle: 'h23'` in the clinic zone (`en-GH` with `hour12: false` would write "24:05" at midnight; this writes "00:05"). The notes `/transition` writes for a no-show or a cancel (`appointment-workflow.ts:159-163`) use the same function with the labels "No-show" and "Cancelled", e.g. `No-show: patient called to cancel (Sarah, 10 Nov 18:42)`.
- Produces `DAY_LIST_STATUSES = [...PRE_ARRIVAL_APPOINTMENT_STATUSES, 'checked_in', 'in_chair', 'completed']` in `worklist.ts` (it also fixes a visit that was *rescheduled*, which the old `ACTIVE_STATUSES` omitted, so it vanished from Activity until check-in). The client splits on `status === 'completed'`; no query parameter.
- Produces `actionsFor(status, options: { closeOutOnly?: boolean; startsAt?: Date | string })` → `noShow: false` when `startsAt` is later than now (hidden, not disabled: `appointment-actions.ts:3-10`); with no `startsAt` it behaves as today.
- Consumes (Task 8.1): the reception lens's **Create invoice** button and `POST /api/worklist/:id/invoice`. **This task extends both to completed visits:** a Done row keeps "View Ledger" and, when the visit has no invoice, "Create invoice" (a forgotten bill can still be raised), so the lens rule in `reception-lens.tsx` gains `|| v.status === 'completed'` and the route's `VISIT_NOT_BILLABLE` guard lets `completed` through; a Done row never shows Cancel Visit or Send to doctor. **Done rows bypass the lens's paid filter** (`reception-lens.tsx:96-98` drops every visit whose estimate invoice is `paid`, which would hide a completed, paid visit — the walk's Efua — from Done) **and the header count** (:68, which today counts visits that :97 hides) counts exactly the rows listed ("N visits · M done"); an active visit whose invoice is paid stays hidden from the billing lens as today.

**The rules (what the tests pin):**
- POST `/api/appointments`: status `scheduled`/`confirmed` and `isBookingTimePast` → 400 `BOOKING_TIME_PAST`, nothing inserted. **Not** for `checked_in`: the requires-estimate walk-in posts `status:'checked_in', date:new Date()` from the browser (`add-walk-in-sheet.tsx:229-240`) and is always a few milliseconds "past". `POST /api/walk-in`, check-in, seat, complete, cancel and the public confirm link get no new rule.
- PATCH `/api/appointments/:id`: refused only when the date **really moves** (compare to the minute with `existing.date`: the edit form re-sends `date` on every save, `appointment-detail-dialog.tsx:339`, and a walk-in's stored date has seconds) **and** the resulting status is pre-arrival (`isPreArrivalStatus`). Website-booking convert (always `scheduled`): refused.
- No-show: `/transition` and PATCH answer 409 `APPOINTMENT_NOT_STARTED` (the constant is `NO_SHOW_TOO_EARLY`) when the appointment is later than now. The cron (`no-show-auto-mark.ts`) already waits 24 h.
- Today's list keeps every visit of the day except `cancelled` / `no_show`; active ones in time order, then **"Done (n)"** with the completed cards (muted, `actionsFor('completed')` is empty so no buttons, a click still opens read-only details); the header reads "N appointments · M done". The doctor's lens and the reception's lens get the same Done section; Done rows are read-only (no Cancel, Create estimate, Skip, "Note pending" badge — P2-28 says it never clears, Task 8.15 fixes it).
- Mark completed opens a dialog: "Mark this visit as completed? It moves to Done and cannot be reopened." buttons **Keep open** / **Mark completed**; Keep open sends nothing.
- Welcome text: the registration answer carries `smsSent: true`, or `smsSent: false` + `smsError` (reuse `BOOKING_TEXT_ERRORS`, `lib/appointment-reminders-service.ts:20-23`: "This patient has no phone number." / "The text could not be sent."); the patient is created either way. Toast: `smsSent` → "Patient created. Welcome SMS sent."; `smsError` → warning "Patient created. The welcome text was not sent: <sentence>"; neither → "Patient created."
- The appointment type is shown as the clinic wrote it ("Check-up") everywhere the survey found the raw key (title :709, Type :923, both lenses, the alert monitor) through the lookup (`useLookup('appointment-types')`, `enabled: open` in the dialog). The Google Calendar block is for administrators only.

- [ ] **Step 1: Write the failing tests** (model file in brackets; **bold** = a pin that changes)
  - `packages/utils/src/appointment-time.test.ts` [copy `payment-reminder.test.ts`]: **"6 minutes ago is past"** · **"4 minutes ago is not (grace)"** · **"the future is not"** · **"an invalid date is not"**; `date.test.ts` addition: **"clinicStamp writes day, month and 24-hour time in the clinic zone"**.
  - `backend/tests/unit/appointment-status-machine.test.ts`: `noShowTooEarly` — **"+1 ms is too early; equal is not; an hour ago is not"**.
  - `backend/tests/unit/visit-note.test.ts` (new; zone-independent via `tests/unit/_server-zone.ts`): **"reads label: text (name, stamp) and holds no ISO string"**.
  - `backend/tests/routes/appointment-booking-text.test.ts` [fixed `now` via `vi.useFakeTimers`]: **"a scheduled booking 2 hours ago is refused 400 APPOINTMENT_TIME_PAST and inserts nothing"** · **"a booking 2 minutes ago is accepted"** · **"a checked_in booking at now is accepted"**. `backend/tests/routes/appointments.test.ts` [`findFirstReturning` :341-345]: **"moving a scheduled visit to an earlier time today is refused"** · **"re-sending the same date with new notes is accepted"** · **"a checked_in visit that moves is not time-checked"** · **"PATCH status no_show on a future visit is 409 APPOINTMENT_NOT_STARTED"**. A new DB-free route test for the website-booking convert endpoint (no existing test references `convert-to-appointment`; model `appointments.test.ts`): **"a web booking for a past time is refused"** · **"a future one converts"**.
  - `backend/tests/routes/appointment-workflow.test.ts` [fake tx `findFirstReturning`, takes `date`]: **"no-show an hour ahead → 409, nothing written"** · **"no-show an hour ago → 200"** · **"cancel on a future visit is still 200"** · **"a no-show note reads 'No-show: <note> (Sarah, 10 Nov 18:42)' and a cancel note 'Cancelled: <note> (…)'"**.
  - `backend/tests/routes/patients.test.ts` [`createPatient` helper :495-575]: **"answers smsSent true when sendSMS succeeds"** · **"answers smsSent false and the sentence when it returns { success:false }"** · **"…when it throws; the patient is still created"** · **"no usable number → the no-phone sentence, nothing sent"**.
  - DB-backed, one file at a time: `backend/tests/integration/appointment-status-endpoints.test.ts` — **change** the pins at :220-237 (every action from every status) and :266-274 ("any other transition queues no note" does a no-show on a future visit) by giving those cases `date: new Date(Date.now() - 30*60*1000)`; add **"PATCH no_show on a future visit → 409"**. `appointment-check-in.test.ts:456-469`: **"the no-payment note reads 'Checked in without payment: follow-up, covered (Name, …)' and has no ISO string"**. `estimates-clinical-access.test.ts` [`visitsOf` :554-562]: **"GET /api/worklist/doctor and /reception list a completed and a rescheduled visit of the day"**.
  - Portal (jsdom, DB-free): `add-appointment-sheet-sms.test.tsx` — **"the sheet has no 'Send doctor email' checkbox and createAppointment gets four arguments"** (update the comment at :225) · **"a past time does not call createAppointment and shows the sentence"** (message in `text-destructive-text`, `aria-invalid` on the time box; copy `reminders.tsx:383-400,506-517`). `appointment-actions.test.ts`: **"a future visit offers no no-show; a started one does; closeOutOnly is unaffected"**. `upcoming-appointments-column-checkin.test.tsx` — **change** :187-190 ("arrived and past is still dropped") and :192-201 ("finished or cancelled is dropped"); add **"a completed visit is listed under Done with no menu"** · **"a walk-in (checked_in, date = now) is listed"** · **"a checked_in visit whose time has passed is listed"** · **"cancelled and no_show are still hidden"** · **"the header reads 'N appointments · M done'"** · **"a Done card opens read-only details with no action buttons"**. `doctor-lens-view-plan.test.tsx`: **"a completed visit is under Done with no Cancel or Create estimate"**; `reception-lens.test.tsx` (Task 8.1 creates it; extend it): the same plus **"a Done row without an invoice offers Create invoice and View Ledger, never Cancel Visit"** · **"a completed, paid visit is listed under Done"** · **"the header count equals the rows listed"**; and in `worklist-visit-invoice.test.ts` (Task 8.1): **"POST /:id/invoice accepts a completed visit"**. `appointment-detail-actions.test.tsx` — **change** :135-151, :275-287 (give those visits a started date) and :228-237 (click the dialog's confirm); add **"Mark completed asks first; Keep open sends nothing"** · **"two quick clicks on Mark completed send one request"** · **"the title reads 'Check-up — Efua' when the lookup has { name:'check_up', displayName:'Check-up' }"** · **"a non-admin never calls getAppointmentSyncStatus; an admin sees the block"**. A new jsdom test for `AddPatientSheet` [copy the mocks of `add-appointment-sheet-sms.test.tsx`]: **"three toasts: sent, warning with the sentence, plain"**.
- [ ] **Step 2: Run them and see the right ones fail**
  Run (utils): `cd packages/utils && pnpm exec vitest run src/appointment-time.test.ts src/date.test.ts`
  Run (backend DB-free): `cd backend && node scripts/dev-local.mjs vitest run tests/unit/appointment-status-machine.test.ts tests/unit/visit-note.test.ts tests/routes/appointment-booking-text.test.ts tests/routes/appointments.test.ts tests/routes/appointment-workflow.test.ts tests/routes/patients.test.ts`
  Run (portal): `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/add-appointment-sheet-sms.test.tsx tests/unit/appointment-actions.test.ts tests/unit/upcoming-appointments-column-checkin.test.tsx tests/unit/doctor-lens-view-plan.test.tsx tests/unit/reception-lens.test.tsx tests/unit/appointment-detail-actions.test.tsx tests/unit/add-patient-sheet-welcome.test.tsx`
  Expected: the new cases FAIL because the helpers/rules/sections do not exist (not because of a typo); today's pinned cases still pass until Step 3 flips them.
- [ ] **Step 3: Implement** the Files above, smallest first: the `@denel/utils` helpers, then `appointment-status.ts` and the three routes, `visit-note.ts` + check-in/workflow notes, `worklist.ts`, the welcome answer; then the portal (form, actions, dialog, column, lenses, label hook, sheet toast). Flip the pins named in Step 1.
- [ ] **Step 4: Run the Step 2 commands again** plus the two DB-backed files (`cd backend && node scripts/dev-local.mjs vitest run tests/integration/appointment-status-endpoints.test.ts`, then `tests/integration/appointment-check-in.test.ts`, then `tests/integration/estimates-clinical-access.test.ts`; `residue-check.cjs` reads 0 after each). Expected: all PASS.
- [ ] **Step 5: Gates** — `pnpm --filter @denel/utils typecheck` · `pnpm --filter backend typecheck` · `pnpm --filter portal typecheck` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts` (the create-appointment body lost a key).
- [ ] **Step 6: Breakage check** (`mutate.cjs`): (a) remove the past-time refusal from POST; (b) make PATCH refuse when the date merely re-sent; (c) drop the `checked_in` exemption; (d) remove the 409 in `/transition`; (e) put the "arrived and past" filter back; (f) let `completed` through without the confirm dialog; (g) make `visitNoteLine` print an ISO date. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — CLAUDE.md "A booking with 'Send SMS notification' ticked answers what happened…" gains the registration text; `validate-date.ts:33-41` comment ("Same-day past times are allowed") and the inventory's OBS-9 lines / the plan's Task 6 / Task 7 text that mentions "Send doctor email" (P2-33; Grep the plan) are corrected; the register's *Fix* column (P2-04, -45, -24, -29, -07, -33); one ledger line.

**Review Focus:** (1) the requires-estimate walk-in and the edit form's re-sent date must never be refused; (2) yesterday's visit can still be completed by a non-admin (existing rule) and a Done card of an older day is not offered a menu; (3) two quick clicks on Mark completed send one request; (4) old appointment notes keep their old text; (5) the Done section never shows a "Cancel" and never counts as "appointments to do".

---

### Task 8.9: The patient's texts — a child's guardian, the scheduled reminder, the page behind the link

Fixes **P2-25, P2-37, P2-38, P2-44, P2-03, P2-06** and **E3** (the "Not offered" paragraph that lists internal
template names). Evidence: `fix8-survey-C2.md`. **Register corrected:** P2-44 — the code writes `status:'sent'`
on the *first* run too (`scheduler.ts:463-466`); nothing reads `status`, and the second run happened because
`lastRunAt` was written as `now` (19:00, *before* 19:05) while the guard compares it to `scheduledAt`
(`:401`). **Decided (survey choices, recommendation taken; the owner may overrule):** a child's text is
addressed to the person who owns the number (the guardian) and says who it is about, using **new tokens**
(`recipientName`, `recipientFirstName`, `forPatient`; the old tokens keep their meaning, so an edited stored
text still works); the reminder's `{date}`/`{time}` are the patient's **next appointment, looked up at send
time** (no new column); the page behind the reminder link greets the reader by **first name**, names the doctor and, for a child, says whose appointment it is by first name (the SMS already carries all of it; the link is a UUID with per-IP and per-token limiters, and the endpoint is unauthenticated — a test pins the exact field set).

**Files:**
- Create `packages/utils/src/text-audience.ts` (+ test, export from `index.ts`).
- Modify `packages/utils/src/sms-placeholders.ts`: the nine shipped texts below; the three tokens added to the keyed placeholder lists **and to the free-form set** (`FREE_FORM_PLACEHOLDERS`) — inseparable for `appointment:reminder` and `crm:appointment_reminder`, which a reminder stage fills from the free-form set only; labels (:55-66: "patient reminder: the patient's next appointment"); new `textUsesAppointment`; `packages/utils/src/payment-reminder.ts:12-19` (`paymentReminderText`).
- Modify the senders so each passes the patient row with `guardianName`, `guardianPhone`, `isChild` and spreads `...textAudience(patient)` into its details: welcome `backend/src/routes/patients.ts:1070-1074`; booking/reschedule `lib/appointment-reminders-service.ts:41-52,119-134` (`scheduledAppointmentText(db, visit)` takes the patient row subset instead of `patientName`; callers :131 and `routes/appointments.ts:607-615`); confirm link `routes/appointment-workflow.ts:385-393`; payments `lib/payment-receipt-sms.ts:62` (`PaymentReceiptSmsInput.patient` gains `guardianName`; callers `appointment-workflow.ts:326`, `payments.ts:658`, `payment-confirmation-sms.ts:140` already pass full rows); plans `routes/payment-plans.ts:1084,1117,1131`; labs `lib/lab-sms.ts:39-43,66-71`; payment reminder `routes/reminders.ts:88-91,110` (add `guardianName` to `columns`); scheduler `lib/scheduler.ts` selects (:244-248 add `patientGuardianName`, :414-421 and :525-533 add `guardianName`) and fills (:287-296, :428-435, :549-552). Portal previews: `appointment-action-dialogs.tsx:345-358` (`ActionAppointment.patient` gains `isChild/guardianName/guardianPhone`), `reminder-preview.ts`, and the dashboard's second preview of the payment-reminder text — `dashboard/components/action-items-card.tsx:96-105` calls `paymentReminderText` to show "what the server will send" with `p.patient.name`, and `OverduePaymentPlan.patient` (`dashboard/types.ts:102-109`) has no `guardianName`: the route behind `getOverduePaymentPlans` (`lib/actions/payment-plans.ts`) adds `guardianName`, `guardianPhone` and `isChild` to the patient it returns. Modify `backend/src/lib/sms-templates.ts:84-99`: `freeFormSmsVars` accepts only `{ patientName, clinicName, date, time }` — it takes the patient row and spreads `...textAudience(p)`, and all four free-form senders use it (`appointment-reminders-service.ts:119`, `scheduler.ts:289,430,551`); a site that forgets leaves `{recipientName}` unfilled, which the last-line check holds as a failed SMS row — silently. Modify `backend/src/routes/worklist.ts:123,134`: the lenses take `doctorName` through `doctors.userId`, which is NULL for every doctor made by Add specialist, so both lenses omit the doctor (the same root as P2-06) — use `doctorDisplayName`.
- Create `backend/migrations/0244_child_text_greeting.sql` + journal entry. **Apply gate:** as in Task 8.3 — the implementer stops after the file, journal entry and the migration tests; the controller copies out the stored texts it will rewrite, applies it with the backend stopped (no old code can read the result; owner told first), and only then lets the DB-backed tests run.
- Create `backend/src/lib/next-appointment.ts`; modify `backend/src/lib/scheduler.ts` (`handleOnDate` :392-480) and `backend/src/routes/scheduled-reminders.ts` (POST :57-116, beside `reminderMessageRefusal` :73-77).
- Create `backend/src/lib/doctor-name.ts`; modify `routes/appointment-workflow.ts` (`send-confirmation` :363-394 loads `with: { user: true, specialist: { with: { user: true } } }`; the public GET :476-507); optionally replace the two inline copies at `routes/appointments.ts:162-166,232-235` and `routes/doctors.ts:90-91`.
- Modify `portals/src/features/appointment-confirmation/pages/index.tsx` (:2,77 wallet icon; :109 greeting; :113 doctor line), `portals/src/features/appointments/pages/reminders.tsx` (:383-426 form, :431-437 preview, :460, :476-480 note, :506-517), `portals/src/shared/utils/schedule-reminder.ts`, `portals/src/shared/components/template-select-items.tsx` (kept for the three other pickers).
- Tests: see Step 1.

**Interfaces:**
- Produces `textAudience(p: { name?: string | null; isChild?: boolean | null; guardianName?: string | null; guardianPhone?: string | null }): { recipientName: string; recipientFirstName: string; forPatient: string }`. The reader is whoever owns the number (the same rule as `contactPhoneOf`, `lib/patient-contact.ts:19-23`: a child **with a guardian number**). Child with a guardian number: `recipientName = guardianName.trim()` or `'Parent/Guardian'` when none is stored; `recipientFirstName = firstNameOf(recipientName)`; `forPatient = ' for ' + firstNameOf(child)` (`''` when the child's name is blank). Everyone else (an adult, a child with only their own phone): `recipientName = name || 'Patient'`, `recipientFirstName = firstNameOf(name)`, `forPatient = ''` — **adult texts stay byte-identical**.
- Produces `textUsesAppointment(text: string): boolean` (true when `placeholdersIn` finds `date|time|appointmentDate|appointmentTime`, any case).
- Produces `nextAppointmentOf(db: DB, patientId: string, now: Date): Promise<Date | null>` — the earliest `appointments.date` (timestamp without zone) `> now` with `status IN PRE_ARRIVAL_APPOINTMENT_STATUSES` for that patient.
- Produces `doctorDisplayName(d: { user?: { name?: string | null } | null; specialist?: { name?: string | null; user?: { name?: string | null } | null } | null } | null): string | null` = `user.name ?? specialist.user.name ?? specialist.name`, prefixed "Dr. " unless it already starts with "Dr". A doctor made by Add specialist is a `doctors` row with `specialistId` and **no** `userId` (`routes/doctors.ts:49-83`), which is why the sender said "your doctor" while the preview (fed by the list API, which normalises) named him.
- Produces the public GET payload `{ date, currentResponse, alreadyActed, greetingName: string | null, aboutName: string | null, doctorName: string | null }` (`greetingName = textAudience(...).recipientFirstName`, `aboutName` = the child's first name or `null`) — **first names only, and a test pins the exact field set** (`date, currentResponse, alreadyActed, greetingName, aboutName, doctorName`): this GET is reachable without authentication (`appointment-workflow.ts:495-497` removed the names on purpose; the token is a UUID bearer with per-IP and per-token limiters). The hand-off tells the owner, including that a child's first name is now on that page.
- Consumes (Task 8.8): nothing. **Order:** this task changes the free-form list that the reminder form also reads, so the registry edit comes first inside it.

**The shipped texts (key: new wording).** Replace `{patientName}` by `{recipientName}` and add `{forPatient}` exactly where shown; everything not shown stays as it is today (read it from the registry):
- `appointment:scheduled`: `Dear {recipientName}, your appointment{forPatient} has been scheduled for {date} at {time}. Please arrive 30 minutes before time` (the reschedule is `template.replace('scheduled','rescheduled')`, `appointment-reminders-service.ts:50`; a child example: "Dear Abena Mensimah, your appointment for Kojo has been rescheduled for Tue, 10 Nov at 7:50 pm. …").
- `appointment:confirm_link`: `Hi {recipientName}, reminder: appointment{forPatient} at {clinicName} on {date} at {time} with {doctor}. Confirm or cancel: {url}`.
- `appointment:reminder` and `crm:appointment_reminder`: `Hello {recipientName}, this is a reminder of your dental appointment{forPatient} on {date} at {time}. Please call us if you need to reschedule.`
- `patient:welcome`: `Welcome to {clinicName}, {recipientName}! Your Patient ID{forPatient} is {patientId}. We look forward to providing you with excellent dental care. Thank you!`
- `payment:confirmation` and `payment:with_balance`: `Dear {recipientName}, thank you for your payment of GHS {amount} for {treatmentTypes}{forPatient}. …`
- `payment_plan:created` and `payment:plan_flexible`: `Dear {recipientName}, a payment plan of GHS {total} has been set up for your treatment{forPatient} ({treatmentTypes}). …`
- the six `lab_status:*`: `Hi {recipientFirstName}, your {service}{forPatient} …` (delayed: `there is a short delay on your {service}{forPatient}.`).
- the coded `paymentReminderText`: recipient name, and `of GHS X{forPatient}.`
- Migration `0244_child_text_greeting`: `UPDATE "reminder_templates" SET "messageTemplate" = <new>, "updatedAt" = now() WHERE "key" = K AND "messageTemplate" = <the exact text of the LAST migration that wrote K>`, for the keys a migration ever wrote: `patient:welcome`, `appointment:scheduled`, `appointment:confirm_link`, `payment:confirmation`, `payment:with_balance` (seeded by 0173, rewritten by 0236 — use 0236's text), `appointment:reminder` (0236), `payment_plan:created` and `payment:plan_flexible` (0239 wrote `payment:plan_flexible` and touched `payment_plan:created` — read it), and, in `lab_case_statuses.smsTemplate`, the six lab statuses (0169, rewritten by 0236). **`crm:appointment_reminder` was never written by any migration** (`sms-template-defaults.test.ts:68-71`): it gets no UPDATE and its new default comes from the registry. A row that is missing, or whose text an admin edited, matches nothing; no schema change; copy 0236's form so a re-run matches nothing. **Deploy trap (CLAUDE.md "Migrate first"):** between the migration and `up -d` the old image meets the new tokens; its `sendSMS` last-line check (`lib/sms.ts:201-251`) *holds* such a text (a failed SMS row), so a brace never reaches a patient — **deploy outside clinic hours**.

**The scheduled reminder (`handleOnDate`, `scheduler.ts:392-480`).** The due-time rule applies to **every** `on_date` row the function handles — birthday-type, patient-specific and generic (`:404` is shared); the consent check, the claim and the next-appointment fill apply to the **patient-specific** branch (:413-468); the birthday branch keeps marking after it sends (seen, not fixed) and recurring reminders are untouched. In execution order:
1. **Due:** `if (scheduledAt > now) return` (today it sends anything due inside the NEXT tick, `scheduledAt > now + TICK_MS`, which is why a 19:05 reminder went at 19:00); keep the `lastRunAt >= scheduledAt` guard (:401).
2. **Read the patient** (add `guardianName`, `archived` and `doNotContact` to the select, :414-421).
3. **System-made rows** — `createdById IS NULL`: the recare batch and the CRM auto-queue insert them with no author (`recare-batch.ts:106-117`) — for a patient who is archived or do-not-contact: its own claim (`claimDueReminder`, the UPDATE of step 5), then the row is closed `cancelled`, no text. This is the send-time filter that Task 8.12 relies on: a patient archived after the row was queued is not texted. Rows a staff member made (`createdById` set) are explicit and are sent. **Two limits, accepted and written in the guide:** a recare alert closed this way is not re-queued after Restore (the recare plan stays `alerted`, `recare-batch.ts:124-133`; the front desk adds it again), and `createdById` is `ON DELETE SET NULL` (`comms.ts:96`), so a staff reminder whose author's login was deleted reads as system-made.
4. **Build the text read-only:** the contact phone (`contactPhoneOf`); if `textUsesAppointment(text)`, `{date}` / `{time}` from `nextAppointmentOf` — **when it returns none, skip the hold and go straight to the claim (step 5) and step 6's failure**: the tokens would otherwise stay in the text, the hold would fire, and the reminder would be retried on every tick for ever; then the `completeTexts` hold (:438): a text that still holds a detail nobody fills (`{doctor}`, `{url}`, a typo) writes **nothing** and returns, so it goes out on the tick after its text is fixed (a held reminder is not claimed). When both apply, the "no upcoming appointment" failure wins.
5. **Claim:** `UPDATE scheduled_reminders SET lastRunAt = now, updatedAt = now WHERE id = :id AND (status IS NULL OR status = 'pending') AND (lastRunAt IS NULL OR lastRunAt < scheduledAt) RETURNING id`; no row → return (a second tick, or a second process, loses the race). Every write below happens only after a won claim, so racing ticks cannot write two failed rows. **Test seam:** `scheduler.ts` exports only `processAppointmentTypeReminders`, `startScheduler` and `runScheduler` (which opens its own connection, :98), so export `handleOnDate(db, reminder, now)` and `claimDueReminder(db, reminder, now): Promise<boolean>` (the UPDATE … RETURNING) for the tests.
6. **After the claim:** no phone → the final update `status:'failed'` (as today, :456-461); details used but no upcoming appointment → the final update `failed` plus **one** failed `sms_messages` row ("The patient has no upcoming appointment; the reminder was not sent", modelled on `recordHeldStageTexts`, `scheduler.ts:347-388`); otherwise `sendSMS` inside try/catch (a throw must end in `failed`; after a claim a thrown error would leave the row `pending` for ever), then the final update `sent` / `failed`. A crash after the claim leaves the row pending with `lastRunAt` set and it is never sent twice (at most once). No new status value (the portal filter lists `pending/sent/failed/cancelled/dismissed`, `reminders.tsx:285`). A text without date / time never reads appointments (the CRM auto-queue rows use neither).
7. `POST /api/scheduled-reminders`: with a `patientId`, a text or template that uses the details and a patient with no upcoming appointment → 400 "<name> has no upcoming appointment, so a reminder that mentions one cannot be scheduled. Book the visit first, or choose another text."
8. The form (`ScheduleSheet`): read the patient's appointments with the existing `getAppointments({ patientId, from: new Date(), limit: 10 })`, take the first pre-arrival one (pure helper in `shared/utils/schedule-reminder.ts`), show "Next appointment: Tue, 10 Nov at 7:50 pm" under the picker, **preview with it** (`previewReminder`'s `sendAt` parameter becomes `appointmentAt`; the unmounted `crm/components/scheduled-reminders-tab.tsx:285` also passes `sendAt` — update it so the rename compiles), disable Schedule with a `text-destructive-text` sentence when the text needs one and there is none. Hint under Send At: "Reminders go out at the first quarter-hour (:00, :15, :30, :45) at or after this time, so up to 15 minutes late, never early." **E3:** this form lists only fillable templates (`templates.filter((t) => isReminderStageSafe(t.messageTemplate))`), drops `TemplateSelectItems`' disabled rows, the "Not offered" note and its `aria-describedby`; an empty list says "No reminder texts are set up yet. An administrator adds them under CRM > SMS Templates." The component stays for `appointment-reminders-section.tsx:564-571`, `bulk-sms-tab.tsx:260-267`, `holidays.tsx:276-284`.

**The page behind the link:** "Hello {greetingName}!" or "Hello!" when null (never "Hi !"); "The appointment for {aboutName}" / "You have an appointment" followed by "with {doctorName}" only when known; the clinic's logo as the sidebar draws it (`dashboard/components/sidebar.tsx:278-298`: `branding.logoIconUrl`, else the packaged mark), not a wallet icon. `send-confirmation` and the public GET both use `doctorDisplayName`.

- [ ] **Step 1: Write the failing tests** (model in brackets)
  - `packages/utils/src/text-audience.test.ts` [`first-name.test.ts`]: **"an adult is unchanged"** · **"a child with a guardian number and name → the guardian and ' for Kojo'"** · **"a child with a guardian number and no guardian name → 'Parent/Guardian'"** · **"a child with only their own phone → the reader is the child, forPatient ''"** · **"a child with a blank name → forPatient ''"**. `sms-placeholders.test.ts` — **change** :89-100, :107-117, :142-149, :375-377, :440-452 (labels), add **"each reworded text, rendered for an adult, equals the text shipped before"** (pin the old strings in the test) and **"textUsesAppointment finds date and time in any case"**; `payment-reminder.test.ts`: the child sentence.
  - `backend/tests/unit/patient-contact.test.ts`: **"textAudience and contactPhoneOf agree on who is the reader"** over the combinations. One DB-free sender test each [`routes/patients.test.ts:495-575`; `appointment-workflow.test.ts:191-295`; `lab-sms-template.test.ts`; `payment-texts.test.ts`]: welcome, booking, reschedule, confirm link, payment, plan, lab → **a child fixture gives the exact new sentence**; adult tests stay green untouched.
  - Migration: DB-free [copy `seed-defaults-migration.test.ts`]: **"every UPDATE names the exact text of the last migration that wrote its key; the new text equals the registry default; crm:appointment_reminder gets no UPDATE; the journal has the entry"**; DB-backed [copy `new-system-defaults-migration.test.ts`]: **"exact old → new, an edited text is untouched, a second run changes nothing"**. **Change** the pins that compare to the old registry: `sms-template-defaults.test.ts:102-119` and :136-142 (it asserts the exact old `appointment:reminder` default at :139) (exempt the reworded keys), `seed-defaults-migration.test.ts:216-220, :256-267, :277-281` (re-base: 0236's new text == this migration's old text), `plan-flexible-migration.test.ts:50-54`, DB-backed `new-system-defaults-migration.test.ts:156-158,277`; portal `send-reminder-preview.test.tsx:49-56`, `sms-templates-placeholders.test.tsx:99,112,138` and — because the free-form set gains tokens — the 11 sentence pins in 8 files (`sms-placeholders.test.ts:376`, `appointment-reminders-section.test.tsx:127`, `reminder-templates.test.ts:272,303,332`, `reminder-message-checks.test.ts:95`, `recare-message-field.test.tsx:87`, `reminder-text-check.test.ts:20`, `sms-templates-placeholders.test.tsx:199`, `appointment-type-reminders.test.ts:171,201`).
  - Scheduler, DB-free [extend `scheduler-held-texts.test.ts`; its fake `update().set().where()` must be awaitable **and** have `.returning()`, empty = lost race]: **"a reminder due in 5 minutes is not sent at the tick before it"** · **"due now: claimed before sendSMS, sent once, status sent"** · **"two ticks on one reminder send once (the second claim returns no row)"** · **"a reminder with lastRunAt >= scheduledAt is not sent again"** · **"a throw from sendSMS ends in failed"** · **"the text names the patient's next appointment, not the send time"** · **"date/time text and no upcoming appointment: not sent, status failed, one failed SMS row — and never held for a retry on every tick"** · **"a text without date/time never reads appointments"** · **"the claim UPDATE's SQL names the status and the lastRunAt < scheduledAt conditions"** (capture its `where` and render it with `new PgDialect().sqlToQuery`, as `sms-do-not-contact.test.ts:319` does — the fake's `.returning()` is empty by construction, so without this the clause is untested) · a DB-backed `scheduled-reminder-claim.test.ts` (new, `withRollback`; it calls the exported `handleOnDate(tx, reminder, now)` with `sendSMS` mocked): **"two claims on one row: the first wins, the second gets nothing; a row with lastRunAt ≥ scheduledAt is not claimed"** · **"a system-made row (createdById null) for an archived or do-not-contact patient is closed cancelled and sends nothing"** · **"a staff-made row for an archived patient is still sent"** · **"the 24-hour stage text, a queued reminder and a birthday text for a child greet the guardian"** (fixtures `scheduler-held-texts.test.ts:371-397`). **Change** `reminder-texts.test.ts:175-196` (expected the send time; its fake has no `.returning()` and no `appointments` answer) and `scheduler-held-texts.test.ts`: :404-406 (it compares the stage window query's select keys with `ADULT_ROW`, :130-147 — the selects gain `patientGuardianName` / `guardianName`), :460-484 (its text `Hi {firstName}, see you {date}` uses a detail, so under step 4 it needs an `appointments` answer or it ends `failed`; one update becomes claim + final), :497-500 and :575-578 (selects), :503-518 (the no-phone path pins one update; it is now claim + final).
  - Route [model `reminder-message-checks.test.ts`]: **"a date/time text for a patient with no upcoming appointment → 400 with the sentence"** · **"…with one → accepted"** · **"no patient → no check"**.
  - Public page and sender: DB-free [`appointment-workflow.test.ts:191-295`]: **"the confirmation text names a specialist-sourced doctor ('… with Dr. Mathias Elorm.') — doctor { user: null, specialist: { name } }"** · **"no doctor at all → 'your doctor'"**; DB-backed [copy `public-links.test.ts:155-163`: a doctor with `specialistId` only]: **"the text names the doctor; the public GET returns doctorName, greetingName and, for a child, aboutName"** · **"the public GET returns exactly these fields and no surname, phone or ID"** · **"both worklist lenses name a doctor made by Add specialist"**; pure `doctor-name.test.ts`.
  - Portal jsdom: a first test for the page [mock `fetch`]: **"greets by name; never 'Hi !'; shows the logo image, not the wallet; names the doctor only when known"**. `schedule-reminder-guards.test.tsx` [`api.get` must answer `/api/appointments`; the safe text uses `{date}`]: **"shows the next appointment and previews it"** · **"disables Schedule with the sentence when there is none"** · **"the hint says first quarter-hour at or after"** · **"the overdue-payments card previews the guardian-addressed sentence for a child"** (`action-items-card.tsx`); `reminder-template-pickers.test.tsx:58-75,92-111` **change** (the Schedule block no longer shows the note or disabled rows) + **"only fillable templates are listed; an empty list says so"**.
- [ ] **Step 2: Run and see the right ones fail** — utils: `cd packages/utils && pnpm exec vitest run src/text-audience.test.ts src/sms-placeholders.test.ts src/payment-reminder.test.ts`; backend: `cd backend && node scripts/dev-local.mjs vitest run tests/unit/patient-contact.test.ts tests/unit/scheduler-held-texts.test.ts tests/unit/reminder-texts.test.ts tests/unit/sms-template-defaults.test.ts tests/unit/seed-defaults-migration.test.ts tests/routes/reminder-message-checks.test.ts tests/routes/appointment-workflow.test.ts tests/routes/patients.test.ts` (and the lab/payment text files named above); portal: `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/schedule-reminder-guards.test.tsx tests/unit/reminder-template-pickers.test.tsx tests/unit/appointment-confirmation-page.test.tsx tests/unit/send-reminder-preview.test.tsx tests/unit/sms-templates-placeholders.test.tsx`. Expected: new cases FAIL for the right reason (helper missing, text old, one update).
- [ ] **Step 3: Implement**, in this order: `text-audience.ts` + registry/free-form tokens + shipped texts; senders; migration; `next-appointment.ts` and the scheduler claim; the POST refusal; `doctor-name.ts` and the public GET; the portal form, preview and page. Then flip the pins named in Step 1.
- [ ] **Step 4: Run the Step 2 commands again**, then — one at a time — the DB-backed files (`new-system-defaults-migration`, `public-links`; `residue-check.cjs` reads 0 after each). Expected: all PASS.
- [ ] **Step 5: Gates** — typecheck `@denel/utils`, `backend`, `portal` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts` (the public GET and the scheduled-reminders POST changed) · the wording guards (`sms-wording-guard`, `pwa-wording-guard`) pass: new copy says "details", never "placeholders".
- [ ] **Step 6: Breakage check:** (a) make `textAudience` return the child's name; (b) restore `scheduledAt > now + TICK_MS`; (c) send before claiming; (d) drop the `lastRunAt < scheduledAt` clause of the claim; (e) fill `{date}` with the send time; (f) let the migration match any text; (g) make the public GET omit `doctorName`. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — CLAUDE.md: the SMS paragraph ("The free-form set (`FREE_FORM_PLACEHOLDERS`: first name, patient name, clinic name, date, time)" gains the three tokens; "a patient reminder or birthday is retried on the next tick" becomes "a patient reminder is claimed first and sent at most once, at or after its time"); the `scheduler.ts:1-15` header ("Fire once when scheduledAt falls in the current 15-min window"); the register's *Fix* column; one ledger line. Go-live note added to "Not code": deploy this migration outside clinic hours.

**Review Focus:** (1) every adult text byte-identical to today; (2) a child with no guardian name and a child with only their own phone; (3) an admin-edited stored text keeps working with the old tokens and is never rewritten; (4) two overlapping ticks send once, and a crash after the claim never sends twice; (5) a reminder with details and a patient with no upcoming appointment is *failed*, not sent with the send time and not retried; (6) no `{…}` survives in any rendered child text.

---

### Task 8.10: What reception sees — her Overview, buttons she cannot use, the Archived tab, the menus

Fixes **P2-01, P2-02 (with the inventory's OBS-7), P2-31 (with flow 2.01's carried-over search text), P2-34**
and three things the survey found on the way: the "Surgical" entry that opens a "coming soon" page, the
doctor's Block-Time hint that points at a button he does not have (**OBS-12**), and the "Treatment blocked —
unpaid" badge that is untrue while the payment gate only logs (**OBS-6**). Evidence: `fix8-survey-D1.md`.
**Register corrected:** P2-31 — nothing withholds archived patients from the receptionist (`GET
/api/patients?archived=true` needs only `patients:read`, `backend/src/routes/patients.ts:152-153,173-174,232`;
the tab shows for everyone, `patients/pages/index.tsx:137-142`): `handleViewChange` (:39-44) only flips
`?view=`, so the Active tab's search text and tag chips stay and filter the archived list to nothing. **This
withdraws the default the owner was told** ("the Archived tab explains that only an administrator can see
archived patients"): it would be false. The hand-off tells the owner. **Decided:** reception keeps seeing
archived patients (she still cannot archive or restore: `patients:delete`).

**Files:**
- Modify `portals/src/features/dashboard/pages/index.tsx`: :72 `isReceptionist` becomes `!isAdmin && roleId === 'receptionist'` (`roleId` is already destructured, :67; the seeded Receptionist holds `medical_records:read`, which is why she got the admin layout and its admin-only `/stats`); the generic branch (:152-171) calls `/stats` only when `isAdmin`; Activities load for her too (:139, :170); drop every `?? EMPTY_*` (:34-40, :180).
- Modify `portals/src/lib/actions/dashboard.ts:3-16` (the three loaders return `null` when `!res.success`) and the cards: `dashboard-content.tsx:194,214,232,250`, `receptionist-dashboard-content.tsx:156,176,192,208`, `doctor-dashboard-content.tsx` show "Not available to you" for `null` (no zero, no mask).
- Create `backend/src/lib/appointment-day-figures.ts` (`appointmentDayFigures`, below) and use it in `backend/src/routes/dashboard.ts` for the receptionist's counts (:233-237) and the generic/admin `/stats` (:113-117). The doctor's routes (:135-189, :169-173, `/upcoming-appointments` :258-289) use the same helper in Task 8.15. Point the receptionist's money figure at `receivedOn(day, day)` (Task 8.5): `dashboard.ts:205-214` `todayPayments` sums every posted row, including wallet-method payments and refunds, and this task starts showing it to her. Point the daily report's "Total checked-in patients" (`daily-report-form.tsx:294-301`, which counts only `completed` visits) at the `arrived` figure.
- Modify `portals/src/lib/api-client.ts:174-176` (the bare "Unauthorized").
- Modify six controls with `useCan` from `@/lib/permissions-context`: Documents tab Delete `portals/src/features/patient-media/components/documents-tab.tsx:627-633` (three `useCan` calls — `patients`, `medical_records`, `xrays` — and pick by item: `MediaItem.source.clinicalScope`, `types.ts:8,22`; the server wants `patient-media.ts:132,255` / `xrays.ts:295`; today it is gated by `canEdit` = `patients:update`, `detail.tsx:15,44`); the ledger's "Archive invoice…" `patient-ledger-tab.tsx:665`, "Archive plan…" :1167, "Delete plan…" :1178 (`payments:delete`; `isAdmin` is passed and ignored, :544); expense row Delete `expenses/pages/columns.tsx:63` (`expenses:delete`); lab case "Delete Case" `labs/components/lab-case-detail-dialog.tsx:347` (`labs:delete`); X-ray detail Delete `xrays/pages/detail.tsx:220` (`xrays:delete`); ortho-consent row Upload `ortho-consent/pages/columns.tsx:135` (`create`) and Delete :150 (`ortho_consent:delete`).
- Modify `portals/src/features/patients/pages/index.tsx:24,39-50` and `patient-table.tsx:452-456`.
- Modify `portals/src/app/modules/crm.tsx:18-20` (`adminOnly: true`, the flag made for exactly this, `registry.ts:145`, doc `types.ts:43-50`).
- Modify `portals/src/features/consent-management/consent-layout.tsx:13` (`CONSENT_NAV`: remove the "Surgical" entry with a "restore when the forms exist" comment, export `CONSENT_NAV`; keep the route `consent-management.tsx:41` and the legacy redirect :52-53).
- Modify `upcoming-appointments-column.tsx:280-285,812-822` (`BlockedList` gets `canBlockTime`; **region only** — Tasks 8.1 and 8.8 also edit this file) and `activity/components/reception-lens.tsx:118-129` (the badge; region only).
- Modify the no-payment check-in dialog (`appointments/components/appointment-action-dialogs.tsx:102` area): Confirm stays disabled until the reason has 3 characters and says nothing — it now shows "Type at least 3 characters." (flow 2.10). Modify the Catalog page's stale developer note (`portals/src/features/catalog/pages/index.tsx:78`: "Edit items under Products / Inventory during the migration") → "Edit items under Products or Inventory." (flow 2.25).
- Tests: see Step 1.

**The rules (what the tests pin):**
- **Overview.** A figure the screen could not read says "Not available to you" — never `0` or `GH₵0`. The receptionist gets `ReceptionistDashboardContent` and `GET /api/dashboard/receptionist/stats` (role receptionist or admin, `dashboard.ts:191-195`: total patients, today's payments and expenses in pesewas, today's visits), all of which she may read. A custom role (any other `roleId`) gets the generic layout with "Not available to you" on the cards its `/stats` refuses; its other cards still load. The admin sees the figures and the period switcher as today.
- **Counts, now that she can see them** (`dashboard.ts:233-237`, and the same pattern at :113-117 and :169-173): today "checked in" counts `completed` only and "booked" counts `scheduled + completed` only, so `checked_in`, `in_chair`, `confirmed` and `rescheduled` visits are in neither. New rule, one helper for every Overview: `appointmentDayFigures(rows: { status: string; count: number }[]): { booked: number; arrived: number }` — **booked** = every status except `cancelled`, `no_show`, `no-show` (`rescheduled` is a live visit, `appointment-status.ts:79-90`); **arrived** = `checked_in`, `in_chair`, `completed`. The doctor's Overview applies it in Task 8.15.
- **Buttons offered but refused.** Each of the six controls shows only when `useCan(module, 'delete')` (or `'create'` for the Upload icon) is true. Every 403 that comes back as the bare word "Unauthorized" / "Forbidden" (the client's own `api-client.ts:174-176`, not the server's sentence) becomes "You do not have permission to do that. Ask an administrator." — a server sentence is kept, and `code` is returned too. No banned wording (PWA, braces, "Logout").
- **Archived tab.** Switching tab clears the search box, the debounced value (no 300 ms lag) and the `tagIds` URL parameter. The empty state reads "No archived patients match your search." when a search or tag is active, else "No archived patients."
- **Menus.** `crmModule` declares `adminOnly: true`, so the receptionist's sidebar no longer lists Messaging (the only seeded-role mismatch between a sidebar link and its guard: reception's `messaging:read` made `hasAccess` true while every CRM route sits under `<AdminRoute />`). The Consents menu offers All, Pending, Ortho and Sign — not Surgical.
- **Block Time hint.** With the button (reception, admin): "Use Block Time above to mark a doctor's time unavailable." Without it (a doctor, who lacks `appointments:create`): "Times when you are marked unavailable appear here. Ask reception to block your time."
- **Gate badge.** "Treatment blocked — unpaid" becomes "Unpaid estimate" (same tooltip, `reception-lens.tsx:122-125`), because `treatment_gate.mode` defaults to `log` and never blocks (`lib/treatment-gate.ts:37-51,103-116`); the server still sets `treatmentBlocked` from funding alone (`worklist.ts:220-221,278-279`). Enforcing the gate later needs a `clinic_settings` row `treatment_gate.mode = 'enforce'` (no screen, not in `SETTINGS_REGISTRY`; read per action, no deploy; the 402 override dialog exists) — the owner's call, noted in the register.

- [ ] **Step 1: Write the failing tests** (jsdom unless stated; model in brackets)
  - `portals/tests/unit/dashboard-page.test.tsx` [`upcoming-appointments-column-gate.test.tsx` + `_test-utils.tsx` `renderWithRouter`; mock `@/lib/actions/dashboard` and `@/shared/hooks/use-permissions`]: **"the receptionist role gets her overview and never requests /stats"** · **"a null stats read shows 'Not available to you', not 0, in all three layouts"** · **"an admin still sees the figures and the period switcher"** · **"a custom role shows Not available on the refused cards and the other cards still load"**.
  - Backend: `tests/unit/appointment-day-figures.test.ts` [model `appointment-status-machine.test.ts`, pure]: **"in_chair counts as booked and arrived"** · **"cancelled and no_show count as neither"** · **"rescheduled counts as booked"** · **"completed counts as both"**. DB-backed (one file; model `estimates-clinical-access.test.ts` `visitsOf`): `tests/integration/dashboard-visit-counts.test.ts` **"receptionist stats: checked in counts checked_in + in_chair + completed; booked counts every visit but cancelled and no_show"** · **"the receptionist's Today's Payments excludes a refund and a wallet-method payment"**.
  - `portals/tests/unit/api-client-forbidden.test.ts` [stub `fetch`]: **"a bare 'Unauthorized' becomes the permission sentence"** · **"a server sentence and its code are kept"** · **"401 is unchanged"**. `documents-tab-delete-gate.test.tsx` [`documents-viewer-refresh.test.tsx`; `useCan` mocked as in `upcoming-appointments-column-gate.test.tsx:38`]: **"no Delete without patients:delete / medical_records:delete / xrays:delete, by item kind"**; one case each for the ledger archive/delete (three), expense row, lab case, X-ray detail, ortho Upload/Delete: **"hidden without the delete permission, shown with it"**.
  - `portals/tests/unit/patients-page-archived.test.tsx` [`archived-tab-refresh.test.tsx`]: **"switching to Archived clears the search box and sends no q"** · **"…drops tagIds from the URL"** · **"an empty list with a filter says 'match your search'; without one 'No archived patients.'"**.
  - `portals/tests/unit/admin-only-modules.test.ts` [source scan in the style of `route-access.test.ts:135-170`]: **"for each module nav item, if the route that serves its `to` is wrapped in <AdminRoute>, the module declares adminOnly: true"** (crm, compliance, analytics; sub-routes under AdminRoute that no nav item points to — `finance.tsx`, `reports.tsx`, `inventory.tsx` — are ignored, so the scan resolves each `navItems[].to` to its route instead of flagging "module file contains AdminRoute") · **"getAllNavItems: reception does not get CRM"**. `consent-routes.test.tsx`: **"the Consents menu offers All, Pending, Ortho, Sign and not Surgical"**. **Change** `portals/tests/unit/consent-layout-nav.test.tsx:53,58,68` (it pins `['All Consents','Pending','Ortho','Surgical','Sign']` — three assertions break when "Surgical" goes; it already renders `ConsentLayout`, so the new "no Surgical" test can live there). Extend `upcoming-appointments-column-gate.test.tsx:84-103`: **"both Block-Time sentences, and the doctor text does not say 'Block Time above'"** · **"the no-payment dialog says at least 3 characters are needed while Confirm is disabled"** · **"the daily report's Total checked-in patients counts checked_in, in_chair and completed visits"** (`daily-report-form.test.tsx`, which Task 8.5 creates) · the receptionist's Today's Payments test is a **regression test only** — Task 8.5 already made it pass. `reception-lens.test.tsx` (Task 8.1 creates it, Task 8.8 extends it): **"an unpaid estimate reads 'Unpaid estimate', never 'Treatment blocked'"**.
- [ ] **Step 2: Run and see the right ones fail** — portal: `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/dashboard-page.test.tsx tests/unit/api-client-forbidden.test.ts tests/unit/documents-tab-delete-gate.test.tsx tests/unit/patients-page-archived.test.tsx tests/unit/admin-only-modules.test.ts tests/unit/consent-routes.test.tsx tests/unit/consent-layout-nav.test.tsx tests/unit/upcoming-appointments-column-gate.test.tsx tests/unit/reception-lens.test.tsx`; backend: `cd backend && node scripts/dev-local.mjs vitest run tests/unit/appointment-day-figures.test.ts`, then alone `tests/integration/dashboard-visit-counts.test.ts` (then `residue-check.cjs`). Expected: FAIL for the right reasons (zeros shown, button present, filter kept, CRM listed, old counts).
- [ ] **Step 3: Implement** the Files above, smallest first: `api-client.ts` and the six `useCan` gates, then the Overview and the counts, then the Archived tab, the menus, the hint and the badge.
- [ ] **Step 4: Run the Step 2 commands again.** Expected: all PASS.
- [ ] **Step 5: Gates** — `pnpm --filter backend typecheck` · `pnpm --filter portal typecheck` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts`.
- [ ] **Step 6: Breakage check:** (a) put `?? EMPTY_ADMIN_STATS` back; (b) make the receptionist role fall back to the generic layout; (c) remove one `useCan` gate; (d) keep the search text on tab change; (e) drop `adminOnly` from `crmModule`; (f) count `completed` only as "checked in". Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — CLAUDE.md "Portal route guard and sidebar share `route-access.ts`…" gains "a module whose routes sit under `AdminRoute` sets `adminOnly: true`"; `part23-screen-inventory.md` OBS-7 and D1; the register: P2-31's stated cause is replaced by the true one; the *Fix* column (P2-01, -02, -31, -34); one ledger line.

**Review Focus:** (1) a receptionist who is also given a custom permission still gets the right Overview; (2) hiding a button never hides the only way to do something she may do (the Documents Delete for a document whose scope she may delete); (3) the 403 sentence never replaces a more specific server sentence; (4) an admin's Archived tab and Messaging are unchanged.

---

### Task 8.11: Insurance hidden (reversibly) and money-out payment methods

Fixes flow **2.19** (owner answer 7: insurance is not used at go-live) and **P2-42** (the expense form offers
Wallet credit and Insurance). Evidence: `fix8-survey-D1.md`. **Decided:** the switch is the existing **Module
Visibility** setting (`clinic_settings` key `module_visibility`, `settings-registry.ts:88`, session-readable,
`z.record(string, boolean)`, toggled in Settings → Module Visibility, read by the sidebar and mobile nav
through `use-module-visibility.ts:24-45`): a migration seeds `{"insurance": false}` where the admin has not
chosen, and four readers honour it — so the owner brings insurance back with one switch, no deploy. The thin
list of expense categories is **not** a code fix (the owner or accountant creates them; "Not code").

**Files:**
- Create `backend/migrations/0245_insurance_hidden_by_default.sql` + journal entry: `INSERT INTO clinic_settings (key, value) VALUES ('module_visibility', '{"insurance": false}') ON CONFLICT (key) DO UPDATE SET value = clinic_settings.value || '{"insurance": false}' WHERE jsonb_typeof(clinic_settings.value) = 'object' AND NOT clinic_settings.value ? 'insurance'` (`clinic_settings.value` is `jsonb NOT NULL`, `db/schema/operations.ts:21-24`). A no-op where the admin already chose; additive data the old backend only serves back. **Apply gate:** as in Task 8.3 — the controller copies out the current `module_visibility` row, applies the migration (owner told first) and only then lets the DB-backed tests run.
- Modify `portals/src/shared/hooks/use-module-visibility.ts`: expose a `loaded` flag (additive; `use-module-visibility.test.tsx` reads only `hiddenIds`). Create `portals/src/shared/hooks/use-insurance-enabled.ts`: `useInsuranceEnabled(): boolean` = loaded **and** not hidden (it fails closed: not loaded or an error is "off").
- Modify `portals/src/features/payments/components/accept-payment-card-grid.tsx:53-58,75` (no Insurance card while off; the column class `md:grid-cols-4 : md:grid-cols-3` becomes three/two to match). `accept-payment-sheet.tsx:137-147` (the claim branch) stays, reversible.
- Modify `portals/src/shared/components/payment-method-select.tsx` (:64): drop the method named `insurance` while `useInsuranceEnabled()` is false — one place that covers Receive Payment (`receive-payment-dialog.tsx:800`), Confirm estimate (`activity/components/confirm-estimate-sheet.tsx:323`), the expense sheets, bills, refunds, ledger adjustments, specialists; add `purpose?: 'cash_methods'` (drops `['wallet','insurance']` regardless of the switch: money moves only by cash, card, mobile money and bank transfer) and use it in `expenses/components/add-expense-sheet.tsx:304`, `edit-expense-sheet.tsx:253`, the daily report's per-method balance picker (`daily-report-form.tsx:762`, which offers Wallet and Insurance) and its lab-bill picker (`LabExpenseRow`, :883) and — after reading each to confirm money leaves — `bills/pages/bill-detail.tsx:569`, `payments/components/refund-dialog.tsx:155`, `specialists/pages/detail.tsx:349`. Wallet credit stays in Receive Payment and Confirm estimate (they use it). The one-time sheet already offers neither (`one-time-payment-sheet.tsx:59,173,237`).
- Modify `portals/src/features/auth/guards/DashboardLayout.tsx:101-115`: once the setting has **loaded** and is off, remove `insurance` from a **non-admin's** `accessibleModules`, giving the existing "You don't have access" toast for a typed `/insurance`; admins keep their claims. **The layout waits for `loaded` before refusing** — it evaluates `allowedHere` as soon as permissions load, so on first render the setting is unloaded = "off", and a receptionist who reloads or deep-links to `/insurance` after the clinic switched it ON would be bounced; only the card and the method list fail closed while loading. `route-access.ts` itself needs no change (:47). `app/modules/insurance.tsx:10-11` (comment) and the Module Visibility row description (`module-visibility-section.tsx:84`): "Insurance also hides the Insurance card in Accept Payment and the Insurance payment method." The section's generic sentence (:84) "Hidden modules are still accessible by direct URL" is false for Insurance now: reword it ("…except Insurance, which is also closed to non-administrators").
- Use `payOutMethodRefusal(method: string): string | null` (created in Task 8.7, `lib/expense-service.ts`; matches `wallet`, `wallet_credit` and `insurance` in any case, since `normalizeMethod` lower-cases and underscores, `expense-service.ts:35-52`) in `backend/src/routes/expenses.ts` — `POST /` has **no schema** (it reads the raw body, :455-466), so add the check in the handler; PATCH has one (:553-567): refuse only when the method is being **changed** to one of them (re-sending an unchanged old value is not refused) — and in the CSV import (`csv-import-dialog.tsx:33,99` and its server route). `normalizeMethod` itself is unchanged for old rows.
- Tests: see Step 1.

**What stays:** payments already stored as `insurance` keep their text (only NEW payments are validated); claims, price lists and `/api/insurance/*` stay (the module permission is still enforced); nothing is deleted. Still visible and **not** in the owner's list: the Insurance tag/provider fields at patient registration (`add-patient-sheet.tsx:88-90`), Analytics → Insurance, the Services "insurance" category (`services/pages/index.tsx:77`) — left alone, written in the register.

- [ ] **Step 1: Write the failing tests**
  - Portal (jsdom) `accept-payment-card-grid.test.tsx` [mock `useInsuranceEnabled`]: **"no Insurance card while off; the grid has the right column count"** · **"the card is back when on"**. `payment-method-select.test.tsx` [`one-time-payment-methods.test.tsx`]: **"insurance is dropped while off, shown when on, wallet unaffected"** · **"purpose cash_methods never lists wallet or insurance"**. `use-insurance-enabled.test.tsx` [`use-module-visibility.test.tsx`]: **"not loaded and error are off; an explicit false is off; absent is on"**. A `DashboardLayout` case: **"a non-admin who types /insurance while the switch is off is refused; an admin is not"** · **"a non-admin who opens /insurance while the setting is still loading is not bounced when it turns out to be on"**. The expense sheets: **"the form offers cash, card, mobile money, bank transfer — not wallet or insurance"** (add and edit). `accept-payment-sheet-check-in.test.tsx:126` keeps passing (grid and claim sheet are mocked, the handler is kept).
  - Backend DB-free: `tests/unit/insurance-hidden-migration.test.ts` [`seed-defaults-migration.test.ts:13-31,285`: reads the SQL and `meta/_journal.json`]: **"the migration merges the flag only when absent and is in the journal"**; `tests/routes/expenses-pay-out-method.test.ts` (new; DB-free route test, model `appointments.test.ts`): **"an expense with method wallet is refused with the sentence; so is insurance; cash is accepted"** (create, update and CSV import) · **"a PATCH that re-sends an unchanged old wallet value is not refused"** · **"the match ignores case and underscores (Wallet, wallet_credit)"**.
- [ ] **Step 2: Run and see the right ones fail** — `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/accept-payment-card-grid.test.tsx tests/unit/payment-method-select.test.tsx tests/unit/use-insurance-enabled.test.tsx tests/unit/dashboard-layout-insurance.test.tsx tests/unit/add-expense-sheet.test.tsx tests/unit/accept-payment-sheet-check-in.test.tsx`; `cd backend && node scripts/dev-local.mjs vitest run tests/unit/insurance-hidden-migration.test.ts tests/routes/expenses-pay-out-method.test.ts`. Expected: new cases FAIL (card present, methods listed, nothing refused).
- [ ] **Step 3: Implement** the Files above: migration, hooks, `PaymentMethodSelect`, the grid, the layout guard, the expense refusal.
- [ ] **Step 4: Run the Step 2 commands again.** Expected: all PASS.
- [ ] **Step 5: Gates** — typecheck `backend`, `portal` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts`.
- [ ] **Step 6: Breakage check:** (a) make `useInsuranceEnabled` return true when not loaded; (b) remove the `insurance` filter from `PaymentMethodSelect`; (c) remove the `cash_methods` filter; (d) let `normalizeMethod` accept `wallet`; (e) make the migration overwrite an admin's `insurance: true`. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — the Module Visibility row description; `part23-screen-inventory.md`; the register's 2.19 *Fix* ("hidden; one switch brings it back") and P2-42; one ledger line. Chapter 1 gets a line (Task 9 Step 0): "Insurance is switched off in Settings → Module Visibility until the clinic uses it."

**Review Focus:** (1) the migration never overwrites an admin's `insurance: true`; (2) an admin can still reach `/insurance` and switch it back on; (3) turning it on restores the card, the method and the menu with no deploy; (4) an old payment stored as `insurance` still prints on a receipt.

---

### Task 8.12: Archived patients are left out of every outreach list

Fixes **P2-32**. Evidence: `fix8-survey-D1.md`. The owner's rule (default taken): archived patients are
left out of **every outreach audience**, exactly as do-not-contact patients are; **transactional** texts
(booking, confirmation, payment, reminders of a booked visit) are never filtered for either flag
(CLAUDE.md "transactional texts are never filtered"). Archiving does not cancel recare plans, reminders or
appointments, so the filter works at **send/list time**, not at archive time — Restore stays instant.
**Never run a send to test; the tests read SQL or use fakes.**

The survey found eight outreach paths; today only the first column of each pair is checked:

| Path | do-not-contact | archived |
|---|---|---|
| Bulk SMS audience `resolveAudience`, `routes/crm.ts:232,237` (the panel calls `POST /api/crm/audience`) | yes | **no** |
| `/follow-ups` `crm.ts:62`, `/recare-due` :111, `/birthdays` :155 | yes | **no** |
| `routes/sms.ts` `/upcoming-birthdays` :55; `/followup-appointments` :132 (a JS filter) | yes | **no** |
| `POST /api/sms/send` (`sms.ts:189`, every Bulk/birthday/follow-up send, via `filterContactable`, `lib/comms-consent.ts:49-63`) — the choke point | yes | **no** |
| Scheduler birthday text `lib/scheduler.ts:525-539,558` (via `filterContactable`) | yes | **no** |
| `lib/crm-autoqueue.ts:76-82,91-98` (birthday and follow-up queue) | yes | **no** |
| Recare: `lib/cron/jobs/recare-batch.ts:29-45` queues a reminder per due plan with **no patient check** (`createdById: null`), then `scheduler.ts:413-440` sends it with no consent or archived check — **fixed at both ends**: the batch joins `patients` with the predicate, and Task 8.9's `handleOnDate` closes a system-made row (`createdById IS NULL`) for an archived or do-not-contact patient as `cancelled` at send time, so a patient archived after the row was queued is not texted | **no** | **no** |
| Overview alerts `routes/dashboard.ts:374-449` (staff-facing display only) | no | no — left as they are |
| Lab notify `lib/lab-sms.ts:61`, `routes/labs.ts:1399,1422` (`/cases/:id/notify-patient` refuses a do-not-contact patient) | yes | no — transactional (a case that is ready), left as it is; the guard below allows these two files (Task 8.21-E, 2026-11-24: the notify and its preview are still not an outreach audience, but for an ARCHIVED patient's case they are now the Administrator's, by the visibility rule) |

**Files:**
- Modify `backend/src/lib/comms-consent.ts`: export `contactablePatientsWhere()` = `and(eq(patients.doNotContact, false), eq(patients.archived, false))` (`patients.archived` is `boolean NOT NULL`, `db/schema/patients.ts:64`; patients have no `deletedAt`); use it in `getContactablePatientIds` (:12-20, which makes `filterContactable` and so `POST /api/sms/send` and the birthday scheduler correct) and replace the inline `eq(patients.doNotContact, false)` at `routes/crm.ts:62,111,155,237`, `routes/sms.ts:55`, `lib/crm-autoqueue.ts:80,96`; `sms.ts:132` adds `&& !a.patient?.archived`.
- Modify `backend/src/lib/cron/jobs/recare-batch.ts:29-45` (join `patients` with the predicate, at queue time) and `routes/crm.ts` `/recare-due` (the same join).
- Reword the answer's text only (the field stays `skippedDoNotContact`, pinned by `tests/routes/sms-do-not-contact.test.ts:149-292`): `sms.ts:196` and `portals/src/features/messaging/lib/send-outcome.ts:22,43` → "…asked not to be contacted or are archived".
- Create `backend/tests/unit/no-inline-contact-filter.test.ts` (guard).
- Tests: see Step 1.

**Interfaces:** Produces `contactablePatientsWhere(): SQL` in `lib/comms-consent.ts`; every audience builder uses it; nothing else in `backend/src` use the Drizzle column `patients.doNotContact` (property reads — `routes/sms.ts:132`'s JS filter, the lab notify's `row.patient.doNotContact` — the schema definition and the zod body key are not column references).

- [ ] **Step 1: Write the failing tests**
  - DB-free [extend `backend/tests/routes/crm-audience-phones.test.ts`; its existing fake has `where: () => b` and records nothing, so give it a fake that records `where` and read it with `new PgDialect().sqlToQuery` as `sms-do-not-contact.test.ts:319` does]: **"resolveAudience and the three lists ask archived = false"** · **"a booked visit's 24-hour stage text and its confirmation text are still sent for an archived patient (transactional)"** (the stage fake `ADULT_ROW` with `archived: true`, `scheduler-held-texts.test.ts`); **change** `sms-do-not-contact.test.ts:319-321` (`params toEqual([false])` → `[false, false]`; the SQL also has `"patients"."archived" = $2`).
  - Guard, DB-free [`no-raw-sqlstate-checks.test.ts` with `_source-scan` `sourceFiles`/`codeLines`]: **"the Drizzle column `patients.doNotContact` appears only in `lib/comms-consent.ts`"** (a scan for the token `patients.doNotContact`; the lab notify, a transactional exception, reads the property on a loaded row and so passes).
  - DB-backed, one file at a time [extend `admin-v1-crm-audience.test.ts`; `makeContactablePatient` gains `archived`]: **"an archived patient never appears in an audience, whatever the filters"**; [extend `admin-v1-phase5.test.ts:390-410`]: **"getContactablePatientIds and filterContactable drop archived"**; `recare-batch`: **"a due plan of an archived or do-not-contact patient queues nothing"** (a new test — no recare-batch test exists; DB-free with a fake db).
  - Portal: `send-outcome` test: **"the outcome sentence names archived patients"**.
- [ ] **Step 2: Run and see the right ones fail** — `cd backend && node scripts/dev-local.mjs vitest run tests/routes/crm-audience-phones.test.ts tests/routes/sms-do-not-contact.test.ts tests/unit/no-inline-contact-filter.test.ts` (new cases FAIL; `params toEqual` still `[false]`), then `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/send-outcome.test.ts`.
- [ ] **Step 3: Implement** the Files above.
- [ ] **Step 4: Run the Step 2 commands again**, then — one at a time — `tests/integration/admin-v1-crm-audience.test.ts` and `tests/integration/admin-v1-phase5.test.ts` (`residue-check.cjs` reads 0 after each). Expected: all PASS.
- [ ] **Step 5: Gates** — typecheck `backend`, `portal` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts`.
- [ ] **Step 6: Breakage check:** (a) drop the `archived` clause from `contactablePatientsWhere`; (b) leave one inline `doNotContact` filter in `crm.ts`; (c) remove the join from `recare-batch`. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — CLAUDE.md "Outreach through `POST /api/sms/send` leaves out patients with `doNotContact` (`filterContactable`; …)" adds "and archived patients"; the register's *Fix* column (P2-32); one ledger line.

**Review Focus:** (1) an archived patient who is Restored is texted again at once (nothing was stored at archive time); (2) a booked visit's reminder or confirmation still goes to an archived patient's guardian (transactional); (3) the audience count the Bulk SMS panel shows equals what would be sent.

---

### Task 8.13: Forms stop asking "Leave site?" and "Discard unsaved changes?" when nothing is unsaved

Fixes **P2-23, P2-26, P1-59** (one family). Evidence: `fix8-survey-D1.md`. **Root causes (verified):**
- **R1.** The portal's `useFormDirtyGuard` defaults `open` to `true` (`portals/src/shared/hooks/use-form-dirty-guard.ts:96`), and the browser's unload listener arms on `open && isDirty` (:43-45, :109-112); 46 of 49 callers pass no `open` (only `grant-login-dialog`, `add-specialist-sheet`, `sms-composer-sheet` do). The HR copy already requires it (`hr/src/shared/hooks/use-form-dirty-guard.ts:5-6`).
- **R2.** Fields are reset only when the form reopens, so after Discard or after success `isDirty` stays true: `wallet-topup-dialog.tsx:71-78,91-95,136` (P2-23 wallet top-up; Discard = P1-59), `payment-plan-sheet.tsx:162-202,232-249,342` (P2-23 plan; its `&& !isSubmitting` hides only the in-flight moment — the same in `add-expense-sheet.tsx:95`, `edit-expense-sheet.tsx:113` and both medical-record sheets), and `receive-payment-dialog.tsx:301-307,417-425`, which stays mounted showing the receipt (:453-479, :1135-1150) with `sources` still filled, so a reload right after posting asks (flow 2.17).
- **R3.** (P2-26) `insurance-claim-sheet.tsx:96` `isDirty = !!patientId || …`, and :120-122 fills `patientId` from the preset (and :165-172 the company), so an untouched form is "changed"; `one-time-payment-sheet.tsx:126,156-161` has the same defect (its test comment, `one-time-payment-service-lines.test.tsx:363`, documents it as "as it always did").
- **NOT DETERMINED:** the P2-23 "walk-in payment" case — `OneTimePaymentSheet` resets on success (:334-336, :367-369) and `AddWalkInSheet` resets too (`add-walk-in-sheet.tsx:164-179`); the surface that armed the prompt was not found. Re-checked in the browser after R1 is fixed (Step 4 of Task 8).

**Decided:** fix the family at the hook (make `open` required, so a guard can never be armed by a closed form) and fix the three forms whose dirtiness is wrong.

**Files:**
- Modify `portals/src/shared/hooks/use-form-dirty-guard.ts`: `open: boolean` becomes **required**. Then every caller passes its own open flag — TypeScript lists them once the type changes; a page-level form with no sheet passes `true`. The 46 files: appointments (add-appointment, add-walk-in, block-time), compliance-dialog, credit-notes issue dialog, crm sms-templates page, dashboard restock-sheet, data-sync rules, expenses (add, edit, create-year), fixed-assets (asset, prepaid), insurance (company-form, new-reconciliation, reconcile-entry, insurance-claim), inventory (add, edit, adjust, receive), labs lab-case-form, medical-records (add, edit), ortho-consent upload, patient-cases add-stage, patients (add-patient-sheet, add-patient-dialog, edit-patient-sheet, pwa-access-tab), payments (one-time, plan-payment, receive-payment, refund, wallet-topup), payment-plans plan-sheet, products (add, edit), reports add-report, settings examination-types, staff-credentials tab, store (add, edit supplier), treatment-plans (editor, present dialog), xrays add-xray.
- Modify `receive-payment-dialog.tsx`: a `posted` state set before the receipt shows; `isDirty = !posted && sources.some(...)`; cleared by the reopen effect (:301).
- Modify `insurance-claim-sheet.tsx:96,120-122,165-172` and `one-time-payment-sheet.tsx:126,156-161`: count only what the person did (`!presetPatientId && !!patientId`, lines, treatments, notes). Callers with possibly self-filled values — `add-xray-sheet`, `add-appointment-sheet`, `add-walk-in-sheet` — are checked one by one (the survey did not verify them): a seeded date/time or preset patient is not "work".
- Modify `wallet-topup-dialog.tsx` and `payment-plan-sheet.tsx`: after success and after Discard the fields are cleared (or the guard is given `open={false}`), so the browser does not ask.
- Tests: see Step 1.

**Order:** after Task 8.1 (it reworks `one-time-payment-sheet.tsx`) and Task 8.8 (the day's list, and `add-appointment-sheet.tsx` / `add-walk-in-sheet.tsx` / `add-patient-sheet.tsx`); Tasks 8.14–8.16 then edit other regions of `add-stage-sheet.tsx` after the `open` flag has been threaded through it.

- [ ] **Step 1: Write the failing tests** (jsdom, DB-free; the helper `browserAsks()` is in `form-dirty-guard.test.tsx:22-26`; HR model for a form in a real DOM: `hr/tests/unit/team-member-sheet-draft.test.tsx`)
  - `form-dirty-guard.test.tsx` — **change/remove** :65-73 ("a caller that does not say whether it is open behaves as it always did") and generalise :148-158 (2 files); add a source scan over `portalSourceFiles()` (`_source-scan.ts`): **"every useFormDirtyGuard({ call passes open"**.
  - `receive-payment-dialog.test.tsx`: **"after a posted payment (the receipt showing) the browser does not ask"**.
  - `wallet-topup-dialog.test.tsx` and `payment-plan-sheet-from-estimate.test.tsx` [model]: **"after success the browser does not ask"** · **"after Discard the browser does not ask"** (P1-59).
  - `insurance-claim-sheet.test.tsx`: **"Back on an untouched preset form closes without asking"**. `one-time-payment-service-lines.test.tsx:363` — **change** the comment/assertion: **"a preset patient alone is not changed work"**.
  - One case each for the three unverified callers: **"a seeded date or preset patient does not arm the guard"** (add-xray, add-appointment, add-walk-in).
- [ ] **Step 2: Run and see the right ones fail** — `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/form-dirty-guard.test.tsx tests/unit/receive-payment-dialog.test.tsx tests/unit/wallet-topup-dialog.test.tsx tests/unit/payment-plan-sheet-from-estimate.test.tsx tests/unit/insurance-claim-sheet.test.tsx tests/unit/one-time-payment-service-lines.test.tsx`. Expected: FAIL for the right reasons (the scan finds 46 callers; the browser asks after success).
- [ ] **Step 3: Implement**: the hook's type, then the 46 callers (mechanical), then the Receive Payment `posted` flag, then the insurance and one-time sheets, then the wallet and plan sheets, then the three checked callers.
- [ ] **Step 4: Run the Step 2 commands again**, plus every portal test file that mounts one of the 46 forms (`cd portals && node node_modules/vitest/vitest.mjs run tests/unit/<file>` for each touched component's own test). Expected: all PASS.
- [ ] **Step 5: Gates** — `pnpm --filter portal typecheck` (this is what finds a missed caller) · `pnpm exec biome check` on the touched files.
- [ ] **Step 6: Breakage check:** (a) give `open` a default again; (b) drop the `posted` term; (c) put `!!patientId` back in the insurance sheet; (d) remove the clear-on-Discard in the wallet dialog. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — CLAUDE.md "`useFormDirtyGuard` (portal and HR) takes `open`: pass it wherever the form outlives its sheet…" becomes "requires `open`"; the register's *Fix* column (P2-23, P2-26, P1-59 — and Part 1's P1-59 row); one ledger line.

**Review Focus:** (1) a form with real unsaved work still asks before the tab closes; (2) the unload prompt is gone after Discard, after success, and on an untouched preset form; (3) no portal form lost its guard while `open` was threaded through.

---

### Task 8.14: The Settings clinical lists, the dental chart and the case page's words

Fixes **P2-08, P2-09, P2-10, P2-11** and **X4** (the stage dialog that says "permanently remove" about a soft
delete). Evidence: `fix8-survey-D2.md`. **Register corrected:** 1.17 — the Review stage the picker offers
(`STAGE_OPTIONS`, `add-stage-sheet.tsx:208`; `ReviewStageForm :1499-1657`) has free text only and uses **no**
lookup, so "Dental Review Items" feeds nothing a doctor can add (it is read only when an old Dental Review
stage is edited, :2024-2034); P2-09 — five Settings descriptions are wrong, not one (below).
**Decided (survey recommendations, owner may overrule):** the chart **stores FDI** and marks the row
`notation: 'fdi'`; rows with no marker are read as Universal (the walk's `["30"]` reads as FDI 46) — no data
migration, because Universal 1-32 overlaps FDI (11-18, 21-28, 31-32), so a blind rewrite is unsafe and the marker
decides; the clinic's chosen notation (`clinical:charting_preferences.notationSystem`, default `fdi`) only
changes how a tooth is **labelled**. The heading for plan-less stages becomes "Notes not tied to a treatment"
(dropped when a visit has only such stages). The "Dental Review Items" tab stays, with an honest description
(the owner may prefer to hide it: `settings-groups.ts:205,259`).

**Files:**
- Modify `portals/src/features/settings/components/clinical-lookup-section.tsx:73-83`: `useCallback(…, [type])` (drop the lint comment :82) and invalidate `queryKeys.settings.lookup(type)` after add / edit / delete (pickers in the same browser otherwise stay stale for up to 5 minutes, `use-lookup.ts:77`). Modify `portals/src/features/settings/pages/detail.tsx`: `key={cfg.type}` at :251 and `key="compliance-tags"` at :225 (a tab switch remounts: no frame of old rows, dialog state reset); descriptions at :56, :68, :86, :92, :105 (below). Modify `add-stage-sheet.tsx:279` (placeholder) and `clinical-preferences-section.tsx:86-89,113-116`.
- Modify `packages/utils/src/tooth-notation.ts` (+ `index.ts:135-145`): `universalToFdi`, `chartTeethAsFdi`.
- Modify `portals/src/features/patient-cases/components/add-stage-sheet.tsx`: `ChartSection` (:346-460) — `<Odontogram notation={LIB[useToothNotation().notation]}>` (the hook returns an object, `use-clinical-preferences.ts:38-46`) (the library prop is `"FDI"|"Universal"|"Palmer"`), `setSelectedTeeth(teeth.map((t) => t.notations.fdi))`, `teeth: cond.teeth.map((f) => \`teeth-${f}\`)`, labels through `toothLabel` (:397, :454); the edit load (:1788-1792) converts a marker-less chart to FDI in memory; the save (:1828) is `{ subType: 'chart', ...chartData, notation: 'fdi' }`; delete `UNIVERSAL_TO_INTERNAL` (:139-172). The `<SelectItem value="">` at :2077 (edit mode) uses a non-empty sentinel (Radix Select refuses an empty string) — the survey did not run it: write the test first, and leave the code alone if it already passes. The "None" selects at :2077 and :2132 read "None (not tied to a treatment)".
- Modify `portals/src/features/patient-cases/components/stage-detail-sheet.tsx:121-154,306-348` (delete the duplicate map; convert with `chartTeethAsFdi`; label with `toothLabel`; `case-print-sheet.tsx:13` uses it).
- Modify `backend/src/routes/patient-portal.ts:130-139` (`summarizeStage` — export it — joins `chartTeethAsFdi(data, c.teeth)`; the patient app "keeps FDI").
- Modify `portals/src/features/patient-cases/pages/case-detail-page.tsx`: delete `STAGE_META` (:75-87, nine keys; it lacks `presenting_complaint`, `history_of_presenting_complaint`, `past_medical_surgical_history`, `drug_history_allergies`, `social_history`) and use the exported `STAGE_LABEL` (`stage-detail-sheet.tsx:158-176`, already used by `case-print-sheet.tsx:102`); raw keys at :660 (tile tooltip), :707 (a dead banner) and the fallback :794-796 read as words; heading :783; the delete dialog :977-985.
- Create `portals/src/features/patient-cases/stage-labels.ts` (pure).
- Tests: see Step 1.

**Interfaces:**
- Produces `universalToFdi(tooth: number): number | null` (the inverse of `fdiToUniversal`, `tooth-notation.ts:36`).
- Produces `chartTeethAsFdi(chart: { notation?: unknown }, teeth: ReadonlyArray<string | number>): number[]` — `chart.notation === 'fdi'`: the numbers as they are; otherwise Universal → FDI; an unknown value is dropped.
- Produces `stageLabel(key: string): string` (`STAGE_LABEL[key]` or the key as words) and `visitGroupTitle(group: { planItemId: string | null; title?: string }, visitHasLinkedGroups: boolean): string | null` ("Notes not tied to a treatment" for a plan-less group beside a linked one; `null` — no heading — for a lone plan-less group; the item's name otherwise). "Unlinked" means "not attached to a plan item" (`planItemId` null, :770-783).
- The five wrong descriptions (replace exactly): presenting-complaints: "Options shown in the Presenting Complaint and History of Presenting Complaints stages." · drug-history-items: "Medicines the patient already takes, offered in the Drug History & Allergies stage." (and the placeholder "Select Prescriptions…" → "Select medicines…") · dental-review-items: "Feedback options for the old Dental Review stage. The Review stage no longer uses this list; entries appear only when an older Dental Review stage is edited." · ortho-treatments: "Treatments offered when a Review is recorded as Ortho (current / next); orthodontic patients only." · drug-frequencies: "The frequency choices offered when a doctor writes a prescription (for example Twice daily)." The preferences section's claim "every tooth label and picker" gains "the case dental chart" (true only after this task).
- X4 text: title "Remove stage"; description "This takes the stage off the case. The system keeps a record of who removed it and when." plus, for a prescription stage, "Stock already taken for it is not put back." (the route is a soft delete: `patient-cases.ts:1080-1120`; nothing is undone, the `prescriptions` rows and the stock stay, :887-914).

- [ ] **Step 1: Write the failing tests** (jsdom, DB-free unless stated)
  - `portals/tests/unit/settings-clinical-tabs.test.tsx` [model `settings-tab-guard.test.tsx`: mocks `@/lib/api-client` and `usePermissions`, renders `SettingsDetailPage` at `/settings/clinical?section=presenting-complaints`, `api.get` answering per URL]: **"switching to Past Medical shows its rows and none of the Presenting rows"** · **"Add on the second tab then lists the second tab (the last GET is /api/lookups/past-medical-history/all)"** · **"Edit and Delete on a shown row call the shown list's URL"** · **"each tab shows its description"** (the five texts above). `clinical-lookup-section.test.tsx`: **"re-rendered with another type loads that type"** · **"adding invalidates that list's query"**.
  - `packages/utils/src/tooth-notation.test.ts`: **"universalToFdi inverts fdiToUniversal for all 32"** · **"unmarked ['30'] reads as 46"** · **"marked ['11'] stays 11"** · **"an unknown value is dropped"**.
  - `portals/tests/unit/stage-chart-notation.test.tsx` [model `odontogram-notation.test.tsx`; a stub `react-odontogram` that calls `onChange([{ id: 'teeth-46', notations: { fdi: '46', universal: '30', palmer: 'LR6' }, type: 'molar' }])`]: **"marking 46 posts ['46'] and notation fdi"** · **"a v1 chart ['30'] shows 46 and an edit saves ['46']"** · **"a Palmer clinic sees LR6 but saves 46"**. Backend DB-free: **"the patient-app summary shows FDI for a v1 chart and for a marked one"** (`summarizeStage`).
  - `portals/tests/unit/stage-labels.test.ts` [model `route-access.test.ts`, pure]: **"every stage type the server accepts (`backend/src/routes/patient-cases.ts:29-50`) has a plain label"** (`estimate` is in `VALID_STAGE_TYPES` and missing from `STAGE_LABEL`: add it) · **"an unknown key reads as words"** · **"a lone plan-less group has no heading"** · **"a plan-less group beside a linked one is titled 'Notes not tied to a treatment'"**. `case-detail-page` jsdom: **"the delete dialog does not say 'permanently'"** · **"a prescription stage's dialog says stock is not put back"**. `add-stage-sheet` edit of a plan-less stage: **"opening Edit on a plan-less stage does not throw"**.
- [ ] **Step 2: Run and see the right ones fail** — `cd packages/utils && pnpm exec vitest run src/tooth-notation.test.ts`; `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/settings-clinical-tabs.test.tsx tests/unit/clinical-lookup-section.test.tsx tests/unit/stage-chart-notation.test.tsx tests/unit/stage-labels.test.ts tests/unit/case-detail-stage-dialog.test.tsx`; `cd backend && node scripts/dev-local.mjs vitest run tests/unit/patient-portal-stage-summary.test.ts`. Expected: new cases FAIL for the right reason (stale rows, Universal stored, raw key, "permanently").
- [ ] **Step 3: Implement**, smallest first: the settings tab fix and descriptions; the two `@denel/utils` functions; the chart (add, detail, print, patient app); the stage labels and the dialog text. Existing rows are untouched.
- [ ] **Step 4: Run the Step 2 commands again**, plus the files that already cover the touched components (`clinical-lookup-section.test.tsx`, `odontogram-notation.test.tsx`, the stage-sheet tests). Expected: all PASS.
- [ ] **Step 5: Gates** — typecheck `@denel/utils`, `backend`, `portal` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts` (the patient-app summary changed).
- [ ] **Step 6: Breakage check:** (a) put the `[]` dependency list back; (b) remove the `key`; (c) save Universal again; (d) make `chartTeethAsFdi` ignore the marker; (e) restore `STAGE_META`; (f) put "permanently" back. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — CLAUDE.md "Backend conventions": one line — case-stage chart teeth are FDI with `notation: 'fdi'`; unmarked rows are Universal and are read with `chartTeethAsFdi`; `project-docs/lookups_audit_report.md:54-61` (names stage components that no longer exist); register rows 1.17 (review claim), P2-08/-09/-10/-11 *Fix*; one ledger line.

**Review Focus:** (1) a chart saved before this task still opens and shows the right teeth; (2) a Palmer or Universal clinic labels teeth in its notation but stores FDI; (3) the patient app, the case print and the case page agree for the same stage; (4) switching Settings tabs never shows another list's rows or edits another list.

---

### Task 8.15: One visit, one case — the notes badge, the doctor's figures and the doctor's menu names

Fixes **P2-17, P2-28, P2-40** and three things the survey found: the doctor's Overview that counts an
in-chair patient nowhere (**X1**), the Create-estimate dialog whose Patient box asks for a patient it already
has — and whose picker, once used, makes the estimate **without the visit** (**X2**), and the menu names
(**X3**). Evidence: `fix8-survey-D2.md`. **Register corrected:** P2-17 — "Linked Plan: None" is also a
**display bug**: `GET /api/patient-cases/patient/:patientId` (`patient-cases.ts:68-126`) selects no `planId`, so
`patient-cases-tab.tsx:145-162` can never show a plan (the clinic-wide list, :313-383, does — which is why
CASE-00003 showed its plan there); P2-40 — prescriptions and plans are 0 because `doctors.userId` is NULL for
every doctor made by Add specialist (`lib/doctor-identity.ts:1-22`), so both counts are skipped
(`worklist.ts:547-558,559-570` are `doctorRow.userId ? query : 0`); the notes count reads the dead
`medical_records` table. **Decided (survey, recommendation taken):** there is **no case-to-visit column**
(`patient_cases` has no appointment column, `schema/clinical.ts:472-488`; stages carry `visitDate`), so "the
visit's case" is, with no migration, the patient's newest case with `status='open'`, `deletedAt IS NULL`,
`planId IS NULL` that was **created on the visit's day** (clinic date) **or has a live stage with that
`visitDate`**; the note rule is **write-side** (saving a stage completes the pending note) with no backfill
(nothing is live yet; dev rows clear when the doctor saves one more stage); **no menu is renamed** — the page titles are aligned with the sidebar names the code already has ("Medical Records", "Doctor Reports").

**Files:**
- Modify `backend/src/lib/patient-case-service.ts`: add `attachPlanToVisitCase` (below); **do not change `ensureCaseForPlan`** (`patient-case-numbers.test.ts` `holdNextNumber` :69-93 would adopt a plan-less case and two tests break). Callers: `backend/src/routes/worklist.ts:797` (in `POST /:id/confirm` :773-801; `visitDay` = the clinic date of `draft.appointmentId`'s visit, else today) and `backend/src/routes/treatment-plans.ts:682` (`/from-invoice`; `visitDay` there = the clinic date of the invoice's linked visit — `invoices.appointmentId` → the appointment's date — else the invoice's `issuedAt` clinic date). Leave `POST /api/treatment-plans` (:532) alone. Do **not** set `treatment_plan_items.patientCaseId` (a stage status change at `patient-cases.ts:1054-1058` would then rewrite estimate items).
- Modify `backend/src/routes/patient-cases.ts:570-606` (`POST /api/patient-cases` — the doctor's "New case"): before inserting, return the patient's newest **empty** open case of the clinic day — a shell a plan created: `status='open'`, `deletedAt IS NULL`, created today, no live `case_stages` — with `reused: true`; the UI toasts "Opened today's case CASE-…". Once a case has a live stage, "New case" creates a new one (a deliberate second case). The answer is `{ success: true, data: <case>, reused: true }`; both "New case" handlers (`patient-cases-tab.tsx:65-76`, `clinical-cases-tab.tsx:113-125`) toast "Opened today's case CASE-…" when `reused` and "Case created" otherwise; pressed twice, "New case" returns the same empty case (a double click is harmless). Tests: **"New case toasts 'Opened today's case' when the case was reused"** (both tabs) · **"New case pressed twice returns one case"**.
- Modify `backend/src/routes/patient-cases.ts:68-126` (add `planId` and `plan: { id, title }` through a left join of `treatmentPlans`, as :352-358) and `portals/src/features/patient-cases/components/patient-cases-tab.tsx:145-162` (show the plan's title; a click opens the plan sheet as `clinical-cases-tab.tsx:225-235` does, instead of "Plan Linked" plus an id toast).
- Modify `backend/src/lib/pending-medical-record-service.ts` (`completePendingMedicalRecords`) and `backend/src/routes/patient-cases.ts:819` (`POST /:id/stages`: call it after the insert when the saver resolves to a doctor row with `resolveDoctorIdForUser`, `lib/doctor-identity.ts:88`; a receptionist's or another doctor's stage leaves the note pending).
- Modify `backend/src/routes/dashboard.ts`: doctor stats (:135-189) — `pendingMedicalRecords` = **this doctor's** open rows, the cache key `dashboard:stats:doctor` (:147) includes the doctor, booked/arrived through `appointmentDayFigures` (created in Task 8.10), scoped with `resolveDoctorIdForUser`; `/upcoming-appointments` (:258-289) = this doctor's `scheduled|confirmed|checked_in|in_chair` from today (no `completed`; for a caller who is not a doctor — an administrator — it stays all doctors', as today) **[as built, controller ruling: every `LIVE_APPOINTMENT_STATUSES` (every pre-arrival status incl. `rescheduled`, plus checked in and in the chair), a doctor's own, everyone else sees every doctor's; the route also sends the patient `id` and `profileImage`]**; "Recent Medical Records" (:347-372, reads the dead `medical_records`) = the doctor's latest 10 live stages **[as built: a doctor's own, an administrator the clinic's, anyone else an empty list (final review; P2-117)]** (`case_stages` by his login: patient name, stage label, first complaint or diagnosis text) linking `/patients/:patientId/cases/:caseId`; type `portals/src/features/dashboard/types.ts:92-100`. Card texts `doctor-dashboard-content.tsx:92-98` ("Notes to write" / "Waiting for a note") and :127-134 ("Checkedin Appointments" → "Checked in").
- Modify `backend/src/routes/worklist.ts:404-585` (weekly): `resolveLoginUserIdForDoctor(db, doctorRow.id)` (`doctor-identity.ts:68`, already written) instead of `doctorRow.userId`; the name from the specialist when `userTable.name` is null.
- Modify `portals/src/features/activity/components/create-estimate-sheet.tsx:159` (`{!planId && !patientId && !appointmentId && (`) and `doctor-lens.tsx:208-212` (pass `patientId={estimateFor.patientId}`).
- Align the page titles with the sidebar entries the code already has — **no rename**: `portals/src/app/modules/clinical.tsx:28-34` keeps the label "Medical Records" and its link moves to `/clinical/cases` (today `/clinical/treatments`, the Estimates & Plans tab); `clinical/pages/clinical-page.tsx:25` title "Clinical" → "Medical Records" (tabs Cases, Estimates & Plans, Prescriptions); `app/modules/doctor-reports.tsx:14,22` keeps "Doctor Reports" and `doctor-reports/pages/index.tsx:103` (title "Reports") becomes "Doctor Reports"; optional: the patient-page sub-tab order Cases first (`medical-records-sub-tabs.tsx:6-23`). The walk saw "Treatments" and "My reports", which exist nowhere in `portals/src` or `dist` — W19 reads the labels on screen before the guide quotes a name.
- Tests: see Step 1.

**Interfaces:**
- Produces `attachPlanToVisitCase(db: DB, args: { planId: string; patientId: string; createdById?: string | null; visitDay: string }, nextNumber?: NextCaseNumber): Promise<EnsuredCase>` — order: (1) the case already pointing at the plan; (2) the patient's newest eligible case (rule above), adopted with `linkPlanToCase` (:121; its `planId IS NULL` guard makes a race safe); (3) `ensureCaseForPlan`.
- Produces `completePendingMedicalRecords(db: DB, input: { patientId: string; doctorId: string }): Promise<number>` (the UPDATE of `medical-records.ts:147`; returns the number of rows completed).
- Consumes (Task 8.10): `appointmentDayFigures(rows): { booked: number; arrived: number }`.
- **Order:** after Task 8.1 — `POST /:id/confirm` (`worklist.ts:656-868`, plus `createEstimateDraft` and `issueInvoice`) is edited there; this task touches only :797-801 of it, so re-read the block first.

**The rules (what the tests pin):** a plan made from an estimate joins the doctor's open case of the visit day (one case, holding the plan); with none it opens one as today; a case that already holds a plan is not reused; a closed, deleted or older case with no stage that day is not adopted. **The reverse order too:** if reception confirmed first (the plan made its own, empty case), the doctor's "New case" returns that empty case of the day instead of inserting a second one — the walk's two-case symptom, reversed. A visit has its note once its own doctor saved any live case stage for that patient (a visit note is a `review` stage, a prescription a `prescription` stage; both in `case_stages`, written at `patient-cases.ts:819-830`). The weekly report counts, for the week: **notes** = live `case_stages` by that login with `visitDate` in the week and type not `prescription` / `treatment_plan`; **prescriptions** = live `prescription` stages (one per document, as the Prescriptions tab lists them) with `visitDate` in the week (the same field as notes); **plans** = `treatmentPlans.createdById` = the login with `createdAt` in the week; **"estimates invoiced"** (`worklist.ts:529`) counts only visits that went through an estimate, not visits a walk-in or Create invoice stamped `invoiced` (Task 8.1) — use `requiresEstimate = true` together with `estimateStatus = 'invoiced'` — walk-ins and Create invoice set no `requiresEstimate` (`walk-in-service.ts:147-158`); **accepted** = `acceptedAt IS NOT NULL` or status accepted / in_progress / completed (a plan from an estimate is `status: 'created'` with `acceptedAt` set, `worklist.ts:781-782`, which the old test missed).

- [ ] **Step 1: Write the failing tests**
  - DB-backed, one file at a time [models `patient-case-numbers.test.ts`, `estimates-clinical-access.test.ts`, `patient-cases-permissions.test.ts`, `admin-v1-pending-mr.test.ts`]: **"confirm joins the patient's open case of the visit day: one case, it holds the plan"** · **"two eligible cases → the newest is adopted"** · **"New case after reception confirmed first returns the empty case the plan made"** · **"New case after the first case has stages creates a new case"** · **"no open case: confirm opens one as today"** · **"a case that already holds a plan is not reused"** · **"a closed, deleted, or older case with no stage today is not adopted"** · **"GET /api/patient-cases/patient/:id returns planId and the plan title"** · **"the visit's doctor saving a stage completes the pending note and the day-sheet stops badging it"** · **"a receptionist's stage leaves it"** · **"another doctor's stage leaves it"** · **"the doctor's stats count only his own open rows"** · **"doctor stats count only my appointments; an in-chair visit is counted"** · weekly [doctorA specialist-sourced, doctorB user-sourced]: **"a specialist-sourced doctor's week counts his prescription stage and the plan from his estimate"** · **"a user-sourced doctor's too"** · **"notes count stages, not the old table"** · **"another doctor's stages are not counted"** · **"a walk-in invoice does not raise 'Estimates invoiced'"** · **"/from-invoice attaches to the case of the invoice's visit day"** · **"/upcoming-appointments lists every doctor's visits for an administrator"**. Existing `estimates-clinical-access.test.ts:739-753` (expects `caseId` truthy) stays true.
  - Portal jsdom: **"the Overview card reads 'Notes to write'"** · **"Recent Medical Records lists the doctor's stages and links to the case"**; `create-estimate-sheet.test.tsx`: **"opened with an appointment and no patientId shows no Patient box and sends the visit-linked estimate"** (the existing file always passes `patientId`); `patient-cases-tab` **"shows the plan's title and opens it"**; `doctor-menu-names.test.tsx` [style of `commission-wording-guard.test.ts` and `consent-routes.test.tsx:120`, which reads a module's `navItems`]: **"the sidebar entries are Medical Records (to /clinical/cases) and Doctor Reports"** · **"each page title matches its sidebar entry"**.
- [ ] **Step 2: Run and see the right ones fail** — `cd backend && node scripts/dev-local.mjs vitest run tests/integration/<file>` for each DB-backed file named, **one at a time**, `residue-check.cjs` after each; `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/create-estimate-sheet.test.tsx tests/unit/doctor-dashboard-content.test.tsx tests/unit/patient-cases-tab.test.tsx tests/unit/doctor-menu-names.test.tsx`. Expected: FAIL (two cases, badge stays, zeros).
- [ ] **Step 3: Implement**, in this order: `attachPlanToVisitCase` + callers + the list's `planId`; `completePendingMedicalRecords` + the stage route; the dashboard routes and cards; the weekly report; the estimate dialog; the menu names.
- [ ] **Step 4: Run the Step 2 commands again.** Expected: all PASS.
- [ ] **Step 5: Gates** — typecheck `backend`, `portal` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts` (two list/summary responses grew).
- [ ] **Step 6: Breakage check:** (a) make `attachPlanToVisitCase` ignore `planId IS NULL`; (b) drop the visit-day condition; (c) complete the note for any doctor; (d) read `doctorRow.userId` again in the weekly report; (e) count only `scheduled` + `completed` again; (f) put `!appointmentId` out of the Patient-box condition. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — CLAUDE.md: one line under "Backend conventions" — the doctor's Overview and weekly report resolve the login with `resolveLoginUserIdForDoctor`; the register's *Fix* column (P2-17, -28, -40); the walk's sidebar names are rechecked in the browser (see Review Focus); one ledger line.

**Review Focus:** (1) a doctor with two open cases the same day (a deliberate second case) gets the plan on the newest plan-less one, not a surprise third; (2) the weekly report never counts another doctor's work; (3) **the walk saw the sidebar entries "Treatments" and "My reports", but neither string exists in `portals/src` or the built `portals/dist`** (the survey could not find where they came from) — the re-check reads the labels on screen; if the browser still shows them, the source is found with the browser's DOM before the guide quotes any name.

---

### Task 8.16: The prescription a pharmacy accepts, and the orthodontic consent form leaves the app

Fixes **P2-18** (owner answer 5: **all of it**) and **P2-39** (answer 8: the Denel wording comes from the
owner; the Framada form leaves the app now). Evidence: `fix8-survey-D2.md`. **What the printed prescription
carries:** the clinic block (name and logo as today, **address and phone from Clinic Info**), the date written
plainly ("10 Nov 2026", no seconds, the **prescription's own** date), the patient (name, **age**, patient ID), each
drug with dose, frequency, duration and **quantity**, "Prescribed by: Dr. X", **"Reg. No.: <number>"** (when empty
the label stays with a blank line to write by hand — never omitted, no on-screen warning), **"Signature / stamp:
______"**, and **no "Powered by"** footer. **Decided (survey recommendations):** the registration number is a new
nullable column on **`specialists`** (the `doctors` row may not exist yet; the doctor has no Specialists menu, so
an administrator types it (the Specialists page is a portal page, and HR administrators have no portal access) — the owner supplies each number); quantity is real for **every** drug (the box is enabled; printed as a number, no unit text): an inventory-linked drug keeps its default 1, a free-text drug starts **empty**, and saving the prescription **requires a quantity of at least 1 for every drug** — so a pharmacy never reads a default "1" the doctor did not choose; stock is still taken only for inventory-linked drugs.

**Files:**
- Create `backend/migrations/0246_specialist_registration_number.sql` + journal entry: `ALTER TABLE "specialists" ADD COLUMN IF NOT EXISTS "registration_number" text;` (additive, nullable; not a table Better Auth reads, so no mandatory `SET LOCAL lock_timeout`; `migrate.mjs` sets 15 s). Modify `backend/src/db/schema/specialists.ts:26`. **Apply gate:** as in Task 8.3 — the implementer stops after the file, journal entry and Drizzle edit; the controller applies the migration (owner told first) before the DB-backed tests run.
- Modify `backend/src/routes/specialists.ts`: `SpecialistPatchSchema` (:76-106) allow-lists `registrationNumber: z.string().trim().max(60).nullish()`; store `''` as `null` (:698-710); `GET /api/specialists/:id` already spreads the row (:246-253). Who may edit: `specialists:update` only (`refuseLoginAction` runs only for `isActive`, :673-696, and a number is not a login field).
- Modify `portals/src/lib/actions/specialists.ts:6-43` (`Specialist` type), `portals/src/features/specialists/components/edit-specialist-sheet.tsx:38-46,64-74,185-195` (a "Registration number" field; hint in `specialist-form-copy.ts`: "Printed on this doctor's prescriptions. Leave empty if not yet known."), and a `Field` in `IdentityStep` (`specialists/pages/detail.tsx:513-522`).
- Modify `backend/src/routes/patient-cases.ts:229-267` (per patient: it has no patient object) and :387-446 (all): both return `patient: { id, name, patientId, dateOfBirth }` and `prescriber: { name, registrationNumber }` from scalar subselects on `specialists.user_id = case_stages.createdById` (no join fan-out; `COALESCE` with `doctors.licenseNumber` for seed-shaped doctors; the name prefixed "Dr." as `doctors.ts:90`). Select **two columns only**, never the row (TIN, commission). Drop the injected patient in `patient-prescriptions-tab.tsx:70-75`.
- Modify `portals/src/shared/utils/prescription-print.ts` (rewrite the template; `generatePrescriptionReceipt(data, autoPrint, existingWindow?)` takes an optional window like `receipt.ts:134-141` so it can be tested; `escapeHtml` from `shared/utils/receipt-display.ts:43` on every dynamic value — today all are unescaped, :131-169; the `className=` inside an HTML string at :154 leaves the drug list without borders; remove "Powered by" :185-189) and its one caller `features/clinical/components/clinical-prescription-sheet.tsx:80-92` (today `generatedAt: new Date().toLocaleString()` — the P2-05 defect, and it prints the print time; clinic phone/address come from `VITE_CLINIC_*` that nobody sets).
- Modify `portals/src/features/patient-cases/components/add-stage-sheet.tsx:1333,1336,1202,1214,1238` (the Quantity box is enabled for every drug, label "Quantity to dispense"; an inventory-linked drug keeps its default 1, a free-text drug starts empty, and saving refuses a drug without a quantity ≥ 1: "Enter the quantity to dispense for <drug>"; **regions only** — Task 8.14 edits other parts of this file) and verify `stage-detail-sheet.tsx:458-505` (`PrescriptionDetail` reads `data.Prescriptions` while the form saves `data.medications`, :1224 — if a new prescription stage shows an empty card on the case page, fix the reader).
- Modify `packages/utils/src/date.ts`: `ageInYears(dob: Date | string | number, asOf?: Date | string | number): number | null` (whole years; five ad-hoc copies exist in `features/patients`, two divide by 365.25 — not touched).
- Consent: modify `portals/src/features/ortho-consent/pages/ortho-consent-content.tsx:68-76,138-141` (delete the button and `handleDownloadTemplate`); delete `portals/public/ortho-consent-template.pdf` (the Framada form), **the six page files of the same form in `portals/public/PDF/` — `cover.pdf` and `1.pdf` to `5.pdf`** (the cover reads "FRAMADA DENTAL CLINIC — ORTHODONTIC INFORMED CONSENT FORM" with a model's photo; the pages carry Framada's phones, framadadental.com and "© 2025 Framada Dental Clinic"; nothing in `portals/src` references them, so without this they stay downloadable at `/PDF/cover.pdf` from the deployed site and owner answer 8 would not be met) and the unreferenced `portals/public/ortho-consent-form-template.txt` (`reports/dist/PDF/cover.pdf` is build output, not source). Under the heading one muted line: "The clinic's consent form is not set up yet. Upload each patient's signed form below." (the list and the upload stay). Not cached by the service worker (`vite.config.ts:11-16`). Later home for the Denel form: Settings → Consent Templates (`consent_templates`, `type` ortho, PDF in private storage; it has no consumer today; the doctor lacks `compliance`, so reading it needs a small route under `ortho_consent:read`) — the owner's wording decides; not built here.
- Tests: see Step 1.

**Interfaces:**
- Consumes the `@denel/utils` `formatDate` (en-GB, clinic zone) that the receipt fix also uses; the prescription's own `stage.createdAt` goes through it (never the print time). Consumes `useBranding()` (`lib/branding-context.tsx:97`: `name`, `phones[0]`, `address` — the Clinic Info data the receipt prints, `receipt.ts:105-112`); an empty address or phone leaves its line out (whether Clinic Info already holds them is **not determined** here: it is in "Not code").
- Produces the `prescriber` / `patient` fields above on both prescription-stage endpoints, `ageInYears`, and the `registrationNumber` field on the specialist. `getDrugs` (`clinical-prescription-sheet.tsx:52-62`) carries each drug's quantity into the print.

- [ ] **Step 1: Write the failing tests**
  - `portals/tests/unit/prescription-print.test.ts` [model `receipt-print.test.ts`: a stand-in window, DB-free]: **"prints each drug's quantity"** · **"prints age and patient ID"** · **"prints the registration number, or a blank line when none"** · **"has a signature line and no 'Powered by'"** · **"the date reads 10 Nov 2026, no seconds"** · **"typed text is escaped"** · **"address and phone come from Clinic Info; an empty one leaves its line out"**.
  - `packages/utils/src/date.test.ts`: `ageInYears` — **"on a birthday"** · **"the day before"** · **"a leap day"**.
  - Backend DB-backed [model `specialist-sync.test.ts`; one file at a time]: **"PATCH saves registrationNumber trimmed and '' clears it"** · **"prescription-stages returns prescriber and dateOfBirth for a specialist-sourced doctor"**; DB-free migration test [model `plan-flexible-migration.test.ts`]: **"the migration is additive, IF NOT EXISTS, and in the journal"**.
  - Portal jsdom: `edit-specialist-sheet` **"shows and saves the Registration number"**; `add-stage-sheet` **"the Quantity box is enabled for a drug not linked to inventory and saves its value"** · **"saving is refused while a free-text drug has no quantity"** · **"getDrugs carries each quantity into the print"**; `stage-detail-sheet` **"a new prescription stage's card lists its drugs"** (red first only if the reader is wrong); `ortho-consent-links.test.tsx:123-133` stays green (it scans `href=` / `to=` strings starting `/ortho-consent`: write none) and gets **"the page offers no template download"** · **"says the form is not set up"**. A new guard `portals/tests/unit/no-framada-consent-files.test.ts` (file-system based): **"portals/public holds no PDF folder and no ortho-consent template"** · **"no text file under portals/public names Framada"**.
- [ ] **Step 2: Run and see the right ones fail** — `cd packages/utils && pnpm exec vitest run src/date.test.ts`; `cd portals && node node_modules/vitest/vitest.mjs run tests/unit/prescription-print.test.ts tests/unit/edit-specialist-sheet.test.tsx tests/unit/add-stage-sheet-prescription.test.tsx tests/unit/ortho-consent-links.test.tsx`; `cd backend && node scripts/dev-local.mjs vitest run tests/unit/registration-number-migration.test.ts`, then alone `tests/integration/specialist-sync.test.ts` and the prescription-stages file (`residue-check.cjs` after each). Expected: new cases FAIL for the right reason.
- [ ] **Step 3: Implement** the Files above: migration and route, the two endpoints, the specialist screens, `ageInYears`, the print, the Quantity box, the consent page.
- [ ] **Step 4: Run the Step 2 commands again.** Expected: all PASS.
- [ ] **Step 5: Gates** — typecheck `@denel/utils`, `backend`, `portal` · `pnpm exec biome check` on the touched files · `pnpm audit:contracts` (two responses grew; the specialist body gained a key).
- [ ] **Step 6: Breakage check:** (a) print the Universal-era `Powered by` footer again; (b) drop `escapeHtml` from one field; (c) make an empty registration number omit its line; (d) disable the Quantity box for unlinked drugs again; (e) join `specialists` in a way that fans out rows; (f) put the template button back. Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — Chapter 1's Add specialist section gains the "Registration number" box (Task 9 Step 0); the register's rows 2.20 / P2-39 and `production-walkthrough-plan.md:1232` (the button is gone); P2-18 *Fix*; one ledger line.

**Review Focus:** (1) a prescription for an unlinked (free-text) drug prints its quantity and takes no stock; (2) a doctor with no registration number prints a blank line, not "null" or nothing; (3) the printed prescriber is the doctor who **wrote** the stage, not whoever prints it; (4) nothing a user types can break out of the print window's HTML.

---

### Task 8.17: A patient cannot be renamed to a name another patient already has

Fixes **P2-47** (added 2026-11-11, after the walk: the owner asked how the same-name refusal works, the answer showed that it holds only when a patient is **added**, and the owner said "Fix this"). Evidence: `backend/src/routes/patients.ts:1020-1027` is the only place the rule is applied (`POST /`: inside a transaction that holds `pg_advisory_xact_lock(hashtext(LOWER(name)))`, `LOWER(name) = LOWER(input)` against every patient, archived ones included; answer 400 `A patient with the name "…" already exists.`); `PATCH /:id` (`:1097-1165`) updates the row without looking at the name. The staff edit route is the **only door that changes a patient's name**: the patient app's `PATCH /api/patient-portal/profile` accepts only phone, e-mail, address, occupation, emergency contact and photo (`patient-portal.ts:318-326`), and archive, restore and app access write other columns. Left alone on purpose: `routes/website-bookings.ts:366` (an online booking makes a one-time patient; a refusal there would tell an anonymous visitor that a patient of that name exists), `routes/ledger-adjustments.ts:938-950` (it already looks the name up and reuses that patient), `routes/sync.ts` (a database-to-database tool).
**Decided (owner, 2026-11-11: "Fix this"; the rule itself is unchanged — the WHOLE name, capitals ignored, nothing else compared):**
1. A rename is refused exactly where an add is: another patient, active or archived, already has that name (capitals ignored). The answer is 400 with the same sentence and **nothing is written** — no update, no tag change, no audit row.
2. **The patient's own current name never counts.** The edit form sends the stored name back on every save, and the database may already hold two patients with one name (imported or older rows): they must stay editable, and a change of capitals alone is allowed. The comparison is made by the database (one `LOWER`, no JavaScript lower-casing): another patient's name counts only when this patient's own stored name does not already match the new one.
3. One place decides: a shared helper serves the add route and the edit route with the same lock key, so an add and a rename of the same name, or two renames to one name, take turns — the second finds the first and is refused.
4. No portal change expected: the edit sheet already shows the server's sentence when a save fails (`edit-patient-sheet.tsx:219-226,382-386`, through `apiErrorMessage`); the task proves it with a test and changes the sheet only if the test shows it does not.
5. Spaces are **not** normalised (the add route does not trim either: "Kofi  Mensah" and "Kofi Mensah" are different names today). That stays; making names equal ignoring spaces would change the add rule too and is left to the owner (register P2-47).

**Files:**
- Create `backend/src/lib/patient-name.ts`: move `DuplicatePatientNameError` there from `routes/patients.ts:980-987` and add `claimPatientName(tx: DB, name: string, exceptPatientId?: string): Promise<void>` — `SELECT pg_advisory_xact_lock(hashtext(LOWER(${name})))`, then the conflicting-name `SELECT` (the raw-SQL style of today's check; with `exceptPatientId` it adds `AND NOT EXISTS (SELECT 1 FROM patients s WHERE s.id = ${exceptPatientId} AND LOWER(s.name) = LOWER(${name}))`), and throws `DuplicatePatientNameError(existingName)`. It takes a **transaction** handle (the lock belongs to the transaction).
- Modify `backend/src/routes/patients.ts`: `POST /` (:1019-1030) calls `claimPatientName(tx, data.name)` in place of its inline lock and select — its refusal, its answer and everything after it unchanged; `PATCH /:id` (:1097-1165): when the body carries a `name`, run `claimPatientName(tx, data.name, id)` and the `UPDATE … RETURNING` in ONE `db.transaction` (the returned row feeds the rest of the handler as today); a `DuplicatePatientNameError` answers 400 `{ error: 'A patient with the name "…" already exists.' }` before the tag sync and the audit row. A body with no name keeps today's single update.
- Docs: CLAUDE.md "Backend conventions that tests enforce": one bullet — a patient's name is unique (the whole name, capitals ignored, archived patients included; `claimPatientName` in `lib/patient-name.ts` is the one place that decides it, for adding and renaming; the patient's own current name never counts, so older duplicates stay editable); the header comment of `backend/tests/integration/patient-create-name-race.test.ts` (it names the route as the owner of the check).
- Tests: see Step 1.

**Interfaces:** Produces `claimPatientName` and `DuplicatePatientNameError` (`lib/patient-name.ts`). Consumes nothing from another task. **Order:** built right after Task 8.1 and before 8.2 (the only shared file is `routes/patients.ts`, in different handlers).

- [ ] **Step 1: Write the failing tests** — DB-backed, HTTP level through `patientsApp`, committed fixtures, modelled on `backend/tests/integration/patient-create-name-race.test.ts` (patients named `IT …` are swept by `sweepLeakedFixtures`), in the new file `backend/tests/integration/patient-rename-name.test.ts`: **"renaming a patient to another patient's name is refused with the sentence, in any capitals, and changes nothing"** (name and `updatedAt` as before, no audit call, tags untouched) · **"a rename to a name nobody has works"** · **"a change of capitals alone on its own name works"** · **"a patient who already shares a name with another can still be edited when the name is sent back unchanged"** · **"renaming to an archived patient's name is refused"** · **"a body with no name edits as before"** · **"two renames to the same free name at the same time: one 200, one 400"** (force the interleave as the model's third test does) · **"adding a patient with the name another patient was just renamed to is refused"**. The existing create tests stay green **unedited** (the refactor changes no behaviour). Portal, jsdom: look in `portals/tests/unit` for a test of a failed save in the edit-patient sheet; if none shows the server's sentence on screen, add **"the edit sheet shows the server's sentence when the name is taken"** next to the nearest edit-patient-sheet test.
- [ ] **Step 2: Run and see the right ones fail** — `cd backend && node scripts/dev-local.mjs vitest run tests/integration/patient-rename-name.test.ts`, then `node scripts/dev-local.mjs node "C:\Users\Melarc.py\.claude\projects\e--Projects-Denel\memory\tools\residue-check.cjs"` (one DB file at a time). Expected: the refusal and race cases FAIL with a 200 (the rename is accepted); the others already pass.
- [ ] **Step 3: Implement** the helper, the add route's use of it, then the edit route.
- [ ] **Step 4: Run Step 2 again, plus** `tests/integration/patient-create-name-race.test.ts`, any existing test of `PATCH /api/patients/:id` (Grep `tests/` for the route) and the portal file if one was added. Expected: all PASS.
- [ ] **Step 5: Gates** — `pnpm --filter backend typecheck` (and `portal` if touched) · `pnpm exec biome check` on the touched files · `pnpm audit:contracts` (no route shape changes).
- [ ] **Step 6: Breakage check:** (a) remove the check from the edit route; (b) drop the `NOT EXISTS` own-name clause (older duplicates become uneditable, a change of capitals is refused); (c) compare without `LOWER` (capitals slip through); (d) remove the advisory lock from the helper (the interleave test must go red); (e) write the update before the check (a refused rename still changes the row). Each must be CAUGHT.
- [ ] **Step 7: Docs and record** — the CLAUDE.md bullet and the test header above; the register's *Fix* status (P2-47); one ledger line.

**Review Focus:** (1) a refused rename leaves the patient exactly as it was — row, tags, audit; (2) a patient with an older duplicate name still saves other changes; (3) the add route behaves exactly as before — same sentence, same lock key; (4) two people renaming at once cannot both win.

---

### Task 8.18: The owner's eight decisions, built

Fixes **P2-81, P2-84, P2-86, P2-89, P2-97, P2-104, P2-128 and P2-130**: the eight register rows marked "decision" at the end of the final review. The controller put each one in plain words with the options, what each costs and a recommendation (2026-11-14, as two question dialogs); the owner took the recommended option on seven and typed an answer of their own on the bell. No migration. Built as two parallel Sonnet batches with disjoint files: **D1** (money and access: the P2-81 safety net, P2-84, the lab reads of P2-86) and **D2** (visits, texts and screens: P2-97 with P2-128, P2-89, P2-104, P2-130).

**Decided (owner, 2026-11-14):**
1. **P2-81, Insurance: "safety net now".** Insurance stays OFF at go-live. Built now: (a) credit from an **unpaid** insurance claim is not refundable: the refund list shows only the refundable part and `postRefund` refuses more, with a sentence that says how much is held back and why (refundable = the wallet minus that patient's claims that have a wallet credit and are not yet reconciled, never below 0; once a claim is reconciled its credit is refundable); (b) only an Administrator records what the insurer paid (`PATCH /api/insurance/reconciliation/:id`, 403 `ADMINISTRATOR_ONLY`), and the reconcile screen's control is not offered to anyone else; (c) switching Insurance **on** in Settings → Module Visibility asks first, in plain words (agree with the accountant how claims are counted; a payment taken by the Insurance method is counted as money received although the insurer has not paid). **Not built, left to the accountant for when insured patients are first taken:** whether an insurance-method payment is money received (the advice to give: a claim is money owed, counted when the insurer pays) and the two-doors caution (the Insurance payment method posts DR 1210 / CR 1200, a claim entry posts DR 1210 / CR 2200 and credits the wallet; nothing stops one treatment going through both). CLAUDE.md's go-live line says so.
2. **P2-84, Financial Records import.** `POST /api/financials/import` asks `financial_records:create` (the page's own module: today only the Administrator; an accountant can be given it in Access Management) instead of `payments:create` (the receptionist's). `financial_records` is the parent of `payments` in the module hierarchy, so a holder of the parent still passes.
3. **P2-86, two reads.** The totals of `GET /api/reports/daily-payments` stay readable by every `reports:read` holder, the doctor role included (decided: keep; the doctor already holds `analytics:read`, whose Executive Overview shows the takings, and reads submitted reports; the ROWS stay `payments:read` only). The lab reads `GET /api/labs/cases/expense-ready` and `/cases/:id` return NAMED patient and vendor columns, only what their screens read (no policy question; the controller's call).
4. **P2-97, a real move re-arms the reminder stages.** When `PATCH /api/appointments/:id` really moves a visit (the date differs to the minute and the result is still pre-arrival: the same test as Task 8.8's past-time rule) the visit's `appointment_type_reminder_sends` rows are deleted in the same transaction, so its 24-hour and 2-hour stages run for the new time. A stage whose moment has already passed for the new time stays silent (the stage query only takes a visit inside its 15-minute window), so nothing is sent at the moment of the move; a patient who had already had a reminder may get one more real text. A save that re-sends the same time is no move.
5. **P2-89, the reminder-link page.** `GET /api/appointment-workflow/public/confirm/:token` answers `greetingName`, `aboutName` and `doctorName` as `null` once `alreadyActed` (the visit has begun, ended, been cancelled or passed); while the visit is still to come nothing changes. The key set stays the same.
6. **P2-128, a real move clears the old Yes.** The same move clears `confirmationResponse` and `confirmationRespondedAt` (the link and its token stay; `confirmationSentAt` is history and stays), so the Overview's "unconfirmed tomorrow" lists the moved visit again and the same link can confirm the new time.
7. **P2-104, the receptionist's Overview** draws the doctor's "upcoming appointments" card from the list it already loads (the next five visits across all doctors; each opens the patient).
8. **P2-130, the bell.** The owner typed: "Only Reception, the front desk prepares for arrivals". Read literally (a ruling, in the ledger): the receptionist **role** only, by the test the portal already uses to give her her Overview (`roleId === 'receptionist'` and not an administrator); administrators and doctors do not hear it and do not poll for it. The route stays open to every `appointments:read` holder (the bell is a notification audience, not an access boundary).

**Files (D1):** `backend/src/lib/payment-service.ts` (`postRefund`, `getPatientsWithCredit`), a new `backend/src/lib/refundable-credit.ts`, `routes/payments.ts` (the refund routes only), `routes/insurance.ts`, `routes/financials.ts`, `routes/labs.ts` (the two reads); portal: `features/settings/components/module-visibility-section.tsx`, `features/payments/pages/refunds.tsx` with its action type, `features/insurance/components/reconcile-entry-sheet.tsx`, whatever draws the Financial Records import (if anything does), the lab screens that read the two payloads. **Files (D2):** `backend/src/routes/appointments.ts` (the PATCH), a new `backend/src/lib/visit-move.ts`, `routes/appointment-workflow.ts` (the public GET); portal: `features/dashboard/components/receptionist-dashboard-content.tsx` (and the dashboard page only to share the receptionist test), `features/appointments/components/appointment-alert-monitor.tsx`, the page behind `/c/:token` if it needs a branch for missing names. Tests are new or updated files only. The briefs are `task-8.18-D1-brief.md`, `task-8.18-D2-brief.md` and `task-8.18-parallel-rules.md` in the ledger folder.

**Review Focus:** (1) nothing refundable is held back and nothing held back is refundable: a patient with their own deposit and an unpaid claim, before and after the claim is reconciled; (2) the receptionist can still raise a claim but cannot record the insurer's payment, and an Administrator can do both; (3) a visit's reminder rows, answer and link survive every save that is not a move; (4) the names are gone from a spent link and present on a live one; (5) no browser but the receptionist's polls the alerts route.

**As built (2026-11-14, two batches, an independent review, one fix round and a scoped re-review, all approved; no migration).** Everything above is built. Added by the review and the controller: the **server** returns a moved `confirmed` visit to `rescheduled` (not the Edit form: it covers old tabs and every client); the bell's hook reads the layout's permissions payload (no second fetch); a lock-order guard test for `postRefund`; the refusal sentence says why credit is held back; five reads that sent whole `specialists` rows (TIN, payout accounts, commission rates) now send named columns (invoice lines, patient reminders, the two appointment reads, the dashboard's upcoming list); the portal's `typecheck:tests` (a hard CI gate) was fixed in three older test files; the reports app's Overview no longer throws for a specialist-made doctor. Left and registered: register P2-134 to P2-143 (claim credit can still pay invoices, the unlocked wallet write in the insurance POST/DELETE, the partial-payment note, low whole-row reads).
Extra walk-again rows: W44 below.

---

### Task 8, closing sections: coverage, walk-again list, what is not in this round, what is not code

#### Coverage: every problem, every owner answer, one task and one pinning test

| Problem | Task | Pinned by (a test named in that task) |
|---|---|---|
| P2-01 Overview zeros | 8.10 | "the receptionist role gets her overview and never requests /stats"; "a null stats read shows 'Not available to you', not 0" |
| P2-02 Delete offered, refused | 8.10 | "no Delete without patients:delete / medical_records:delete / xrays:delete, by item kind" |
| P2-03 reminder page "Hi !" | 8.9 | "greets by name; never 'Hi !'; shows the logo image, not the wallet" |
| P2-04 past booking accepted | 8.8 | "a scheduled booking 2 hours ago is refused 400 APPOINTMENT_TIME_PAST and inserts nothing" |
| P2-05 receipt date | 8.5 | `formatReceiptDate('2026-11-10T18:05:00Z')` = `10 Nov 2026, 18:05`; "day 3 and day 13 print as dates" |
| P2-06 preview ≠ sent text | 8.9 | "the confirmation text names a specialist-sourced doctor" |
| P2-07 raw type, Google block | 8.8 | "the title reads 'Check-up — Efua'…"; "a non-admin never calls getAppointmentSyncStatus" |
| P2-08 Settings tabs show the previous list | 8.14 | "switching to Past Medical shows its rows and none of the Presenting rows" |
| P2-09 wrong descriptions | 8.14 | "each tab shows its description" |
| P2-10 chart stores Universal | 8.14 | "marking 46 posts ['46'] and notation fdi"; "a v1 chart ['30'] shows 46…" |
| P2-11 raw stage key, "Unlinked Stages" | 8.14 | "every stage type the server accepts (`backend/src/routes/patient-cases.ts:29-50`) has a plain label"; "a lone plan-less group has no heading" |
| P2-12 "Taken by" blank | 8.4 | "Taken by lists 'Dr. Mensah' from user.name; choosing it saves 'Doctor: Dr. Mensah', never an id" |
| P2-13 X-ray never charged | 8.4 | "POST / PATCH store xrayTypeId"; "AddXraySheet shows 'Charged GH₵40.00' / 'Nothing was charged'" |
| P2-14 "12:00 AM", stale counter | 8.4 | "after the sheet saves, the today-count query is requested again"; "a row captured at midnight shows its date and the upload time" |
| P2-15 check-in fee is credit | 8.1 | "check-in with lines → a paid invoice and an allocated payment…"; "paid in full → invoice paid, payment unallocatedAmount 0…" |
| P2-16 no commission | 8.3 | "a walk-in line with no specialistId accrues the visit doctor's default at issue"; "a Consultation (earnsCommission=false) line accrues nothing for a doctor with no link" |
| P2-17 two cases | 8.15 | "confirm joins the patient's open case of the visit day: one case, it holds the plan"; "New case after reception confirmed first returns the empty case the plan made" |
| P2-18 prescription | 8.16 | the seven `prescription-print.test.ts` cases (quantity, age and ID, registration number, signature line, plain date, escaping, clinic block) |
| P2-19 lab price ignored | 8.4 | "service-catalog returns clinicPrice…"; "an offering with clinicPrice 90000 and cost 40000 fills Patient charge 900.00" |
| P2-20 reception sees lab cost | — | owner: keep, no change (register) |
| P2-21 statement | 8.6 | "the acceptance rows give the exact lines, effects, running balance and totals — both variants" |
| P2-22 internal note on the invoice | 8.6 | "note 'secret' gives description null and internal_note 'secret'" |
| P2-23 "Leave site?" after success | 8.13 | "after a posted payment (the receipt showing) the browser does not ask"; wallet top-up and plan sheet "after success…" |
| P2-24 completed visits vanish | 8.8 | "a completed visit is listed under Done with no menu"; "Mark completed asks first; Keep open sends nothing" |
| P2-25 texts address the child | 8.9 | "a child fixture gives the exact new sentence" (welcome, booking, reschedule, confirm link, payment, plan, lab); `text-audience` cases |
| P2-26 Back asks on an untouched form | 8.13 | "Back on an untouched preset form closes without asking" |
| P2-27 no way to bill a visit without an estimate | 8.1 | "issues, links and stamps the visit invoiced"; "Create invoice shows by the rule and not otherwise" |
| P2-28 "Note pending" never clears | 8.15 | "the visit's doctor saving a stage completes the pending note and the day-sheet stops badging it" |
| P2-29 raw log line in notes | 8.8 | "the no-payment note reads 'Checked in without payment: follow-up, covered (Name, …)' and has no ISO string" |
| P2-30 walk-in leaves its invoice open | 8.1 | "with an invoice the first card opens the Receive Payment stub with invoiceId…; One-time is never rendered"; "the walk-in invoice carries appointmentId and the visit reads invoiced" |
| P2-31 Archived tab empty | 8.10 | "switching to Archived clears the search box and sends no q" |
| P2-32 archived in Bulk SMS | 8.12 | "an archived patient never appears in an audience, whatever the filters" |
| P2-33 "Send doctor email" | 8.8 | "the sheet has no 'Send doctor email' checkbox and createAppointment gets four arguments" |
| P2-34 Messaging in the menu | 8.10 | "for each module nav item, if the route that serves its `to` is wrapped in <AdminRoute>, the module declares adminOnly: true"; "reception does not get CRM" |
| P2-35 daily report overstated | 8.5 | "receivedOn counts only posted incoming non-wallet payments…"; "the endpoint pending or failed shows '-' and Submit is disabled"; "accepts the payload the daily report form really sends" |
| P2-36 lab expense blocks the report | 8.7 | "ordering a case with cost 40000 posts DR 5210 / CR 2150 40000…"; "POST /api/reports succeeds with a booked, unpaid lab case" |
| P2-37 reminder wrong time | 8.9 | "the text names the patient's next appointment, not the send time" |
| P2-38 sent early | 8.9 | "a reminder due in 5 minutes is not sent at the tick before it" |
| P2-39 Framada consent form | 8.16 | "the page offers no template download"; "says the form is not set up" |
| P2-40 weekly report zeros | 8.15 | "a specialist-sourced doctor's week counts his prescription stage and the plan from his estimate" |
| P2-41 credit figures disagree | 8.2 | "a wallet of 25050 with no patient_balances row is listed"; the one-scenario agreement test |
| P2-42 expense methods | 8.11 | "the form offers cash, card, mobile money, bank transfer — not wallet or insurance"; "an expense with method wallet is refused" |
| P2-43 | — | unused number |
| P2-44 reminder sent twice | 8.9 | "two ticks on one reminder send once (the second claim returns no row)" |
| P2-45 future no-show | 8.8 | "no-show an hour ahead → 409, nothing written" |
| P2-46 lab switch | 8.3 | "case cost 40000 / charge 90000, doctor assigned by doctors.id → one commission row of 20000" |
| P2-47 a patient renamed to a name in use (added 2026-11-11) | 8.17 | "renaming a patient to another patient's name is refused with the sentence, in any capitals, and changes nothing"; "two renames to the same free name at the same time: one 200, one 400" |
| P1-59 "Leave site?" after Discard | 8.13 | "after Discard the browser does not ask" (wallet top-up, plan sheet) |
| 2.19 insurance hidden | 8.11 | "no Insurance card while off…"; "a non-admin who types /insurance while the switch is off is refused" |
| Survey extras | | E1 welcome toast, E2 walk-in on Today's list, E3 "Not offered" paragraph → 8.8 / 8.8 / 8.9 · Surgical menu, OBS-12 hint, OBS-6 badge, 2.01 search text → 8.10 · X1 doctor Overview counts, X2 Create-estimate Patient box, X3 menu names → 8.15 · X4 "permanently remove" → 8.14 · cancel notice and draft-invoice guard → 8.1 · wallet/refund guards and the ledger's refund direction → 8.2 |

| Owner answer | Task |
|---|---|
| 1 check-in fee is income | 8.1 |
| 2 reception sees lab cost | no change |
| 3 invoice button on the day's list | 8.1 |
| 4 commission (consultation and X-ray none; lab switch off) | 8.3 |
| 5 prescription: all of it | 8.16 |
| 6 lab cost on order | 8.7 |
| 7 no insurance at go-live | 8.11 |
| 8 consent wording from the owner | 8.16 |
| 9 Done section | 8.8 |

#### Walk-again list (Step 4 (c)): what the first pass could not reach

The chapters (Task 9) describe only flows seen working, so every item below is walked in the re-check — some only become reachable
after the fixes. Findings go to Step 5. Anything that needs data to be edited by hand is asked of the owner first (never edited
silently); anything that sends a text or moves money is announced first.

| # | What | How it is reached |
|---|---|---|
| W1 | Deposit refund (Finance → Credit Payouts), and a refund screen that offers no wallet / insurance method | a wallet top-up for a test patient, then the refund list shows them (Task 8.2); refund after saying what it posts |
| W2 | Credit note / void an invoice; reverse a check-in payment and see the invoice open again for an administrator to void (Task 8.1) | from the ledger, on a test invoice |
| W3 | Flexible payment plan, recording an instalment; the payment reminder with its cooldown | a plan whose first instalment is already due (a start date in the past if the form allows; otherwise ask the owner) |
| W4 | Activities list actions: contact, complete, send a confirmation (recare, birthday, unconfirmed) | make the conditions through the screens: an unconfirmed booking, a test patient born today, a recare plan |
| W5 | Submit the daily report; the figures against the money really taken; a lab case ordered today does not block it | after Tasks 8.5 and 8.7, on the walk's database, after saying so |
| W6 | Block a doctor's time and the Requests tab (2.24) | Scheduling → panel tab Blocked |
| W7 | Ortho consent: upload a signed scan, list actions; the doctor's refused upload (2.20, 3.12) | an Ortho-tagged test patient and any small PDF; the Denel form itself waits for the owner's wording |
| W8 | Mark no-show on an appointment whose time has passed (2.08) | book a visit ~5 minutes ahead at the start of the session and use it later |
| W9 | "Request change" on an existing service (2.29) | Services → a row's menu |
| W10 | Retail Products / Sales Reports in the Store (2.25) | **ask the owner first** whether the clinic sells products at go-live; if not, nothing to write up |
| W11 | Petty cash: replenish, flag; Expenses: add (cash), CSV import (2.26) | after Task 8.11; expenses need a category the owner or accountant creates |
| W12 | Payments & Ledger: Plan Transactions, Outstanding Invoices, Pending Requests tabs (2.27) | open and read |
| W13 | Doctor: past-medical / drug / allergy / social-history stages and the Review stage (3.02); surcharge, discount, the "large surcharge" confirm, multiple visits, the first-unit / additional-unit tariff (3.04); changing a plan item's status (OBS-5: it re-prices and re-ids the item) and Create Supplemental Estimate (3.05); a prescription for more than the stock (3.06); the unpaid case, "No" and "Undo" of "Is … completed?" (3.07) | on test patients; OBS-5 is fixed in Step 5 if it is confirmed |
| W14 | Lab case life: status changes Ordered → … → Inserted, photos, express tier, the External domain; the cost paid to the lab (2150 clears) (2.15) | after Tasks 8.4 and 8.7 |
| W15 | The automatic 24-hour and 2-hour reminder texts, one received; the patient pressing Cancel on the confirmation link (2.07) | a visit booked ~25 hours ahead; node-cron runs every 15 minutes |
| W16 | The doctor's "Skip the estimate" path and its interplay with "Create invoice" (3.01, Task 8.1) | Visit B again |
| W17 | My profile as receptionist and as doctor (2.30, 3.11) | name menu |
| W18 | A child registered with no guardian name; an adult's texts unchanged by the greeting rule (Task 8.9) | register and read the stored text |
| W19 | The doctor's sidebar names (the walk saw "Treatments" and "My reports", which exist nowhere in the source); the tooth numbers the chart shows after Task 8.14; the case page's prescription card | read on screen; if "Treatments" still shows, find its source before the guide quotes a name |
| W20 | The walk's services and tax: the server's invoice total includes tax and the sheet's preview does not (Task 8.1 Review Focus) | compare a sheet's preview with the invoice for each of the four services |
| W21 | Payments & Ledger and the dashboard's "Total Revenue" after Task 8.5 (a wallet-method payment is no longer counted); `financial-analytics.ts` and the clinic ledger's day figure, deliberately left | read the figures against the day's cash |
| W22 | Commission after a consultation is billed: `specialist_commissions` holds no row for a Consultation or X-ray line, and a Filling line accrues the doctor's rate (Task 8.3) | bill a check-in consultation and a filling on a test patient; read the table |
| W23 | The Insurance Claim sheet's Back button (P2-26), unreachable once Insurance is hidden | switch Module Visibility → Insurance on, open the sheet from Accept Payment, press Back on the untouched sheet, switch it off again |
| W24 | A free-text prescription (no inventory item) prints the quantity the doctor typed, and saving refuses a drug without one (Task 8.16) | on a test patient |
| W25 | **Final-review fixes (added 2026-11-14).** Two drafts paid from one credit: the second is refused with its sentence and its invoice still owes (P2-105) | a test patient with credit and two invoices; Receive Payment → Wallet credit in two tabs |
| W26 | Reversing a payment made from the wallet gives the credit back; the patient's ledger shows "Payment reversed" (P2-106) | Payments page → Reverse payment on a wallet row; read the wallet and the invoice |
| W27 | Ledger Adjustments: 10.00 typed on the expense form records GHS 10.00; a CSV row `1,234.50` is read as 1,234.50 and `12 GHS` is listed and left out (P2-108) | Finance → Ledger Adjustments, a test expense and a two-row CSV |
| W28 | The doctor's own Overview first: his visits, "Notes to write", Recent Medical Records linking to the case, and a click on a Pending Appointments row opens THAT patient (P2-132); then the receptionist's own Overview beside it | sign in as the doctor, then as Sarah |
| W29 | New case twice for one patient returns one case; a confirm after the doctor opened the day's case puts the plan on that case; an unpaid plan on it gates delivery stages, which a plan-less case never did (P2-17) | a test patient with a visit and an estimate |
| W30 | The case page's prescription card lists a new stage's drugs; the paper shows the clinic block, the prescription's own date, the age, Quantity, a blank Reg. No. until a number is typed in Edit specialist, then the number (P2-18) | write, print, type the number, print again |
| W31 | Ortho Consent says the form is not set up; a signed 2-page scan over 1 MB uploads and is stored; a 3-page file is refused with its sentence; no Framada file is downloadable from the portal or the reports site (P2-39, P2-116, P2-118) | Ortho Consent page; try `/PDF/cover.pdf` on both sites |
| W32 | A moved visit: reschedule one, then look at what the 24-hour stage and the no-show job would do (a `rescheduled` visit is texted and, when over a day old, closed as a no-show); the in-clinic bell rings for a confirmed visit 30 minutes ahead (P2-111, P2-130) | **announce first: the stage text goes to a real phone: use the owner's own number**; the bell with a visit 30 minutes ahead |
| W33 | The patient app: after a Yes on the reminder link, Home shows the upcoming appointment, and a moved visit is listed (P2-133) | the owner's own patient login; reminder link on a test visit |
| W34 | A confirmed visit overlapping a blocked time shows the "overlaps a block" banner in the visit details; the confirmation text cannot be sent for a cancelled or completed visit (P2-133) | Scheduling → block a doctor's time; a test visit |
| W35 | Insurance stays off: no menu entry, two Accept Payment cards, no Insurance method; the money doors answer a receptionist 403 `MODULE_SWITCHED_OFF` and an administrator is not refused (P2-131). **Do not switch Insurance on before the counting decision (P2-81)** | the controller checks the API; the screens as Sarah and as the administrator |
| W36 | The walk's "Treatments" and "My reports" words: read the sidebar and page titles on screen (they should read "Medical Records" and "Doctor Reports"; the two words exist only as web addresses in the code) | as the doctor |
| W37 | **The owner's eight decisions (Task 8.18, added 2026-11-14).** Insurance safety net: a patient with their own deposit and an unpaid claim: the refund list and the refund allow only the deposit and the refusal says how much is held back; once the Administrator records the insurer's payment the rest can be refunded; the receptionist's attempt to record it is refused; switching Insurance on asks first (P2-81) | the controller on the API with a test patient; the owner looks at the warning in Settings → Module Visibility (answer "keep it off") |
| W38 | The Financial Records import is refused for a caller who holds only `payments:create` and works for the Administrator (P2-84) | the controller on the API |
| W39 | The daily report's "Lab bills to pay" list and the lab case page still show everything their screens need after the two lab reads were narrowed to named columns (P2-86) | as Sarah and as the administrator |
| W40 | Move a confirmed visit: its Yes is gone, the Overview lists it as unconfirmed the day before, and its 24-hour and 2-hour texts go out for the new time (P2-97, P2-128) | **announce first: the stage text goes to a real phone: use the owner's own number**; a test visit |
| W41 | A reminder link whose visit is over or cancelled shows no names; a live link still shows them (P2-89) | a test visit and its link, before and after completing it |
| W42 | The receptionist's Overview shows the upcoming-visits card, each row opening the patient (P2-104) | as Sarah |
| W43 | The bell: Sarah's screen rings for a visit 30 minutes ahead; the doctor's and the administrator's do not (P2-130) | a visit 30 minutes ahead, three windows |
| W44 | The receptionist's Overview card names the owner's own doctors (made by Add specialist, no login); and in the browser's Network tab the appointments list, an invoice's lines and the reminders carry no TIN, payout or commission data (P2-104, P2-140) | as Sarah, with the Network tab open |
| W45 | **Dependency refresh (Task 8.19).** Sign in and out as several roles in a row, more than five sign-ins in one minute: no "Too many requests" on the local backend (Better Auth's shared bucket is switched off in dev) (checked 2026-11-23 on the running backend: eight sign-ins in seconds, all 401, none 429); the per-account throttle on a wrong password is OFF in local dev BY DESIGN (`lib/login-limiter.ts` returns early under `isDevEnvironment()`), so that half can only be checked on staging or by its tests (P2-144) | the controller, several windows |
| W46 | The HR app's training authoring page (the BlockNote editor, tiptap 3.35.0 with one ProseMirror set): type, paste, make a list, add an image, save and reopen (P2-144; no automated test can run this editor) | as the administrator in the HR app |

#### Re-check log (browser walk, started 2026-11-23)

Driven by the controller in a visible Chrome on the owner's machine (the browser MCP was not connected to that session; see
`memory/denel_mcp_setup.md`); the owner types every password. Local backend :3000, portal :5173, HR :5176, walk database.
Windows: Sarah (receptionist), Mathias Elorm (doctor), Admin; HR app signed in later. New findings: P2-145 to P2-149.

| W | Result | What was seen |
|---|---|---|
| W12 | pass | Payments & Ledger as Sarah: four tabs open and read (One-time Payments; Plan Transactions: none; Outstanding Invoices: two issued plan-total invoices; Pending Requests: none) |
| W17 | pass (receptionist) | My profile as Sarah: details, change-password form, "Where you're signed in" lists this device, "Sign out my other devices" off with "You are only signed in on this device." The doctor's side is not done yet |
| W19 | pass, with P2-145 | The old chart (`["30"]`, no marker) reads "Caries / Decay — 46" on the case page; the picture draws the lower jaw reversed (P2-145) |
| W28 | partial | Doctor's Overview: Notes to write 5, Booked 0, Checked in 0, Pending Appointments empty (no future visit exists), Recent Medical Records link to their cases. The click on a Pending Appointments row and the receptionist's side-by-side need a future visit |
| W30 | pass | The card lists "Amoxicillin 500mg capsules · Inventory · qty 15". The paper: clinic block, "Date: 10 Nov 2026" (the prescription's own day), Age 38 years, Quantity 15, "Dr. Mathias Elorm", a blank Reg. No. line; after TEST-REG-001 was typed in Edit specialist the paper printed it; cleared again afterwards (Registration number "—"). Clinic Info still holds "12 Sample Street, Osu, Accra, Ghana" and the owner's number (go-live item) |
| W31 | pass (portal) | Ortho Consent says the form is not set up; `/PDF/cover.pdf` on the portal answers the app's own HTML page (200, text/html). The reports site was not running: not checked |
| W35 | pass | Sarah's menu has no Insurance; Accept Payment offers two cards; the methods are Bank Transfer, Card / POS, Cash, Mobile Money; the administrator's menu has no Insurance entry and `/insurance` opens by address |
| W36 | pass, with P2-149 | The doctor's menu reads Overview, Patient Records, Scheduling, Activity, Medical Records, Services, X-rays, Catalog, Labs, Doctor Reports, Ortho Consent: no "Treatments" or "My reports" |
| W37 | screen half pass | Switching Insurance on asks "Switch Insurance on?" with the accountant warning; Cancel keeps it off and sends nothing. The API half (unreconciled claim, refund, Administrator-only reconcile) is the controller's API test: not run in this window |
| W39 | pass | As Sarah the daily report lists "Lab bills to pay: LC-000001 · Zirconia crown · To Accra Dental Lab · for Efua Dankwah · 400.00 · Record"; the Labs list and the case page show patient, phone, vendor, expected return and stages |
| W41 | spent half pass | A link of a completed visit: 200, `alreadyActed` true, the three names null, `Cache-Control: no-store`, the same six keys. A live link needs a future visit |
| W42 | card present | "Upcoming appointments — The next five visits, for every doctor": "No upcoming appointments." (no future visit exists); its rows need a test visit |
| W44 | partial | The three reads carry no TIN or payout data (P2-148 lists what else a receptionist reads); the named columns themselves are not exercised by the walk database (no invoice line has a specialist, every doctor has a login) |
| W45 | pass | Sarah: three wrong passwords, then the right one; the doctor and the administrator: one wrong, then the right one; no 429 |

**Part 2 (2026-11-23 afternoon, the owner allowed test visits, payments and texts to his own number; every real text announced first).** Test data made and removed again: a block of the doctor's time, a service change request (rejected), two expenses (deleted), a throwaway training module (deleted); kept: the test visits for Melarc (today 15:00) and Daniel Afari (24 Nov, moved to 16:30), CASE-00005 with a free-text prescription, today's daily report, a GH₵50 top-up and GH₵20 refund for Yaw Amponsah, the reversed and voided invoice INV-2026-00006, the paid lab bill LC-000001. New findings: P2-150 to P2-156.

| W | Result | What was seen |
|---|---|---|
| W1 | pass, with P2-154 | Top-up GH₵50 cash (stored 5000 pesewas, wallet GH₵50) shows in Credit Payouts as refundable GH₵50; the refund dialog offers Bank Transfer, Card / POS, Cash, Mobile Money only; a GH₵20 refund answered 200 ("Refunded — payment PMT-…, JE JE-…"), the credit reads GH₵30. The top-up dialog's preview, button and toast show the amount 100 times too small (P2-154) |
| W2 | pass | After the reversal of a payment the invoice was open again (GH₵100 outstanding); the administrator voided it under Refunds & Reversals → Credit notes & voids ("Invoice voided") |
| W5 | pass | The daily report read payments received GH₵50.00, refunds GH₵20.00, expenses 0, balance GH₵30.00; the till methods offer no Wallet or Insurance; Cash 30.00 submitted ("Report submitted successfully."); Recent Reports lists it; the lab case ordered earlier did not block it |
| W6 | pass, with P2-151 | The Blocked and Requests panels read; a block was made, listed and removed; the block names the doctor as "Doctor" / "Unknown Doctor" (P2-151) |
| W9 | pass, with P2-150 | Request change reached the administrator's Pending tab (Amount 200 → 205), Reject worked; the receptionist's toast said "saved" (P2-150) |
| W14 | payment half pass | Paying LC-000001 by Mobile Money from "Lab bills to pay": booked and cleared at once, DR 5210 / CR 2150 then DR 2150 / CR 1020 (a pre-0243 case, as documented); the report showed the deficit warning. The status changes and the order of a new case were not walked |
| W24 | pass, with P2-156 | A typed drug: Quantity enabled and empty, saving without it refused by name; with 7 the card reads "Free text · qty 7" and the paper "Quantity: 7"; the Frequency shown by the form was not saved (P2-156) |
| W26 | pass | Reversing a wallet-method payment gave the credit back (wallet GH₵30 → GH₵130) and reopened its invoice |
| W27 | pass | 10 typed on the expense form stored 1000 pesewas; a CSV with `1,234.50` stored 123450 and `12 GHS` was listed as "Row 3: Invalid amount" and skipped; both test expenses deleted afterwards (the journal reversed) |
| W28 | pass | The doctor's Pending Appointments row lists the visit and opens THAT patient |
| W29 | first half pass | New case pressed twice returned one case (CASE-00005); the plan-attach halves need an estimate |
| W34 | first half pass, with P2-153 | A block over a booked visit asks "Block anyway" and the visit's details then show "Schedule Conflict: …overlaps a blocked time slot…"; the cancelled / completed half is not walked |
| W40 | pass, with P2-152 | A confirmed visit (the patient's Yes simulated on the real link) moved from 15:30 to 16:30 became `rescheduled` with no Yes; Activities lists it as "Unconfirmed — Tue, Nov 24 4:30 PM — Send SMS"; the reschedule text read "…has been rescheduled for Tue, 24 Nov at 4:30 pm"; the details dialog kept showing the old values after the save (P2-152). The stage text for the new time is due at the 16:30 tick |
| W41 | pass | The live link: `alreadyActed` false, greetingName "Daniel", doctorName "Dr. Mathias Elorm"; the spent link: all names null |
| W42 | pass | The card lists "Melarc — Nov 23, 2026 at 3:00 PM — Dr. Mathias Elorm · Check-up — Scheduled" and each row opens the patient |
| W43 | pass | At 14:31 Sarah's window showed "Appointment in ~30 min — Melarc"; the doctor's and the administrator's windows made no alert call at all and showed nothing |
| W44 | pass for the names | The receptionist's card names the owner's specialist-made doctor |
| W46 | pass | The HR training editor: typing, a bullet list, a heading, a pasted rich-text block, an image upload and Save / reopen all worked; three duplicate-key warnings from BlockNote's slash menu (P2-155); the throwaway module was deleted |

| W7 | pass | An Ortho-tagged test patient (tag removed again) appeared in Ortho Consent as Unsigned; a three-page file was refused with "Invalid PDF: Expected a scan of 2 pages, but found 3." (400, the dialog stayed); a two-page scan of 5.2 MB was stored ("Consent form uploaded successfully", the row read Signed) and deleted again; the doctor's row offers only "View consent form page" (no upload, no delete) |
| W8 | pass | Before 15:00 the visit's details offered Edit, Check in, Send reminder, Reschedule, Cancel; at 15:01 "Mark no-show" appeared; confirming answered 200 "Marked as no-show" |
| W18 | pass (adult/child greeting seen) | A child registered with a guardian number (the form requires the guardian's name, so "no guardian name" cannot be made on this screen): the welcome text read "Welcome to Denel Dental, Walk Guardian! Your Patient ID for Walk is FD-2611-XSMQ…" (the guardian greeted, the child named by first name) and the toast said "Patient created. Welcome SMS sent." The test patient "Walk Child" stays in the walk database |
| W31 | pass (full) | The over-1-MB two-page scan was accepted (see W7); a three-page file refused with its sentence; `/PDF/cover.pdf` on the portal is the app's own page |

| W11 | read only | Petty Cash as Sarah: box balance GHS 5,000.00 (default float), the Oct 30 expense "Over limit" with a Flag action; "Record replenishment" and "Flag" open dialogs that say what they do (read, not saved); expenses were added through Ledger Adjustments (W27) |
| W15 | pass | The 24-hour stage text for the MOVED visit went out at 16:30:00 UTC, the first scheduler tick after the visit entered its window: "Hello Daniel Afari, this is a reminder of your dental appointment on Tue, 24 Nov at 4:30 pm…" (status sent); one stage row in the ledger and no text for the old 3:30 pm time (P2-97: a real move re-arms the stages) |
| W23 | pass | With Insurance switched on (the "Switch on" confirm answered), Accept Payment offered a third card "Insurance — Covered by an insurance company"; the Insurance Claim sheet's Back on the untouched sheet returned to Accept Payment with no discard question; Insurance switched off again (the setting is back to `false`) and the cards were two again |
| W35 | API half pass | `POST /api/insurance/reconciliation`: the receptionist 403 `MODULE_SWITCHED_OFF` ("Insurance is switched off for the clinic. Ask an administrator."), the administrator is not refused (400 "companyId required" for the invalid body sent on purpose) |
| W38 | pass | `POST /api/financials/import`: the receptionist 403 "Unauthorized", the administrator 400 "No file" (past the permission check; invalid body on purpose) |
| W22 | pass | A check-in for Kojo Mensimah with Consultation (GH₵100) and Filling (GH₵200) paid GH₵300 cash: both lines carry Dr. Mathias Elorm's specialist, the Consultation line has rate 0.00 and makes no `specialist_commissions` row, the Filling line makes one (gross 200.00 at 40.00 % = 80.00, payable 80.00) |
| C7 | pass | The collapsed Reports and Finance rails: every icon link has an accessible name and exactly one carries `aria-current`; the daily report sheet: untouched it arms no leave-page prompt, a typed note arms it and Escape asks "Discard unsaved changes?" (Discard posts nothing) |
| B | pass (screens) | Archived patients, Task 8.20-B. As the receptionist: Patients has no tab bar, `?view=archived` shows the Active list and sends no `archived` parameter, the archived record's address answers one 404 and shows "This patient record is not available." with the focus on it, the Overview says "Total Patients 8 — Active patients" (9 exist) and neither it nor Activities names the archived patient. As the Administrator: both tabs, the Archived list, its row menu (View, Restore, Permanently delete), the Archive dialog's sentence under the restore line (Cancel posts nothing), the record opens. A read-only scan of 65 GET endpoints as receptionist, doctor and Administrator (against a private instance running the newest code): the archived patient is in no answer for the first two, the record and its 21 patient-keyed families answer 404 for them and 200 for the Administrator |
| W20 | pass | All four services are tax-exempt (rate 0), so a sheet's preview equals the server's total; the W22 check-in's typed amount (GH₵300) had to equal the priced total to be accepted, and was |
| W21 | pass | The dashboard's Total Revenue and the receptionist's Today's Payments both read GH₵350.00 = the two posted incoming payments of the day (GH₵300 and GH₵50); the GH₵20 refund (outgoing) is not subtracted from money received, as defined; no wallet-method payment exists today to leave out |
| C3 | not proven | Edit survives a list refresh (the review's order: type a note, change the visit from another tab, come back): cut short, because returning to the tab closes the dialog for an older reason (P2-158, Task 8.20-D); redo it after 8.20-D |

**Part 3 (2026-11-24 morning, after the owner restarted his :3000 backend and :5173 portal and a live scan of 68 GET endpoints as three roles found the archived patient in no receptionist or doctor answer; the owner answered: the clinic sells retail products, the patient app is later, commits may be made locally when the need arises).** Test data made and kept: Henry Agbogba (two invoices INV-2026-00008 / 9, a flexible plan PLN-2026-000269), Yaw Amponsah (visit d0e946c3, INV-2026-00010), Melarc (visit 33ed40b5, CASE-00005 / 6 / 7, INV-2026-00011 and 12), Kojo Mensimah (fixed plan PLN-2026-000270 from 2026-09-01), the insurer "W37 Test Insurer", two retail products (W10 Toothbrush, W10 Floss (12 per pack)) and today's daily report. New findings: P2-163 to P2-180.

| W | Result | What was seen |
|---|---|---|
| W25 | pass | Two wallet drafts were made before either was posted; posting the first took the wallet from GHS 100 to 40; posting the second answered 400 "wallet payment of 60.00 exceeds available credit 40.00", stayed a draft, and its invoice still owed GHS 60 |
| W16 | pass, with P2-163 | Reception's row of a visit that awaits an estimate shows "Needs estimate" and no Create invoice, and a direct call answers 409 `ESTIMATE_PENDING`; the doctor's Skip toasts "Estimate skipped — reception will bill directly." and the row offers Create invoice; a Filling at GHS 200 with a GHS 50 cash part payment (SMS unticked) made INV-2026-00010 `partially_paid` and the visit `invoiced`; a second Create invoice answered 409 `VISIT_ALREADY_INVOICED`. The invoiced row still offered "Send to doctor for an estimate" and pressing it put the visit back to awaiting an estimate (P2-163) |
| W37 (API half) | pass | Henry (GHS 40 own deposit + a GHS 60 claim): with Insurance off the receptionist's attempt to record the insurer's payment answered 403 `MODULE_SWITCHED_OFF`; credit 100 = refundable 40 + held back 60; a GHS 50 refund was refused with "GHS 60.00 of this patient's credit is held back while an insurance claim of theirs is unpaid, so only GHS 40.00 can be refunded now…", the GHS 40 deposit was refunded, one more was refused ("only GHS 0.00"); with Insurance switched on (`PUT /api/settings/kv/module_visibility`, put back to `{"insurance": false}` and read back equal) the receptionist recording 6000 or 0 answered 403 `ADMINISTRATOR_ONLY`, a notes-only PATCH 200, the Administrator's PATCH reconciled it, refundable 6000 / held back 0, the GHS 60 refund went through, wallet 0 |
| W13 | partly (tariff not walked), with P2-164 to P2-169 | Histories: Past Medical (Diabetes + note), Drug History & Allergies (Amlodipine, Latex), Social History (Occasional alcohol) and a Review linked to the Filling plan item all saved and are grouped under "Notes not tied to a treatment" and under "Filling". Estimate: a 10 % discount (Filling 180) and a GHS 400 surcharge on Extraction (550) preview a total of GHS 730; the "Large surcharge" confirm appears, Cancel sends nothing and keeps the sheet, "Add anyway" creates it. Reception confirmed it with "Take payment now" unticked ("Estimate issued — collect later."): invoice 730 / paid 0 and a plan with the discounted and surcharged costs. The completed prompt on the unpaid plan: Yes "Marked as completed" (log mode, no warning), Undo "Reopened", No "Marked as not completed"; the question is back after a reload. **OBS-5 confirmed (P2-165):** one status change in the plan sheet gave both items new ids and the catalog prices, plan total 730 → 350. "Create Supplemental Estimate" made a second plan and a third case on confirm (P2-167). A prescription quantity of 100 against a stock of 15 shows no warning (P2-168). Not walked: the first-unit / additional-unit tariff (no service in the walk database carries an additional-unit price; Step 10's tests cover it; needs a catalog set-up only the owner should make) |
| W3 | pass, with P2-170 to P2-173 | Flexible plan PLN-2026-000269 (Henry, GHS 100): an instalment is recorded through Payments → Accept Payment → Payment plan → the patient (PMT-2026-002289, GHS 30 cash; no text). Fixed plan PLN-2026-000270 (Kojo, 4 × GHS 50 monthly from 2026-09-01; the form allows a past start date): it stayed `activated` and off the overdue list because the nightly overdue job fails (P2-171); after a manual recompute the Overview card read "Overdue — Kojo Mensimah GH₵100.00 expected — Remind" (the schedule says 150: P2-172); Remind asks first with the exact text ("Dear Abena Mensimah, this is a gentle reminder about your outstanding payment of GHS 100.00 for Kojo…"), "Reminder sent" (one real text to the owner's number through the guardian's number), a second request answered 429 `COOLDOWN` with no new text and the card then shows "0h ago". **One unannounced text:** the flexible plan's "Notify patient by SMS" switch is ON by default, my snippet looked for a checkbox, found none and went on, so the plan summary text went to the owner's number at 03:49:52 UTC (disclosed to the owner) |
| W4 | partly (P2-174) | An unconfirmed visit for tomorrow listed on the Activities card; Send SMS answered "Confirmation SMS sent" and texted the owner's number the confirmation with its link (the test visit was cancelled afterwards); the row kept its button unchanged. The overdue row's Remind is W3. Not exercised: Done on a patient reminder, Contacted on a recare plan, the birthday item (it offers only a Call link): none exists in the walk database; read in the code (`PATCH /api/patient-reminders/:id`, `PATCH /api/recare/:id`) |
| W10 | walked, with P2-175 to P2-180 | The owner said the clinic sells retail products. Inventory → Products → Add Product made two products (no Category, no tax field); Store → Products listed them with "Available Items" and an Add to Sales button, today's draft (2 toothbrushes, 3 floss) totalled GHS 60 and is kept in this browser only; Add to Daily Report opened the report with the products preloaded. The report demanded a counted till of GHS 80 (payments 180 less refunds 100): the GHS 60 of retail cash cannot be declared (P2-176). After the submit: stock of the floss 5 → 2 packs, "Available Items" 60 → 24 (P2-175), the sale's profit −GHS 180, Store → Sales Reports "Total Loss GH₵180.00" and a day profit of −GH₵166.00, two "Store sale" journal entries, the report's `totalPayments` 180 without retail. The rest of the findings (P2-177 to P2-180) are from a read-only code survey and are each proved by a failing test first |
| W33 | deferred | The patient app is later, the owner said; not walked |

Open after this part: the first-unit / additional-unit tariff (W13, needs a service with an additional-unit price) and W33 (the patient app, later).

#### Not in this round (and why)

| Item | What happens |
|---|---|
| Audit decision D14: a raw database message can reach a screen (`errMessage()`) | stays an open audit decision; if the re-check shows one on a screen touched here it is fixed there (Step 5) |
| OBS-5 re-pricing on a plan item's status change; OBS-6 enforcement of the payment gate | OBS-5 is walked (W13) and fixed if confirmed; the gate stays a warning (the badge wording is made true in Task 8.10); enforcing it is the owner's later call (a `clinic_settings` row `treatment_gate.mode = 'enforce'`) |
| OBS-8: no chair and no visit length (every visit is 30 minutes) | a rule of the system, written in the guide |
| A credit note on a **paid** invoice (the dialog caps at the balance and the buttons exist only for open invoices), a receptionist's "reverse and cancel the invoice", a refund of a check-in fee after the day | stay administrator work (reverse → an administrator voids); the guide says so; the owner decides later (inventory F8) |
| The inventory's unreachable screens (odontogram and perio-chart pages, treatment-plan pages, the legacy medical-records list, `__mock__` folders, the unlinked `/x/:token` viewer, the CRM campaign pages and the Birthday / Follow-up SMS tabs) | left alone: staff cannot see them |
| The kiosk, the Team app, the patient app, the lab technician, HR and the back office | other parts (4–5) or out of scope |
| The inventory's section-F policy questions other than the nine answered | kept as they are and written into the guide (see "Defaults"); asked once at the hand-off |

#### Seen while surveying, not fixed (kept in the register so none is forgotten)

Money: `routes/wallet.ts:38-105` writes wallet credit with no journal entry (no screen calls it); reversing an old payment whose
credit was already spent clamps the wallet debit but reverses the whole GL entry (inferred, not run); `reversePayment` does not put a
wallet-method payment's money back into the wallet; the external-lab invoice's `billToSpecialistId` FK versus a `doctors.id` (the
insert likely fails inside a swallowed try/catch, `labs.ts:980-983`); the plan route and manual invoice lines still trust a
browser-sent doctor and rate; editing `patientCharge` on a saved lab case does not re-price its invoice; `daily-expense-total` counts
non-paid expenses; `GET /api/payments` caps at 100 rows; the kiosk X-ray capture is never billed and an External X-ray upload books cash; the till check subtracts patient refunds only — supplier cash-outs (outgoing patient-less payments, `payment-service.ts:871-872`) stay out of it.
Texts and scheduling: the 24 h / 2 h stage sender sends and then records (the unique index of 0230 makes the record idempotent, not
the send) and the birthday branch marks after sending; the reschedule wording is a first-"scheduled" string replace; Bulk SMS
`{firstName}` for a child is the child's; the patient-app invitation greets the patient's name (`routes/patients.ts:1366`); the
reports app posts a flat appointment body the route rejects (`reports/lib/actions/appointments.ts:14-19`); `appointments.ts:266-267`
parses `dateStr`/`timeStr` and never uses them; an admin-typed `scheduledAt` string has no zone; a staff-made reminder is sent to a
do-not-contact patient (explicit staff action); raw appointment type in Analytics. Screens: the reception lens hides paid visits
while its header count includes them (`reception-lens.tsx:97` vs :68); `fetchActionItems` is skipped for a non-admin non-receptionist;
desktop and mobile navigation read `can()` differently (a custom role with `inventory:read` only sees Inventory on desktop only);
`finance-layout.tsx` links vs route-access permissions for Tax Configuration and Payroll; five ad-hoc age calculations in
`features/patients`; `project-docs/lookups_audit_report.md:54-61` names stage components that no longer exist. Walk observations with no fix this round: the booking text names no clinic (`appointment:scheduled` has no `{clinicName}`; the Hubtel sender id identifies the clinic on the phone).

#### Not code: what only the owner can supply (a go-live list; the short form of it is on CLAUDE.md's go-live list as "Owner and accountant set-up that is not code", and the decisions it waits for are the register rows marked "decision")

- The Denel orthodontic consent wording (answer 8) — until then the Ortho Consent page has no template to download.
- Each doctor's professional registration number, typed into the new box on the doctor's page (Task 8.16).
- Clinic Info's **address and phone** (the prescription header and the receipts read them); the walk's receipts print a sample address.
- Expense categories with their ledger accounts (rent, salaries, utilities, supplies …) and the petty-cash float (the walk shows the default GH₵5,000).
- Whether the clinic sells retail products (the Store); whether insurance is wanted later (one switch brings it back, Task 8.11).
- **The accountant's sign-off** on three accounting changes this round makes: (1) commission accrues at every invoice issue (DR 5110 commission expense / CR 2100 commission payable) now that visits carry a doctor; (2) the check-in fee is income (an invoice) rather than patient deposits; (3) the lab's cost is accrued at order (DR 5210 Lab Fees / CR the new 2150 Lab Fees Payable) and the new account.
- Turning **"Pays doctor commission" off for Consultation** in the live system (Services → Consultation; migration 0240 does it for X-ray, lab and a service named exactly "Consultation" — any other consultation-type service is switched off by hand), and checking the walk database's Consultation service the same way.
- Deploying migration `0244_child_text_greeting` outside clinic hours (it rewrites stored SMS texts).
- Chapter 1 gets an addendum for the set-up rows 1.17–1.20 and for the new switches and boxes (Task 9 Step 0).
- The receipt and prescription show the **packaged Denel mark** until a logo is uploaded (Settings → Brand Assets) — acceptable, but the clinic uploads its own before go-live.
- The receipt's footer line "Payments Made are Non-refundable" (flow 2.09): **decided 2026-12-03 and removed** (Task 8.22-B): the owner had it taken off every receipt for now, and the clinic writes its own receipt terms later. Nothing is pending here.

---

### Task 8.20: The owner's decisions after the browser re-check, built (2026-11-23)

The browser re-check (log above) found problems; the owner decided four of them on the spot ("fix them"): **(1)** the dental chart picture must match the industry standard (P2-145), **(2)** archived patients are visible only to an Administrator ("we agreed that"; the default put to him among the nine questions, withdrawn in Task 8.10 because nothing enforced it, is now a decision and is built server-enforced), **(3)** the daily report sheet must not ask "Discard unsaved changes?" when nothing was typed (P2-147), **(4)** the collapsed side menu's icons get names (P2-149). The small findings of the same walk are fixed in a batch (8.20-C). Same method as Task 8.18: briefs, fresh Sonnet implementers, independent reviewers, controller verification (targeted regression runs, the mutation runner, the browser). Briefs and reports: `.superpowers/sdd/production-walkthrough-plan/task-8.20-*`.

| Part | What | Status |
|---|---|---|
| 8.20-A | `react-odontogram` ^0.5.6 → ^0.6.0 (0.5.6 to 0.5.8 numbered a quadrant by its place in the library's list, so the lower row was drawn 38…31 \| 41…48; 0.6.0 carries a prefix per quadrant and draws the FDI standard 48…41 \| 31…38); the daily report sheet asks only for real work (`dailyReportHasWork`); names on the collapsed side menu and on five unnamed row-menu buttons, with a source-scan guard | built, independently reviewed (approved), browser-verified on a private Vite; the owner's :5173 server needs a restart to load the new library |
| 8.20-B1 | `lib/patient-visibility.ts` (the rule, kept out of `lib/rbac.ts`: 105 tests automock it), ONE guard middleware for every patient-keyed URL and `?patientId=` query (404 for an archived patient, fail closed; a line terminator after the id no longer hides it), `?archived=true` = 403 `ADMINISTRATOR_ONLY` for a non-admin, archive and restore Administrator-only by rule, a "reviewed doors" guard test | built; independent review: spec approved, security reading found one Important (the line-terminator evasion), fixed in a fix round and proved against the real router (36 of 36 evasions before, 0 after) |
| 8.20-B2a | The Overview (counts and alerts exclude archived patients for everyone), Activities, the calendar and day lists, the bell, "Notes to write", by-id visit reads, the patient reminders and overdue-plan cards, the payment-reminder door | built; independent review approved (0 Critical, 0 Important, 6 minors: 3 fixed, 1 registered as P2-159, 2 accepted) |
| 8.20-B2b | Clinic-wide clinical lists and by-id reads (cases, treatment plans, X-rays, medical records), labs ("Lab bills to pay" keeps every bill, the archived patient shown as none), consents, kiosk lookups and writes, patient analytics, recare / scheduled reminders / insurance / web bookings / the refund list / the patient-app access list; `redactArchivedPatient` (money reads cut an archived patient to name and code); the doors test gains a widest-net scan | built; independent review found three Important (the X-ray share door stored the unfiltered ids, `sync-preview` and the combined access table listed every patient): fixed in a fix round with the structural scan, scoped re-review approved (0 Critical, 0 Important, 4 minors fixed in a second round) |
| 8.20-B3 | Portal: no tab bar and no Archived view for anyone but an Administrator (a typed `?view=archived` shows the Active list and sends no `archived` parameter), Archive / Restore / Permanently delete need `isAdmin`, "This patient record is not available." for a record that answers 404 (role-aware sentence, an h1 that takes focus), the owner's sentence in the archive dialog, "Active patients" on the Total Patients card (portal and reports app), the query cache emptied at sign-in and sign-out; the portal client's failed answers carry `httpStatus` | built; independent review approved (8 minors: 5 fixed, 3 accepted); browser-verified as the receptionist and the administrator |
| 8.20-C | Small findings: P2-150 (Request change says "saved"), P2-151 (a blocked time names no doctor), P2-152 (the details dialog keeps old values after Save), P2-153 (a raw type key in the block-time warning), P2-154 (the top-up dialog shows the amount 100 times too small), P2-156 (the prescription form shows a Frequency it does not save), plus the minors of the 8.20-A review; 8.20-C2: the same cents slip in the deferred-revenue toast (P2-157) | built; independent review found one Important (the open Edit form was wiped when the list refreshed: a regression of its own C3) and five minors, all fixed; browser-verified |
| 8.20-D | Returning to the browser tab must not close open dialogs or wipe typed text (P2-158, found while re-checking 8.20-C): `use-permissions.ts` refreshes in the background on a tab return and no longer sets the loading flag the pages gate their render on | built; 60 tests, breakage check 21 of 21 caught; browser-verified (the Edit form keeps its text across a tab return) |

Rulings (controller, owner away from the keyboard; each can be overruled): archiving a patient with open work gets no new side effect (visits stay booked and keep texting, plans run; the archive dialog says so in one sentence); texts for an archived patient's booked visits, the unique-name rule for a returning patient and the patient app are unchanged; money rows by their own id (payments table, outstanding list, daily-report rows) keep the patient's name; counts and alerts leave archived patients out for everyone, the Administrator included, while the Administrator still reaches the record, calendar rows and money rows; lab case lists hide an archived patient's cases from non-admins except the daily report's "Lab bills to pay" read, which keeps the row with the patient shown as "-"; archive and restore are Administrator-only even for a custom role that holds `patients:delete`; the guard answers 404 "Patient not found" (the missing-patient body) and fails closed; body-keyed doors (a patient id in a POST body) and visit-keyed writes are a known limit (a hidden visit cannot be reached from a list). A chart saved before the chart upgrade keeps its stored numbers (they were always right); one picked by screen position on the old picture may hold the mirror tooth.

Rulings made while the reviews were fixed (controller, 2026-11-23 evening; each can be overruled): a count of the CURRENT patient population, or a to-do list of records to fix, leaves archived patients out for everyone (the Overview, the patient analytics page, the Executive Overview's data-completeness ratio, the CRM analytics totals, the data-integrity scorecard); a figure that records what HAPPENED keeps them (new patients in a period, visits, perio entries, retention, the period report, the digest, the financial analytics): a later archive must not rewrite history. The X-ray share door refuses a list that holds any id the caller may not see, whole (it stored the unfiltered ids and could hand an archived patient's images to an outside recipient). By-own-id writes of a hidden row and the doors that take a patient id in a body stay known limits (register P2-160). The service options that hide archived patients are required, not optional, so a new caller must decide. The 404 state of the patient record says "It may have been permanently deleted, or the link may be wrong." to an Administrator. Returning to the browser tab must not close an open dialog (Task 8.20-D). The owner's `tsx watch` backend stopped reloading at 17:45 UTC on 2026-11-23 (files saved afterwards never restarted it), so everything after that was proved by tests and on a private no-cron instance of the app; he restarts his backend and the portal dev server (the chart library) when he is back.

Verification (controller, 2026-11-23 night / 2026-11-24): the controller ran every breakage spec on the live tree, 399 rows in all (portal 161: A 37, B3 64, C 38, C2 1, D 21; backend 238: C 7, B1 48, B2a 45, B2b 134, the doctor-helper rows 4), every one CAUGHT (one row of the C spec pointed at the wrong test file and was corrected), and checked that each mutated file was restored byte for byte. Final targeted runs: portal 31 test files / 405 tests; backend 30 DB-free files / 714 tests and 11 DB-backed files / 149 tests one at a time; typecheck (backend, portal, portal tests, reports app) 0 errors; Biome 0 errors on the 133 changed code files (345 old warnings); hidden characters 0 (139 files); `audit:contracts` clean; the residue check "Nothing beyond the known residue". Browser: the receptionist, the doctor and the Administrator were checked for the archived-patient screens, the tab-return fix and the C fixes; a read-only scan of 70 GET endpoints for the three roles on a private no-cron instance of the newest backend found the archived patient in no receptionist or doctor answer. Left open: the walk rows W3, W4, W10, W13, W16, W25, W33 and W37's API half; the owner must restart his :3000 backend and his :5173 portal dev server.

### Task 8.21: What the second part of the re-check found, built (2026-11-24)

The walk of 2026-11-24 (rows above) found 18 problems, P2-163 to P2-180. Task 8.21 builds them in four parts, one fresh implementer each, in this order, each followed by an independent review; every part is test-first (the failing test first, kept in the report) and ends with a breakage check on the live tree.

| Part | What | Status |
|---|---|---|
| 8.21-A | The overdue chain of payment plans: the nightly `payment-plan-overdue` job flags with `inArray` (it failed on a SQL error since 2026-11-11), queues each Activities reminder once, refreshes the plan status and does it in one transaction (P2-171); the overdue amount is worked out from the schedule items dated before today (P2-172) | **done 2026-11-24** (reviewed, approved after two fix rounds; the job only handles live plans; Kojo's card reads GHS 150.00 live) |
| 8.21-B | Plans, estimates and visit routing: a plan item's status changes through the item route and the plan-level replace never re-prices or re-ids an item (OBS-5, P2-165); a supplemental estimate adds its lines to the plan it names instead of making a second plan and case (P2-167); "Send to doctor for an estimate" is hidden and refused for a visit that has an invoice (P2-163) | **done 2026-11-24** (reviewed, approved after one fix round) |
| 8.21-C | Small fixes: the confirm sheet's sentence about a blocked treatment (P2-164), the raw word "none" on a standalone estimate row (P2-166), a warning when a prescription quantity exceeds the stock (P2-168), Visit frequency shown read-only (P2-169), the plan text's log type (P2-170), one SMS-log row per payment reminder (P2-173), the unconfirmed Send SMS shows when it was sent (P2-174) | **done 2026-11-24** (reviewed; fix round 1 added the Edit-sheet exception, the failed-send stamp and the confirm-link token omission, P2-187/P2-189; scoped re-review approved with six minor limits, register P2-191) |
| 8.21-D1 / D2 | The Store. D1 (backend): retail stock and cost counted in single items (a data migration converts any product made with a pack of more than one), profit per item, the daily report's submit validated and written in ONE transaction (no oversell, no half-written report), a restock of a retail product reaches stock, the expected till includes the day's retail takings, a stock edit leaves an audit row (P2-175, P2-176, P2-177, part of P2-178). D2 (portal): the Add Product form and the product list in single items, the Add Item category list without "Retail Product", the daily report's till arithmetic, the sales draft cleared at sign-out and priced from the server, Sales Reports' time column (P2-175, P2-176, P2-178, P2-179) | **done 2026-11-24** (D1 reviewed + one fix round, migration 0247 applied to the walk database 2026-11-24 with a before-copy; D2 reviewed + one fix round; Store checked in the browser as admin) |

Rulings (controller, the owner present but giving no instruction on these; each can be overruled): retail stock is counted in single items and the pack fields go (nothing in the clinic's retail needs a pack: the price is per item and the draft sells items), with an idempotent migration for any product already made with a pack; the expected till includes retail takings counted as cash as the books already post them, while HOW retail is paid (cash, mobile money, card) and whether retail carries VAT and levies stay the owner's and the accountant's decisions (P2-176, P2-180); a prescription over the stock only warns (the server's policy stays "flagged, not blocked"); a flexible plan stays never overdue (it has no schedule: noted for the owner); Visit frequency is shown, not removed.

Owner answers of 2026-11-24 (given while Task 8.21 was being built): the clinic sells retail products (the Store stays in scope); the patient app is later, not now (so its list's staff-written notes stay, P2-188); local commits are allowed at a checkpoint (never a push). Further rulings made while building (the owner away; each can be overruled): the overdue job handles only live plans (not archived, stored activated or overdue, master issued or partially paid), so a paused plan is not flagged until it is unpaused (P2-182) and a plan whose master was closed by a credit note or a void keeps its status for a manual recompute (P2-181); an estimate that names a plan is appended to it at confirm / issue / from-invoice, one helper, invoice row locked first (the brief's premise that issueInvoice refuses a non-draft was wrong: it is idempotent); the lab-case by-id doors answer 404 for an archived patient's case to everyone but an Administrator, except paying the lab (Task 8.21-E); a failed or held confirmation text restores the old link and shows no Sent marker; the patient's confirm-link token is in no answer; retail stock/cost per item with a migration restating stored sales from their own cost; a submit that cannot put a retail sale on the books is refused whole (a month with no open period or no account 4200 blocks a retail day); retail takings are cash in the till and stay out of money received. What stays for the owner and the accountant: how retail is paid, VAT and levies on retail, returns, and the flexible-plan-never-overdue note.

### Task 8.22: What the chapter 2 and 3 walks found, built (2026-12-03)

Writing chapters 2 (receptionist) and 3 (doctor) of the staff guide meant walking each flow again on the practice copy (2026-11-25). The walks found 75 findings, F1 to F75 (`.superpowers/sdd/production-walkthrough-plan/findings-chapters-2-3.md`). They became 44 register rows, P2-199 to P2-242 (P2-236 is not used), plus 48 extra rows, P2-243 to P2-290, that the reviews and the controller's live checks added. Task 8.22 builds them in seven parts, A to G, one fresh implementer each, test-first (the failing test first, kept in the report), each followed by an independent review and fix rounds. There is no migration. Same method as Task 8.18: briefs, reports and reviews are in `.superpowers/sdd/production-walkthrough-plan/task-8.22-*`; each part has a breakage spec (Part A's was written and pre-flighted but never run); the controller runs the backend rows in memory and checks the screens live as each role.

| Part | What | Status |
|---|---|---|
| 8.22-A | Four serious screens: Ortho Consent stores the signed scan's link, and a scan the server did not store is refused with a sentence (P2-199); Check In opens again after any ended attempt (P2-200); the bell stays reviewed after a reload and its notice button no longer closes the sheet being typed in (P2-201); the red cross in Appointment Details asks like the card's cancel, and the clock icon opens the one Reschedule dialog (P2-202, P2-203) | **done 2026-12-03** (reviewed twice: 2 Important and 8 minors, then 1 Important and 5 minors, all fixed in two fix rounds; the controller's live check found the notice button inert under an open sheet, the same fault as review I-1, fixed and re-checked live; neighbour sweep 95 files / 1202 tests; breakage rows: 94 written and pre-flighted, not run) |
| 8.22-B | Money documents and the X-ray type: every receipt adds up with a discount, a surcharge and tax (`receiptTotals`, P2-204); the receipt footer sentence is removed (owner decision); the Add X-ray sheet requires a type (P2-205); the patient's money cards refresh after every money write (P2-206) | **done 2026-12-03** (reviewed: 3 Important and 6 minors; fix rounds 1 and 2; scoped re-review approved, 8 minors accepted as known limits; breakage rows 70 of 70 caught on a scratch copy; live: the GH₵525 receipt adds up and has no footer, Save X-ray stays disabled until a type is chosen) |
| 8.22-C | Reception's Activity screen: the part-payment sentence (owner decision, P2-207); a paid visit still in the chair stays with **Mark completed**, through the shared rule `appointmentAccess` (owner decision, P2-208); Cancel Estimate asks (P2-209); a split confirm says where the remainder goes (P2-210); the stethoscope button has a name (P2-211) | **done 2026-12-03** (reviewed, approved: 0 Critical, 0 Important, 8 minors, all applied in fix round 1; 30 files / 461 tests; breakage rows 60 of 60 caught; live-checked as the receptionist) |
| 8.22-D | The money lists and their words: a patient refund reads Refund with a minus sign (P2-212); Outstanding Invoices leaves out void, written-off and draft invoices through one allow-list and writes every status as words (P2-213); the clinic's display names instead of internal ones (P2-214); no Store draft on a past day's report (P2-215); the Petty Cash totals say their window (P2-216); Expenses View Details opens (P2-217); the Petty Cash buttons follow the permission (P2-218) | **done 2026-12-03** (reviewed: 3 Important and 9 minors; fix round 1 by a fresh implementer, resumed after a power cut; breakage rows on copies: portal 85 of 85, backend 18 of 18; the controller's in-memory run caught 15 of 18, the other three read source text; live-checked as the receptionist and the administrator) |
| 8.22-E | Money documents and wording: no "Wallet credit" for an empty wallet (P2-219); the top-up receipt does not repeat itself (P2-220); the overdue reminder names the guardian (P2-221); plain words on the refunds page and the reversal box (P2-222); the statement PDF has a title and a totals block that stays together (P2-223); the check-in receipt is the same document as the in-page one (P2-224); completed activities are named and Undo is drawn only for a role that may (P2-225); "received at check-in" (P2-226; the plan chooser is not built) | **done 2026-12-03** (reviewed: 1 Important, the recare label, and 9 minors; fix round 1 by a fresh implementer; breakage rows on copies: portal 44 then 30 of 30, backend 8 then 15 of 15; the controller's in-memory run caught 8 of 8; live-checked: the refunds page words; not seen live: the statement PDF, the check-in receipt window, the recare label) |
| 8.22-F | The doctor's and the clinical screens: Skip asks first (P2-227); the Estimates & Plans rows say what they are and the day list reads "Estimate paid" or "Invoice paid" (P2-228); Treatment Plan is no longer offered in Add stage (P2-229); the Edit sheet says the quantity does not change the stock (P2-230); a Dosage box that shows "500" and "5 days" (P2-231); No and Undo of "Is X completed?" (P2-232); the ortho upload date only for a stored scan (P2-233); "Created by", "Registered at the clinic today" and an Examination summary (P2-234); ONE honorific rule for "Dr." (P2-235) | **done 2026-12-03** (reviewed: 2 Important and 9 minors; fix round 1; breakage rows on copies: portal 53 of 53, backend 14 of 14; the controller's in-memory runs caught 12 of 12 and 14 of 14; live-checked as the doctor; not seen live: a plan item's No and Undo) |
| 8.22-G | Front-desk polish: two notes on a visit print on two lines and Edit's Notes is a textarea (P2-237); Record Payment is greyed while the methods do not add up (P2-238); the Today's Appointments title, the Rows per page box and the "arrived / booked" caption (P2-239); calendar cell names for a role that cannot book (P2-240); Confirmed in Edit's Status list (P2-241); the last raw invoice status on the Refunds page (P2-242) | **done 2026-12-03** (reviewed: 1 Important, a chosen Edit status was overwritten, and 6 minors, all settled by the controller's own test-first fix round; breakage rows: portal 31 of 31 on a copy, backend 9 of 9 on a copy and 6 of 6 in memory, the fix round's 10 rows caught on a copy; live-checked as the receptionist, the doctor and the administrator) |
| Controller | Small fixes the controller made himself, test-first: the doctor's name on reception's row, "Dr. Mr Dan" (P2-267); the Activity list's part-paid badge word (P2-276); the G review's chosen-status rule and Rows per page (P2-275, P2-277); the doctor's Overview card letting a long Examination line run out of its card (P2-284); Undo after Yes restoring a stale status once View Plan had changed the item (P2-285); the two screens the owner asked to change: the Skip question's billing limit (P2-286) and "Signed, no scan" (P2-287); the Ortho Consent status box that kept Signed rows for Unsigned (P2-289) | **done 2026-12-03** (each test first, then green; the G rows caught on a copy) |

Owner decisions of 2026-12-03 (his own words, after a plain-words explanation of each): a check-in takes ONE payment method (the split across methods stays on Confirm & pay and on Overview → Accept payment); Confirm & pay keeps part payments and now says "This is a part payment: GH₵50.00 stays unpaid."; a paid visit that is still in the chair stays on reception's Activity list with a **Mark completed** button until she closes it; the receipt footer "Please Note that Payments Made are Non-refundable." is removed from every receipt for now, and the clinic writes its own receipt terms later (the pending item under "Not code" above is closed); the patient record named "Melarc" is kept (practice data); reception's Store and Inventory screens (cost price, profit, Add Product) are left as they are while retail waits; and for the kiosk, "We don't use the kiosk for X-rays", so the kiosk's Capture X-ray screen and `POST /api/kiosk/xrays` stay as they are (type optional, never charged). Later the same day he answered the three questions the chapter reviews left: the clinic keeps the signed orthodontic paper once the scan is stored; the Skip question changes (it now says reception can send the visit back only until it is billed); and the Ortho Consent row that read Signed with no scan changes (it now reads "Signed, no scan").

Rulings (controller, the owner present but not asked; each can be overruled): the bell writes a reviewed key only when the alert is reviewed or dismissed (an alert nobody looked at rings again after a reload; cost if wrong: a seen alert that was never pressed keeps ringing), and the notice takes pointer events so its button works under an open sheet (the first fix never met a real press); after "Not now" at a failed check-in the next Check In starts at the payment sheet again and the guide tells her to look at the ledger first (a sentence, no code; cost if wrong: a second payment is possible if she does not look); one `lockStation()` clears the bell's keys at every kiosk hand-over; Part B's change to the dead patient X-rays tab and to the kiosk's Capture X-ray was reverted (a required kiosk type would make every capture look priced in the daily digest although the kiosk bills nothing); every money write refreshes the patient's money cards, and the four doors that do not stay known limits; a paid in-chair row follows the one shared rule `appointmentAccess` (a non-administrator closes yesterday's visit, an administrator on a past day gives a reason, Cancel Visit only where the rule offers it), and after a 409 the Mark completed question stays open and the list is read again; only a PATIENT refund reads "Refund" (supplier payments and specialist payouts share the list); Outstanding Invoices uses one allow-list of statuses (issued, partially_paid, pending, partial, overdue), so a draft estimate is left out as the patient's own ledger already did, and the summary and three other readers follow it; every invoice status is written by `invoiceStatusLabel` and a raw word is a test failure; the receptionist keeps the Petty Cash provider buttons (the server allows her, she can already create a provider from Add Expense, Delete is a soft delete) and the Staff tab is gated like the providers tab; "Total spent" is relabelled with its window instead of moved onto the box's window (the petty log stays auditable); a completed activity's name is a snapshot stored when it is done (a patient archived later stays named to a non-administrator, like the SMS and audit logs; rows done before are not renamed), and `recordCompletion` fills a missing label but never overwrites one; the reversal and deposit-refund messages lose their journal-entry number; the plan chooser at check-in is not built; a draft estimate reads "Not yet confirmed" (true of every draft) and its Send to reception button is deleted (the route stays), with no backend change; ONE honorific rule in `packages/utils` (a name that already starts with Dr, Doctor, Prof, Professor, Mr, Mrs, Ms, Miss or Sir keeps it as typed, any other name gets "Dr." once), which also reaches patient texts and the Google calendar name (calendars already created are not renamed; no owner decision on patient texts is recorded, the reviewer could not verify that he wants the rule there too; cost if wrong: a patient text would need an exception); a status chosen in Appointment Details' Edit form is kept, and a moved `scheduled` visit becomes `rescheduled` only when Status was left alone (cost if wrong: a receptionist who changes the time and picks Confirmed gets Confirmed, which is what the phone call said; the server clears the old answer and re-arms the reminders on a real move); a real move of a confirmed visit is still stored as Rescheduled (P2-128); the Rows per page box keeps the size the table started on.

Built and left on purpose: no plan chooser at check-in (E-8(b): Check-in → Payment plan opens the patient's newest non-archived plan; a chooser needs the plan list in the sheet, a choosing step, a reset and about eight tests, and would change Accept payment too); the kiosk and the dead patient X-rays tab are unchanged; completed activities done before Task 8.22 stay unnamed (naming them needs a join to the patients table and an archived-patient ruling); the invoice composer, credit notes, bills, deferred revenue and specialist payouts still show journal-entry numbers in their messages; "Invoice paid" on the doctor's list names only the doctor's own estimate or invoice, and a doctor's estimate that reception confirmed reads "Invoice" (the estimates list has no `kind` field: adding it changes a pinned key list); a draft that is on no list (the remainder of a split confirm, a cancelled visit's draft) is only explained by a sentence; Mark completed is offered on a paid row only; four money doors (the Credit notes & voids tab, Delete payment, the composer's own buttons, the Activity row's invoice sheet) do not refresh the patient's money cards, and a receipt of several invoices nets each invoice; the reports app keeps its own receipt code and its uncaptioned receptionist card (only the footer was removed there, typecheck only), and the Team app's doctor appointment page, the patient app's appointments page and the reports app's dialog still print a visit's notes as one run; the statement PDF's title and page-break rule are checked at the HTML level only; walk findings F8, F19, F32, F41, F71 and F73 (notes and low items) and F42, F54, F61, F64 and F70 (decided to leave) were carried by no part; one decision is open for the owner and the accountant (P2-288: whether Confirm on an over-limit petty-cash expense is for administrators only; chapter 2 tells the receptionist to leave it to the administrator); on 2026-12-03 he answered that the clinic keeps the signed orthodontic paper once the scan is stored (chapter 2 says so in four places), and asked for the Skip question's wording and the "Signed" row with no scan to change (both built, P2-286 and P2-287).

Verification (controller, 2026-12-03): live checks on the practice copy against the owner's own servers (restarted by him, so the backend ran the new code) with the receptionist, the doctor, the administrator and the HR administrator signed in; every visit made for a check had its SMS box unticked and was cancelled afterwards, and the SMS log shows no new row since 25 Nov. Seen working: Ortho Consent stores the scan and the consent page opens it; Check In opens again 3 of 3; the red cross and the clock icon; the bell with a sheet open (a real press of Reviewed keeps the sheet and the typed text, and a reviewed alert stays quiet after a reload); the GH₵525 receipt with its discount and no footer; Save X-ray disabled until a type is chosen; the part-payment sentence, the Cancel Estimate question, the split sentence and the paid in-chair row with Mark completed; the refund row, Outstanding Invoices (11 rows, only Issued and Partially paid), the display names on Expenses and the Refunds & Reversals words; the doctor's day list, the Estimates & Plans rows, the Cases header, Add stage without Treatment Plan, the prescription Edit sheet and the Dosage box, the Ortho Consent list, the Skip question, "Registered at the clinic today", the Examination summary and "Mr Dan", a long Examination line staying inside its card (a 170-character line injected in the page: no sideways scroll), a plan item's Yes and Undo (Pending and, after the fix, Scheduled); two-line visit notes, Record Payment greyed (short, exact and over), Rows per page, the "arrived / booked" caption, the calendar cell names for both roles, and Confirmed in Edit's Status list with the final rule. Not seen live: the money cards after a new plan, the check-in receipt window, the statement PDF, the recare completion label, "Wallet credit" hidden for an empty wallet, the check-in writer of a visit note, and the title of Today's Appointments at 1440 px. Breakage checks: the controller ran the backend rows in memory (the live backend never written): D 7 of 7, then 15 of 18 (the other three read source text and were proved on copies), E 8 of 8, F 12 of 12 and 14 of 14, G 6 of 6; the portal rows were run on scratch copies of the portal because the in-memory runner is backend-only and the owner's servers hot-reload (B 70 of 70, C 60 of 60, D 85 of 85, E 44 and 30, F 53 of 53, G 31 of 31, the G fix round 10 of 10); Part A's 94 rows were written and pre-flighted but not run. Integration gate (source tree quiet): all 106 changed portal test files pass (four batches), the 9 changed backend DB-free files pass (103 tests), the honorific test in `packages/utils` passes (59 tests); typecheck is clean for the portal, the portal tests, the backend, the reports app and `packages/utils`; `pnpm audit:contracts` finds nothing blocking; Biome reports 0 errors over the 228 changed code files (old warnings only); the hidden-character scan finds 0 over 230 files. The reports and team test suites were not run (the owner's rule).

### Task 9: Chapters 2 and 3, into the HR app

**Files:**
- Create: `project-docs/staff-guide/02-receptionist.md`, `project-docs/staff-guide/03-doctor.md`; their
  pictures `project-docs/staff-guide/screenshots/ch02-NN-….png` and `ch03-NN-….png`
- In the app: two training modules in the HR app

**Interfaces:**
- Consumes: Part 2 and Part 3's register rows (only *keep* and fixed *change* flows) and the re-check
  screens; the approved chapter format (register header); chapter 1 as the model.
- Produces: two approved chapters and two unpublished modules; the plan for part 4 (HR admin).

- [x] **Step 0: Chapter 1 addendum — DONE 2026-11-24** (written 2026-11-24 as sections 17 to 27 with pictures ch01-48 to ch01-82 and three corrections; the owner approved the chapter the same day; the HR module "Staff guide — Admin setup" was updated by the same recipe the same day: 83 pictures, every one loads, still unpublished and unassigned; sections 8 and 11 now point to section 24) — chapter 1 is approved and loaded as the unpublished module "Staff guide — Admin setup", and the walk found set-up it does not cover. Write the addendum into `project-docs/staff-guide/01-admin-setup.md` (new sections after the last, same format; pictures `ch01-48-….png` onward, light theme, 1440×900) for the register's set-up rows 1.17–1.20 and for what the fix round added: the eight clinical option lists in Settings → Clinical & Charting (and that "Dental Review Items" is the legacy list); X-ray types, and an X-ray service linked to its type (Task 8.4); inventory units, storage locations and items (1.19); a lab base service, a vendor and its "Price to patient" (Task 8.4); the Services form's **"Pays doctor commission"** switch — off for Consultation (Task 8.3); **mapping the `lab_work` expense category to its account before the first lab case is ordered and paying a lab only from "Lab bills to pay"** (Task 8.7); that **Insurance is now hidden from the payment pickers** as well as the menu (section 6 says "leave Insurance and Wallet credit as they are"); the chapter's own go-live tick-list gains lines for registration numbers, Clinic Info's phone and address, Insurance off and the 2150 mapping; and re-read `01-admin-setup.md` ~684-686 ("the front desk may delete only …") against Task 8.10's delete gates; the doctor's **Registration number** (Task 8.16; it is typed in **Edit specialist**, there is no box in Add specialist; correct chapter 1's Module Visibility sentence at `01-admin-setup.md` ~225-226, "a hidden page can still be opened by its address", which is not true of Insurance for anyone but an administrator, and its money doors are closed by the server while the module is off); **Insurance** switched off in Settings → Module Visibility until it is used (Task 8.11); Clinic Info's address and phone; the expense categories and the petty-cash float. The owner approves the addendum *(gate)*; then the HR module "Staff guide — Admin setup" is updated by the same recipe (still unpublished, unassigned; re-run `guide-module-check.cjs`).
- [x] **Step 1: Write the two chapters — DONE 2026-12-03** (`02-receptionist.md`: 27 sections, 122 pictures
  `ch02-01` to `ch02-122`; `03-doctor.md`: 14 sections, 43 pictures `ch03-01` to `ch03-43`; the refresh pass
  after Task 8.22 and the independent reviews, chapter 2 in three parts and chapter 3 in one, were applied
  before the owner read them) — in the approved format, from flows seen working after the fix
  round. Each chapter covers its own role's flows in the order of the visit and says, at each hand-off,
  what the other person does at that point in one line (for example "the doctor sees the visit in
  Activity"). Pictures: light theme, 1440×900, no real contact detail, as chapter 1. After Task 8.22, chapters 2 and 3 get a refresh pass (the workaround sentences for the faults it fixed removed, the pictures that changed retaken, new pictures added: the worklist `.superpowers/sdd/production-walkthrough-plan/refresh-pass-worklist.md` counts 21 pictures to retake, 35 to check by eye and up to 15 new ones) and a second independent review before the owner reads them.
- [x] **Step 2: Owner approves each chapter — DONE 2026-12-06** (both chapters approved together: "I approve
  both chapters. If anything should come up later I will bring up and we fix it together"; the owner also
  asked that the next chapter, part 4, be written in a new session) *(gate)*. Changes go back into the file.
- [x] **Step 3: Load each into the HR app — DONE 2026-12-07** (`Staff guide — Receptionist`, 122 pictures,
  and `Staff guide — Doctor`, 43 pictures; every picture loads after a reload and is stored as a
  `private-file://` reference. Loading found that the guide's numbered steps started again at "1." after
  every picture in the Team app's reader, chapter 1 included: register P2-291, built the same day. The
  server's HTML clean-up now keeps `<ol start>`, and each chapter's HTML is restructured before the paste
  (`restructure-lists.cjs`) and checked against its source, in the editor after the paste and after a
  reload, and in the stored copy; chapter 1 was reloaded the same way with its own 83 stored pictures, its
  wording unchanged. A chapter is changed in its Markdown and reloaded by the recipe, never renumbered in
  the editor: the numbers after a picture are fixed) — **not published, nobody assigned** (modules
  `Staff guide — Receptionist` and `Staff guide — Doctor`), exactly as chapter 1 was (Task 5 Step 3's "How it
  was done": a Markdown-to-HTML step, the pictures uploaded through the app's own upload call, the HTML
  pasted into the editor, Save content). The helper scripts are kept in the project memory's `tools`
  folder (`build-chapter-html.mjs`, `restructure-lists.cjs` and its checks, the browser steps,
  `guide-module-check.cjs`; the folder's `README-guide-loading.md` gives the order). **Never press a
  module's Published switch or the Assign tab.**
  - **2026-12-07, after the load:** the owner decided P2-288 (only an administrator confirms a petty-cash
    expense above the limit; built the same day), so chapter 2 section 23 changed (step 3, a Mistakes line,
    a Hand-off line). **The module "Staff guide — Receptionist" was reloaded the same day** by the recipe for
    an EXISTING module: its 122 stored pictures placed by position (each picture's file name and `alt` text
    checked against the chapter), the editor and the stored copy checked as at the first load (220 numbered
    steps, 98 with a start number, 267 bullets, 122 private references, 0 signed links left), the stored
    copy compared with the one it replaced (the same 122 references in the same order; the only text
    differences are section 23's three), still a draft (`published` false, `assignedTo` empty, 0 progress
    rows). Part 5 (admin back office) teaches the administrator to confirm or flag them.
- [x] **Step 4: Confirm they stay drafts — DONE 2026-12-07** (`guide-module-check.cjs`: three rows, one per
  title, each `published = false`, `publishedAt` null, `assignedTo = []`, 0 progress rows, 0 signed links
  left; the register's Chapter column is filled for 1.17 to 1.20 and every Part 2 and Part 3 flow) — with
  the read-only query (`published = false`, `assignedTo = []`, `publishedAt` null, one row per title); mark
  the register's Chapter column for the Part 2 and Part 3 flows.
- [x] **Step 5: Plan the next part — DONE 2026-12-08** (the section "Part 4 — HR admin" below: Tasks 10–13,
  drafted from the screen inventory `project-docs/production-walkthrough/part4-screen-inventory.md`, three
  read-only surveys of the HR app, and reviewed for gaps by four independent read-only reviewers until none were
  left: R1 against the code, R2 against the rules and shape, R3 verifying the fixes, R4 verifying R3's; the flow list
  was shown to the owner on 2026-12-08, and their additions, drops and reorders go into Task 10 Step 1) (to be done
  at the START of a new session, the owner's request of 2026-12-06; the flow list is shown to the owner first) — part 4 (HR admin: staff records, payroll, leave, attendance, and the
  HR side of training on a throwaway module assigned to one test person; the Team app runs for the input
  only, design §3), appended in the same shape, flow list shown to the owner at the start of that session.


---

## Part 4 — HR admin (planned 2026-12-07, after chapters 2 and 3 were approved and loaded)

Design §3: the HR Administrator's work in the **HR app** (`http://localhost:5176`), walked as **Dan** (staff ID FDM-S0002, role HR Administrator, made in part 1; the owner types his password): staff records, payroll, leave, attendance, and the HR side of training in full (writing a module, its quiz, assigning, publishing, grading). Training is walked on a **throwaway test module assigned to one test person**, never on a guide module; it is the only module ever published, and only after it is assigned to that one person. Input that only the Team app can produce (requests, suggestions, profile changes, fix requests, quiz attempts) is made in the **Team app** (`http://localhost:5175`) by the test person, **Sarah Sackuah** (FDM-S0001), the only staff member with a phone, which is the owner's: not judged, no verdict, no chapter, and the register says which input was made that way (design §3). A hand-off to an out-of-scope role is checked on our side only. **One fix round (Task 12), one chapter (chapter 4, Task 13).** Problems found in part 4 are numbered **`P4-NN`**.

The flow list below was drafted from the code, not from memory: `project-docs/production-walkthrough/part4-screen-inventory.md` is the survey it comes from (three read-only Sonnet surveys of the HR app, the backend it calls and the Team-app side, 2026-12-07; every screen, its permission, its button labels, what it writes and sends; the code observations OBS-A/B/C; every text the part can cause, section E). Its banner says which claims the controller re-checked against the code. The plan was then reviewed for gaps by two independent read-only reviewers (one against the code, one against the design, the handover and the earlier tasks) and a third who verified the fixes (`p4-plan-review-R1/R2/R3.md` and `p4-plan-review-fixes.md` in the ledger folder). **This plan is shown to the owner before anything is walked** (handover, 2026-12-07); the owner adds, drops or reorders flows.

*Since 2026-11-24 the owner allows LOCAL commits (stage by name, never push; handover "Rules that still hold"); the Global Constraints' first line predates that.*

**What part 4 starts from** (read-only count, 2026-12-07; inventory header): 2 staff records (Sarah: Receptionist, the owner's phone, Team app; Dan: HR Administrator, **no phone**, so no Team app); the administrator and both doctors have no staff record, so the HR app does not list them; **every HR working table is empty** (no payroll run, payslip, tax bracket, request, punch, memo, task, review cycle, staff document); the seeded lists (4 request kinds with 14 types, 3 departments, 6 titles, 9 document types, 6 general tax rates); **3 training modules, all of them staff guides** (unpublished, assigned to nobody); no HR setting stored (all defaults); December 2026's accounting period open and the seven payroll accounts present (so a publish WOULD post its journal entry).

**Carried into part 4:**
- **P1-10** (the payroll tax tables are empty) — *its premise is corrected by the survey:* an empty table does not tax at zero; a pay run silently uses the 2024 PAYE schedule and SSNIT 5.5 % / 13 %, and only the pay builder's preview shows PAYE 0; "Seed 2026 defaults" writes the 2024 figures without saying so (OBS-B9, B27). **The change P1-10 asks for is still open** (the accountant's figures for the year; a line on BOTH payroll-tax tabs, the HR app's and the portal's, saying who confirms them; the seed's real year; the portal's silent replace) and goes to the fix round. Walked in 4.11 (HR app); the administrator looks at the portal's copy in 4.42 (never its Seed button); P1-10's register row is updated from what the walk sees.
- **P1-32** (the old Anviz address) — *its route half is settled from the code, never opened:* the portal's `/integrations/anviz` sends the browser to the hard-coded **production** address `https://hr.deneldental.com/attendance-device`, a page the HR app does not even have; `/hr`, `/hr/*`, `/staff` and `/team` do the same, and so do the links of the portal's Access Management "Find someone" list (`/hr/<id>`) (OBS-B35). The walk opens none of them (design §8: never production). The "Anviz Attendance" card that once led there is defined but not shown on the Integrations page (the register's P1-32 row already says so). The device settings themselves are HR → Settings → "Attendance Device" (administrator only; Dan's refusal in 4.26, the administrator's look in 4.42).
- **P2-291, its open half** (a picture nested INSIDE a numbered step makes the next step read "1.") — checked in 4.28 (the HR editor), 4.31 (the Team reader, input only) and 4.34 (a memo: in Dan's HR memo sheet after a page reload, and in the Team app's Memos as input; the portal's Notifications shows a memo as plain text, with no numbers at all).
- Not part 4: the two practice services SVC-000006 "Teeth whitening" (GH₵400) and SVC-000007 "Guide example service (do not approve)" (GH₵1) are **still pending** (read-only check, 2026-12-07): neither is billable; approving SVC-000007 would make a GH₵1 service billable in the practice copy. Told to the owner once, in Task 10 Step 1.

### Task 10: Walk part 4 — the HR administrator's core work: staff records, pay, leave, attendance, training

**Files:**
- Modify: `project-docs/production-walkthrough/register.md` — the Part 4 table under "## Flows", after Part 3's (part 1's columns, rows `4.NN`); "## Part 4 problems (P4-NN)" after "## Parts 2–3 problems"; the session-log line at the end; P1-10's and P1-32's rows updated from what the walk sees
- Create: `project-docs/staff-guide/screenshots/4.NN-<short-name>-<n>.png` while walking (the chapter's own pictures come later, Task 13, so they show the fixed screens)
- Read first: `project-docs/production-walkthrough/part4-screen-inventory.md` (sections E to H above all)
- Done when this plan was written (2026-12-08): `CLAUDE.md`'s project-docs row for the production walkthrough names the part-4 inventory

**Interfaces:**
- Consumes: part 1's people (Dan, Sarah, the administrator), the seeded HR lists, the empty HR tables, the approved chapter format (register header), the carried items above.
- Produces: rows 4.01–4.33 with Result and Verdict, problems `P4-NN`, screenshots, and the walk's practice HR data — one throwaway staff member, sample pay for Sarah, Dan and the throwaway, a draft December pay run, requests for Sarah, her Attendance ID, punches, one override and one fix approval, excuses and off-days on the throwaway, the walk test module and Sarah's two quiz attempts — each named in the register so it can be told apart later (Task 13 Step 5 puts it away).

**Who acts, in which window.** The walk driver (`memory/tools/walk-server.cjs`, started with the Bash tool's `run_in_background`) gives every named window its own cookies: **`hr-dan`** (Dan, HR app), **`hr-admin`** (the administrator, HR app: only where a flow says so), **`portal-admin`** (the administrator, portal: 4.26's one lateness run if the owner wants it, 4.42's looks and, if 4.37's lead flow is walked, the breakfast items), **`portal-sarah`** (Sarah, portal: the memo read and the task done, which need no code; her portal session for 4.33), **`team-sarah`** (Sarah, Team app, input only: her sign-in code is a real text to the owner's phone, and the owner reads it and types it) and **`public`** (signed out: the registration form, 4.09, and "Forgot password?", 4.10). The owner signs each window in. Its windows are not kept between driver starts: after a restart the owner signs each in again and Sarah's Team app needs a new code (E1). Say which login is acting at every step.

**Rules for this part** (with Task 6 Step 2's, and the handover's "Rules that still hold"):
1. **The guide modules are never touched.** "Staff guide — Admin setup", "— Receptionist" and "— Doctor" are looked at only in the Modules list: never their "Published" switch, "Assign" tab, "Assign to all learners", "Edit details", "Save content" or "Delete"; do not open them in the editor (the only exception is the guide-loading recipe of Task 13 Steps 0 and 3, which reloads a guide module by design). The walk's own module is named **"Walk test module — delete after part 4"** (never a title starting "Staff guide": the check in rule 11 counts every such title as a guide).
2. **The walk test module** is created with "Publish immediately" OFF, assigned to Sarah ONLY ("Assign to specific learners…"; never "Assign to all learners", which sits just above it), and published only after its Assign tab reads "Assigned to 1 learner" — a published module with nobody assigned goes to every staff member (OBS-C1).
3. **Real people's accounts.** Never deactivate, change the role of, reset the password of, offboard, or add or delete documents or contacts for Sarah, Dan or the administrator: those flows use the throwaway staff member. **Sample data goes on Sarah's and Dan's records only where a flow says so, and the owner agrees to this list in Step 1:** Sarah's and Dan's pay (4.12); leave and requests for Sarah (4.18–4.21); one harmless field changed through Sarah's profile change request (4.20, noted so it can be put back); Sarah's Attendance ID, punches, one override and one fix approval (4.23–4.25); one of Sarah's sessions signed out (4.33). Excuses and off-days (4.22) are made on the throwaway. Breakfast lead, a roster shift or a removed day (4.37, 4.40, 4.42) only with the owner's yes, on the throwaway where the screen allows. **An approved leave, uploaded punches and an attendance override cannot be undone from any screen** (an override can only be overwritten).
4. **Before every step that sends** (inventory section E), say what and to whom; only the owner's number may receive a text. Steps that text with no choice: a request decision (E4), a new task to Sarah (E5). **Never** "Repeat: Daily/Weekly" on a task (E6, every morning with no end). The lateness policy (E11) stays off; if the owner wants to see one lateness text, Dan switches "Enable weekly lateness queries" on, the administrator runs the job once from the portal's Integrations → Cron Engine → "Run" (in `portal-admin`; the job counts only the previous Monday-to-Sunday, so 4.23's punches must put Sarah late at least the set number of times in that week, or it texts nobody), Dan switches the policy off again in the same session, and Attendance → "Scoring" shows it off before the session closes. An Important or Critical memo (E7) only with the owner's yes; at that priority "Remind" (E8) needs a second yes; **never "Publish & notify" again after "Unpublish"** (E9: the same button re-publishes and notifies everyone). Never Bulk SMS, CRM e-mail or any outreach Send.
5. **No payroll run is published in this pass** (irreversible: OBS-B5; the figures are wrong until OBS-B1 / B2 are fixed). Drafts may be recalculated and deleted. Never "Unlink" a payslip (OBS-B4, B13). The PAYE / SSNIT table is complete before any run (4.11).
6. **No real-looking identity or bank numbers** (Ghana Card, SSNIT, TIN, bank or mobile-money account): leave them empty wherever the form allows (4.05's bank card is looked at only); where a form insists (the public registration form of 4.09 requires a Ghana Card PIN and a full bank set), type an obvious sample: the Ghana Card in its pattern with zeros (`GHA-000000000-0`), bank "Sample Bank", account name "Sample Name", account number zeros. Names and other details are invented; **every phone number and e-mail typed belongs to a consenting person (the owner's)**, including the registration form's required emergency-contact and next-of-kin phones.
7. **Never press** the name menu's "Sign out", "Change your password" or "Sign out my other devices" in any walk window, and never reset the password of Sarah, Dan or the administrator. The one exception is 4.33 (Dan signs out ONE of Sarah's sessions), agreed in Step 1; never "Sign out everywhere". The owner types every password and sign-in code; no picture while a code or password is on screen.
8. **No code changes during the walk**; every problem goes into the register as `P4-NN` with what was done, what happened, what should have happened, and a screenshot.
9. **Deletes.** The walk's own test rows (the registration invite, 4.09; a test document and contact; a test request kind and type; the test holiday; excuses; a test settings entry; the second memo and task; a draft pay run; the draft assessment) are deleted in their flows under ONE yes from the owner in Step 1, named there. Any other Delete or Archive is read and cancelled (Task 6 Step 2).
10. **Files.** The hand-made files (the CSV of punches, the test PDF, the test pictures) are made in the session scratchpad with invented data only. Downloads (the data sheet, the ledger PDF, a payslip, the handbook's `.md`) are taken from the throwaway's record where the screen allows (a data sheet carries the person's phone and e-mail, OBS-A24). **In the walk driver** there is no pop-up blocker and no download folder: the snippet that presses a download button catches the `download` event and saves the file into the driver's out folder (the session scratchpad), never into the repo; it listens for a `dialog` before "Print / Download Ledger" (a failure there shows only in a native alert, which the driver would otherwise dismiss unseen); a page that opens a new tab makes that tab the window's page until it is closed, and then the window's page is a new blank tab: send it back to the app's address (the sign-in is kept); the owner closes any print preview.
11. **Checks while walking** (read-only): `guide-module-check.cjs` (project memory `tools`) and a count of published modules at Step 1, right after 4.30 and at Step 3 (the three guide rows unchanged: `published = false`, `assignedTo = []`, 0 progress rows; published modules: 0 before 4.30, exactly 1 after it, the walk test module, assigned to Sarah's staff id only); after every send (E1, E2, E4, E5, and E7 / E8 / E11 if the owner allows them), the newest rows of the SMS log, read-only, printing only the number's last three digits: they must end 720.
12. **Clinic-wide settings** (leave allocation, scoring, features, the HR Settings lists): note the stored value before a change and put it back afterwards; test entries are named "Walk test …" and deleted in their flow; the test holiday is dated in January 2027, outside the December figures. **The pay and leave flows (4.11 to 4.21) are written for December 2026:** a salary counts in a run only if it was saved by the run's last day, and HR cannot file a leave that starts in the past; if 4.11 to 4.21 do not all fall in December 2026, use the month each flow is walked in: 4.21 needs a draft run for the month its leave dates are in (salaries saved earlier still count there), the tax table's Year is the run's year, and the test holiday goes in the month after.

- [x] **Step 1: Open the session** *(done 2026-12-08: the owner kept the list as it is and approved every suggestion; the decisions are at the head of the register's Part 4 table)*

Read the register, the design §3–§9, the inventory (sections E to H first) and the ledger's last ~40 lines. Check, read-only: the backend answers at `http://[::1]:3000/api/health` and runs current code (the owner's `tsx watch` has twice stopped reloading); the HR app (`:5176`), the Team app (`:5175`) and the portal (`:5173`) answer; rule 11's checks read as expected. Start the walk driver and have the owner sign in `hr-dan` (the other password windows when a flow first needs them; `team-sarah` is signed in at 4.19, its first use, E1; rule 10 says how downloads and print windows are handled in the driver). Then ask, in plain words, before anything is created:

1. **The test person** for every Team-app input is Sarah; each Team-app sign-in texts one code to the owner's phone (E1).
2. **The throwaway staff member** Dan adds in 4.04: an invented name, role Staff, no phone, and an e-mail the owner names (proposed: a plus-address of the owner's own Gmail, for example `dentaldenel+hrtest@gmail.com`, which reaches the owner if anything is ever sent; nothing in part 4 e-mails). The owner types its initial password. It can sign in nowhere.
3. **The sample data on Sarah's and Dan's own records** (rule 3's list), with what cannot be undone: an approved leave, uploaded punches and an attendance override stay for good.
4. **One yes for deleting the walk's own test rows** (rule 9's list).
5. **4.33: may Dan sign out one of Sarah's sessions?** It signs one of her walk windows out (the owner signs it in again; a Team-app session also costs one more code, E1). Never "Sign out everywhere".
6. **Sample figures**: the monthly salaries for Sarah, Dan and the throwaway (whole cedis); the 2026 tax table: "Seed 2026 defaults" (the 2024 figures, as samples) or the accountant's whole 2026 table typed in.
7. **Payroll**: drafts only in this pass; publishing (a permanent journal entry, a locked period, payslips in the Team app) is decided at the re-check, once the figures are right.
8. **The texts the walk cannot avoid** — one per Team-app sign-in (E1), one registration code (E2), one per request decision (E4: about four), one for the task to Sarah (E5) — and the optional ones (one Important memo, one lateness text); **the screens behind a switch or half built** (Roster, Org chart, Review Cycles, Breakfast's lead flow): walk, look only, or leave out; and the other on-the-spot yeses, asked now: Sarah as "Breakfast lead" (4.37), a roster shift on the throwaway (4.40, permanent), a removed and restored day on the throwaway (4.42), an edit of the handbook (4.36, live to every staff member at once), rejecting the emergency-support request (4.18, one more text).
9. **OBS-B1** (every salary reaches the pay run 100 times too small): walk payroll as it is and record it (proposed: it blocks nothing; the fix round fixes it and says what happens to the salaries saved during the walk), or, as the owner's own choice, have that one fix built first under Task 8's rules (test first, independent review), in which case the walk sees only the fixed figures.
10. Keep Claude driving (confirmed in parts 1–3).

Tell the owner once: the two practice services are still pending (above). Then show the flow list below in plain words; the owner adds, drops or reorders. Write the agreed list into the register (the new Part 4 table).

Draft flow list (D = Dan, A = the administrator, S = Sarah, input only; O = the owner on a public page). *Sends* names the texts from inventory section E; *Watch for* is what the code survey saw (OBS-n are explained in the inventory, section D); the walk confirms or corrects it.

| ID | Who | Flow | Where | Sends | Watch for |
|---|---|---|---|---|---|
| 4.01 | D | Sign in to the HR app; the Overview | `/auth/login` → Overview `/dashboard` (stat cards, eleven cards, "New Staff", "Assign Task") | — | the cards on an empty database; "Upcoming birthdays" and "Upcoming anniversaries" stay empty from 2 to 31 December whatever is entered (OBS-A1); "Expiring credentials" and "Lifecycle tasks in flight" can never fill (OBS-A3, A4); "Recent new hires" counts the creation date (OBS-A13); `/access-management` by address shows the administrator-only message |
| 4.02 | D | My profile | name menu → "My profile" | — | look only (rule 7); the details are the login's, not the staff record's (OBS-A6) |
| 4.03 | D | Find a staff member; the staff page | Staff `/staff` → search, row menu "View" / "Edit"; the page's tabs Timeline, Profile, Documents, Access, Compensation, Performance, Sessions | — | PRIVACY: the list carries every Ghana Card, SSNIT, TIN and bank number to the browser (OBS-A24); the "Specialists" link leads nowhere (OBS-A11); the row menus' refusals on Dan's own row and on Sarah's Delete |
| 4.04 | D | Add a staff member: the throwaway test person | Staff → "Add Staff" (Identity, Contact, Employment, Pay, Access) → "Create member" | — | the roles an HR Administrator may give (Staff, Receptionist, Lab Technician) and each role's hint; the "Active" switch is ignored (OBS-A9); a blank "Date of joining" becomes today (OBS-A10); an e-mail and a password are demanded of a Team-app-only person (OBS-A27) |
| 4.05 | D | Keep a record up to date: Identity (with a photo), Personal, Employment, Contacts; the bank card; the data sheet | the throwaway's page → Profile → each card's "Edit" ("Upload photo": a harmless test picture); "Contacts" → "Add contact" / remove; the bank card (look only, rule 6); Staff → the throwaway's row menu → "Data sheet (PDF)" | — | **do not switch on "Clinical practitioner"** (it makes a bookable provider, OBS-A8); an e-mail change does not change the sign-in (OBS-A6); department, probation and contract dates and the manager cannot be edited, and the department shows as a raw word (OBS-A5); the employment lists differ from Add Staff (OBS-A14); contacts are kept twice (OBS-A16); the data sheet's download is not logged (OBS-A24) |
| 4.06 | D | Staff documents | the throwaway's page → "Documents" → "Add Document" (a harmless test PDF) → "View", "Download", "View access log", "Delete" | — | no expiry date can be set; Delete leaves the file in storage (OBS-A23); the access log fills only from the Team app (the throwaway cannot sign in): read it empty |
| 4.07 | D | Access: role, password reset, clinic tag | the throwaway's page → "Access" → "Edit access" | — | "What this person can do" reads "Permissions unavailable." for Dan (OBS-A2); role Staff → Lab Technician → Staff; "Reset password" acts on one press and signs the person out everywhere (OBS-A17; the owner types the new password); "Clinic tag" is not under the login rule (OBS-A18): look only; "Offboard staff member" disabled for Dan |
| 4.08 | D | Deactivate and reactivate | Staff → the throwaway's row menu → "Deactivate" → "Reactivate" | — | the questions and the result lines; never on Sarah (rule 3); Delete is the administrator's (it offboards: final) |
| 4.09 | D, O | Invite a new hire to register themselves | Staff → "Generate link" (check the link starts `http://localhost:5175`, OBS-A20) → (owner, in `public`: the link, his own number, the four steps, consent, submit) → "Pending registrations" → "Review" → System role **Staff** → "Approve & create account" → "Reject" → delete the invite | E2 (one code to the owner's phone; in development it is also shown on the page) | invented details, the Ghana Card and the bank set as rule 6's samples, every phone the owner's; the approval is refused ("Phone number is already assigned to another staff (Sarah Sackuah).") because the number is Sarah's; the review's "Assign later (Access Management)" hint promises a Team app the person may not get, and words point Dan at Access Management (OBS-A7, A19) |
| 4.10 | D | "Forgot password?" on the HR sign-in page | `public` → `/auth/forgot-password` | — | look only: Dan has no phone and the administrator no staff record, so neither can use it; the only number on a staff record is Sarah's, and finishing would change her password (E3) |
| 4.11 | D | Payroll tax tables (PAYE and SSNIT) for 2026 | Tax Configuration → "Payroll Taxes & Brackets" → Year 2026 → "Seed 2026 defaults", or the whole table typed with "Add bracket" (PAYE from 0, each upper bound the next lower bound, the last open; SSNIT between 1 and 25 %); otherwise "Add bracket" is opened and cancelled; a bracket's edit and delete questions opened and cancelled; once all three tax types exist (PAYE, SSNIT employee, SSNIT employer): "Seed 2026 defaults" again → "Seed brackets" (the year is full: the server refuses and writes nothing) → "Replace all 2026 brackets?" → "Cancel"; "General Taxes"; "Loans Configuration" | — | P1-10 (above); an incomplete table makes every "Draft pay run" fail with "Internal server error" (OBS-B31); nothing says the seeded figures are 2024's or that the accountant must confirm them (OBS-B27); Dan's "General Taxes" shows "No active rates." and "Set rate" is refused (OBS-B17); "Loans Configuration" says "Coming soon" while loans are said to be deducted (OBS-B12) |
| 4.12 | D | Set a person's pay | Staff → person → "Compensation" → "Payment Profile Builder" → "Save Compensation Profile" (Sarah, Dan, the throwaway) | — | **MONEY: the figure is stored 100 times too small (GH₵3,000 → GH₵30.00, OBS-B1)**, hidden by the builder's own reopen; whole cedis only (a value with pesewas fails after the old salary was deleted); "Overtime tax treatment" is not saved (OBS-B10); loan and other deductions lower the tax (OBS-B11); Dan can set his own pay (OBS-B26) |
| 4.13 | D | Draft the December pay run; look at it; recalculate; delete; draft again | Payroll Runs → "New pay run" (Name, 2026-12-01 to 2026-12-31) → "Draft pay run"; row "View breakdown", "Print / Download Ledger", "Recalculate run", "Delete draft run"; draft it again and leave that draft for 4.21 | — | MONEY: the toast's gross shows OBS-B1; every active staff member is drafted and "On payslip" is ignored (OBS-B8); the ledger PDF mixes pesewas and cedis (OBS-B2); never two drafts for one period (OBS-B7) |
| 4.14 | D | Payslips: list, view, print; a person's payslip history | Payslips `/payslips` → "View", "Download"; Staff → person → "Compensation" → "Payslip history" | — | PRIVACY; the document mixes units and its lines do not add up (OBS-B2); a salary set mid-month is missing from the lines (OBS-B3); "Download" opens the print dialog (OBS-B32); never "Unlink" (rule 5) |
| 4.15 | D | Publish a pay run — read the question, do not confirm | Payroll Runs → "Review & publish" → read → "Cancel" | — | IRREVERSIBLE (OBS-B5): no reverse, the period locks, a journal entry is posted (DR 5100 / 5120, CR 2330 / 2340 / 2350 / 1230) and the payslips reach the Team app; a posting that misses the books is never reported (OBS-B6); the publish itself is decided at the re-check (Task 12 Step 4); the disbursal is the administrator's, in the portal (part 5) |
| 4.16 | D | Leave allocation and a person's entitlement | Requests → "Leave settings" → "Leave allocation" → "Save" (rule 12); the throwaway's Employment → "Annual leave entitlement (days/year)" | — | defaults 20 days = 10 annual + 10 casual; a lower total could refuse 4.18's approval; leave counts Saturdays while attendance does not (OBS-B16) |
| 4.17 | D | Request kinds and types | Requests → "Request types" → "Add request" / a type's add, switch, delete ("Walk test …" entries only) | — | the four built-ins cannot be deleted; a type payroll relies on ("Unpaid leave") can be deleted (OBS-B24): seen from its enabled trash icon, **never pressed** (4.21 needs it); no question before a delete |
| 4.18 | D | File requests for someone; approve one; an emergency amount | Requests → "File request" (Sarah, Leave, Annual leave, future dates) → the row → "Review request" → "Approve"; then "File request" (Sarah, Emergency support, a whole amount such as 50) → read the row and the review sheet | **E4: one text to the owner's phone, no box** (the emergency request stays pending unless the owner accepts one more text) | the Subject shows the stored key ("Leave · annual leave", OBS-C33); the text's words and its "bulk" log type (OBS-C16); hand-off: Attendance → "Excuses" shows one excused day per calendar day; no button undoes an approval; the emergency amount goes into a pesewa column as typed (OBS-C18) |
| 4.19 | S, D | A request and a suggestion made in the Team app; reject one, approve one | `team-sarah` (E1): Home → "Pending requests" → "My Requests" → "New" (a Permit); "Suggestions" → "Submit a Suggestion"; `hr-dan`: Requests → "Time off & permits" → "Reject" with a comment; "Suggestions" → "Approve" | E1; **E4 twice** | the request list sends each requester's whole staff row to the browser (OBS-C20) |
| 4.20 | S, D | Profile changes asked for in the Team app | `team-sarah`: Profile → two change requests on a harmless field (for example "Digital Address"; never her e-mail or phone); `hr-dan`: Requests → "Profile changes" → "Approve" one, "Reject" the other | E1 if her Team window was lost | approving writes the field at once (noted, to be put back, Task 13 Step 5); an e-mail or phone change would also change her sign-in, with no login rule (OBS-C21) |
| 4.21 | D | Unpaid leave in the pay run | Requests → "File request" (Sarah, Leave, Unpaid leave, December dates) → "Approve" → Payroll Runs → the December draft → "Recalculate run" | **E4: one text** | MONEY: the gross falls but no payslip line says why (OBS-B15); Saturdays are counted (OBS-B16) |
| 4.22 | D | Attendance set-up: holidays, off-days, excuses, scoring | Attendance → "Holidays" (a "Walk test" holiday in January 2027, then deleted), "Off-days" and "Excuses" (one date and "Exclude a date range", on the throwaway), "Scoring" (rule 12) | — | deletes with no question (OBS-B29); **"Enable weekly lateness queries" stays off** (rule 4); Dan tries one excuse on his own row: refused before anything is written |
| 4.23 | D | Attendance without a device: an Attendance ID, a CSV of punches, the raw log | Staff → Sarah → Identity "Edit" → "Attendance ID"; Attendance → "Upload CSV" (a file made by hand, inventory F12, with one extra row for an unknown ID); Settings → "Raw Logs" → the unmapped row → "Map to Staff" → the throwaway → "Save Mapping" | — | the upload's toast never shows the file's errors (OBS-B20); the times are read as UTC (Accra is UTC+0); mapping sets the throwaway's Attendance ID |
| 4.24 | D | Read and correct attendance | Attendance → "Records" (List, Calendar, Day; Month); a row → the person's month; Day view → the pencil → "Override Attendance" → "Save Override" (one of Sarah's days); to see OBS-B21, deactivate the throwaway first and reactivate it afterwards (no send) | — | the rest of December is counted absent (OBS-B33); deactivated and deleted staff stay listed as absent (OBS-B21); the Day view does not reload after an override, a day with no punch cannot be corrected, and a refusal reads only "Failed to override" (OBS-B20) |
| 4.25 | S, D | A fix request from the Team app | `team-sarah`: "Register" → "Request fix"; `hr-dan`: Attendance → "Fix Requests" → "Approve & Update" | E1 if her Team window was lost | no state check, no own-record rule, the person is not told (OBS-B18) |
| 4.26 | D, A | The lateness log; the attendance device | Attendance → "Lateness Log"; Settings → "Attendance Device": the fields load empty for Dan; he presses "Save Configuration" once with them empty (refused before anything is stored); no test button; the administrator saves nothing (4.42) | — (E11 only as rule 4 says) | the banner when the policy is off; Dan's refusal shows a raw key ("Insufficient permissions: settings:update", OBS-B17); "Test Webhook Connection" would leave a real test punch (OBS-B19) |
| 4.27 | D | The Training hub | Training `/trainer/training` → "Modules", "Assessments", "Learners" | — | the three guide modules show as Draft: the list only (rule 1); "Drafts are only visible to you" is untrue (OBS-C1); two unlinked pages, `/trainer/home` and `/trainer/profile` (OBS-C11) |
| 4.28 | D | Write the walk test module, with the P2-291 check | "New module" ("Walk test module — delete after part 4", "Publish immediately" OFF) → "Create module" → "Content": a numbered list with a picture nested under step 1 and a second paragraph, then step 2; a second list with the picture outside the list and step 2 typed as "2." → "Save content" → reload the page | — | P2-291's open half: the step after a nested picture reads "1." after the reload; no leave-page prompt in the editor |
| 4.29 | D | Its quiz and its settings; a standalone assessment, made and deleted | "Questions": two "Multiple choice", one "Scale (Likert)"; "Passing %" filled (for example 75); "Timer (min)" empty → "Save questions"; ⋮ → "Edit details" → "Allow Reassessment" ON → "Save". Then "Assessments" → "New assessment" (a draft, "Publish immediately" OFF, never assigned) → its page → ⋮ "More options" → "Delete" → confirm | — | an empty "Passing %" reads "None" but means 70 (OBS-C5); the quiz clock starts when the module is opened (OBS-C6); a Scale-only quiz is never graded (OBS-C2); retakes are off by default; the delete question says it removes all learner progress |
| 4.30 | D | Assign it to Sarah only, then publish | "Assign" → "Assign to specific learners…" → Sarah only → "Assign (1)" → label "Assigned to 1 learner" → only then the "Published" switch; then rule 11's checks | nothing (checked) | rule 2; neither switch asks first; no named audit row (OBS-C8) |
| 4.31 | S | Sarah reads it and takes the quiz, twice | `team-sarah`: "Training" → the card → read (the step numbers after the pictures, in the reader and in "QUICK") → "Start Assessment" → one Multiple-choice answer wrong → "FINISH ASSESSMENT" ("Score 50% — needed …") → "Start Assessment" again → all correct → "Passed" | E1 if her Team window was lost | input only: Verdict and Chapter read "— (input only)"; the toasts and the step numbers are recorded |
| 4.32 | D | Grade it; follow the learner | Training → "Assessments" → the one "Pending" row (the pass) → feedback → "Mark reviewed"; "Learners" → Sarah | — | the failed attempt is listed nowhere, the grader cannot see the answers, the feedback never reaches the learner (OBS-C4) |
| 4.33 | D | Signed-in devices on a staff page | Staff → Sarah → "Sessions" (her portal and Team-app sessions) → "Sign out" ONE (Step 1 question 5); Dan's own record's Sessions tab | — | it signs one of Sarah's walk windows out (the owner signs it in again); a Team-app session also ends her phone's trust (E1 next time); never "Sign out everywhere"; on his own record Dan is pointed to My profile |

**Not walked, and why** (each is in the inventory; the fix round takes it up from the code where it is a fault):
- publishing a pay run and the portal's disbursal — rule 5; decided at the re-check (Task 12 Step 4); the disbursal is part 5;
- "Unlink", "Link & Rerun" and a payslip's Delete — rule 5 (OBS-B4, B13);
- a bracket's edit and delete, and "Delete and re-seed" — the last wipes the year's table (and is refused once a draft touches the year); 4.11 reaches each question (the replace question through a second "Seed brackets" on a full year) and cancels it;
- a "Repeat: Daily/Weekly" task — rule 4 (E6, OBS-C22: from the code);
- the lateness policy left on, an Important memo and its reminder — rule 4, unless the owner asks;
- a rejected leave deleting excused days it did not make (OBS-C17) — from the code;
- the casual-quota "Management override" → "Approve anyway" — it needs more casual leave than the walk files;
- the handbook's "Import .md" — it replaces the editor's content;
- the Team app's own readers beyond the input (the handbook's numbering, OBS-C12; the payslip view) — design §3: not judged;
- the registration link's production address (OBS-A20), the portal's old HR addresses and the links of its Access Management "Find someone" list (OBS-B35, P1-32) — they lead to the production address: never opened or clicked;
- a module's unassign — the only learner cannot be unticked ("Assign" is disabled with nothing ticked), and unassigning keeps the progress row (OBS-C7): from the code;
- the HR forced password change — walked in part 1 (1.14);
- Delete / Offboard of a person — the administrator's, final (Task 13 Step 5);
- screens and routes no screen reaches — professional credentials, onboarding checklists, managers, staff loans, job grades, compensation history, single payslips, approval chains, the staff attendance tab (inventory G8).

**Questions the walk will put to the owner** (real decisions, decided on the spot and recorded in the register; inventory sections D and H have the reasoning). Everything else the survey found is a fault and goes to the fix round without a question (the owner's rule): among them the quiz clock that starts when the module is opened and an empty "Passing %" that means 70 (OBS-C5, C6), the request text that prints the stored key and is logged as bulk (OBS-C16), unpaid leave missing from the payslip (OBS-B15), the salary and payslip units (OBS-B1, B2), the publish warning that never shows (OBS-B6).
1. **Training audience:** a module published with nobody assigned goes to everyone today, while the screens say "Not assigned" — keep that (saying so, and asking before publishing) or send it to nobody (OBS-C1)? And should a module with no quiz be completable ("Mark as read"), since today it never is (OBS-C3) — this decides whether the staff guides can later be training.
2. **Grading:** should the grader see the learner's answers, and the learner see the grader's feedback? Should "Scale (Likert)" questions stay, since they are never graded (OBS-C2, C4)?
3. **Request decisions** always text the requester: keep that, or let HR choose for each decision (OBS-C16)?
4. **A repeating task** texts every morning with no end: stop at the due date, after a number of days, or leave it (OBS-C22)?
5. **A published pay run cannot be reversed**, though the screen says "Reverse it before re-running this period": build a reversal (a big change, design §6) or change the words (OBS-B5)?
6. May an HR Administrator **set and publish his own pay** with no second person (OBS-B26)?
7. Who may make a staff member a **bookable clinical provider** ("Clinical practitioner" needs only staff rights, OBS-A8)?
8. **The HR Administrator and the Team app**: change the promise "Signs in to: HR app · Team app", or let him in (Team-app code, Task 12 Step 1) (OBS-A7)?
9. **Pay and attendance**: absences and lateness never change pay, only approved unpaid leave does (OBS-B14); leave counts Saturdays while attendance does not (OBS-B16): intended?
10. **Half-built features** the screens advertise — professional credentials, onboarding checklists, review cycles, the roster, compensation history (OBS-A3, A4, C24, B23, B28): build, or take out what advertises them?

- [x] **Step 2: Walk each flow, in order** *(done 2026-12-08: 4.01–4.33 walked, the flows that need only Dan first while the owner was away; P4-01…P4-88)* — as Task 6 Step 2, under the rules above. Expected per flow: a filled register row (the input made in the Team app named as such), a screenshot of every screen the guide will describe, and a `P4-NN` row for every problem. Chapter pictures only after the fix round (Task 13).

- [x] **Step 3: Close the session** *(done 2026-12-08, with Task 11's)* — rule 11's checks; then as Task 3 Step 3: the session-log line, the problems in plain words (most serious first), the memory note (`denel_uat_and_training_guide.md`). The register alone must be enough for a fresh session to carry on. Task 10 may take two sessions; the second starts from the register's last walked row.

---

### Task 11: Walk part 4 — the HR administrator's other work

**Files:** the same register section, problem numbering and screenshot names as Task 10.

**Interfaces:**
- Consumes: Task 10's practice data (Sarah's punches and quiz attempts feed Performance; the throwaway staff member), the owner's answers to Task 10's questions, Task 10's rules (all twelve apply).
- Produces: rows 4.34–4.42 with Result and Verdict; more `P4-NN`; memo 1 and task 1 kept for chapter 4's pictures.

| ID | Who | Flow | Where | Sends | Watch for |
|---|---|---|---|---|---|
| 4.34 | D, S | Memos | **Memo 1** (Audience "Target specific staff members" → Sarah; Priority Info; its content carries the same numbered list with a nested picture as 4.28, P2-291): "Add new memo" → "Create Memo" → the row → "Publish & notify" → "Read receipts" (0 / 1) → "Remind 1 unread" → Sarah, in `portal-sarah`: Activity → Notifications → "Memos & announcements" → "Mark read" (the portal shows a memo as plain text) → "Read receipts" (1 / 1) → the step numbers read in Dan's memo sheet after a page reload, and in `team-sarah`'s Memos (input only; E1 if her Team window was lost) → "Edit" → kept. **Memo 2** (Info; Audience: the "Doctor" role chip only): "Publish & notify" (expect only "Memo published": nothing was sent; the proof is "Read receipts" 0 / 0 and "Remind 0 unread" greyed) → "Read receipts" (0 / 0) → "Unpublish" (then never press that button again, rule 4) → "Delete" | E7 and E8 as pushes only (Info), to Sarah; memo 2 reaches nobody; optional, with the owner's yes: one Important memo to Sarah (one text; its "Remind" a second yes) | no question before "Publish & notify" and no word on which priorities text (OBS-C13); the same button re-publishes and notifies again (OBS-C14); memo 2 shows that the "Doctor" chip reaches nobody, which chapter 3 §11 contradicts (OBS-C15) |
| 4.35 | D, S | Tasks | **Task 1**: "Assign Task" (Sarah; Repeat: None) → "Assign (1)"; Sarah, in `portal-sarah`: Activity → Notifications → "My tasks" → "Mark task done" → kept. **Task 2**: "Assign Task" → "Assign to me" (Dan has no phone: no text) → "My tasks" → tick → "All tasks" → the trash ("Delete task") | **E5: one text to the owner's phone** (task 1 only) | never Repeat (rule 4); the trash deletes with no question (OBS-C22) |
| 4.36 | D | HR Handbook | HR Handbook `/handbook` → read → "Download .md"; an edit only with the owner's yes ("Save changes" is live to every staff member at once, no draft, OBS-C28) | — | the Team app's handbook reader numbers every step "1." (OBS-C12): recorded from the code, the reader is not opened (design §3) |
| 4.37 | D (A and S if the lead flow is walked) | Breakfast | Breakfast `/breakfast` (the notifications switch, the empty cards) | — (E10 only if the lead flow is walked) | look only unless the owner wants the lead flow (it needs breakfast items in the portal's inventory and Sarah as "Breakfast lead", rule 3; the Team app's own menu says "coming soon", OBS-C27) |
| 4.38 | D | Performance Reviews | Performance Reviews `/performance` → this month → a row; Staff → person → "Performance"; to see OBS-C26, deactivate the throwaway first and reactivate it afterwards (no send) | — | attendance (60 %) + training (40 %): the training part shows 4.31's pass, the attendance part the December absences (OBS-B33); deactivated staff are not filtered (OBS-C26) |
| 4.39 | D | Review Cycles | Review Cycles `/review-cycles` | — | a shell: nothing reads a cycle and none can be deleted (OBS-C24); look only unless the owner wants a cycle made (it stays for good); "Move a draft to active to open self-assessments" is untrue |
| 4.40 | D | Roster, Org chart and Review cycles (behind switches) | Settings → "Features" → "Roster" / "Org chart" on → their pages → off again; the "Review cycles" switch (rule 12) | — | only as the owner chose in Step 1 question 8; Roster has no unassign, edit or delete and nothing reads it (OBS-B23): a shift is assigned only to the throwaway, with the owner's yes; no screen sets a manager, so the Org chart is flat (OBS-A5); "routes are hidden when off" is untrue (OBS-A26) |
| 4.41 | D | HR Settings lists | Settings → "Titles", "Employment", "Departments", "Documents": add a "Walk test …" entry, switch it off, delete it | — | deletes with no question (OBS-B29); an "Employment" row's "Behaviour" can be changed while in use: changed only on the test row; the tab is not addressable by URL |
| 4.42 | A | The administrator in the HR app and the portal: what differs (look only) | `hr-admin`: a staff page's Access tab ("What this person can do", "Where they can sign in", bundles, "Offboard staff member": read, not pressed); the administrator's role list in the throwaway's Access → "Edit access" → "System role" (read, then "Cancel"; nothing typed); Tax Configuration → "General Taxes" ("Set rate" opened and cancelled); Settings → "Attendance Device" (no Save, no tests); attendance "Remove" / "Restore" on the throwaway's day only, restored. `portal-admin`: Settings → Finance & Billing → Taxes & Levies → "Payroll Taxes & Brackets" (P1-10's screen; never its "Seed 2024 defaults") | — | the differences only (part 1 walked his set-up); a saved rate closes the old row, and a service that stacks that tax by id silently loses it (OBS-B34; no service does today); for the HR Administrator and External Trainer roles the hint "Signs in to: … Team app" is untrue (OBS-A7); offboarding the throwaway is Task 13 Step 5 |

- [x] **Step 1: Show the owner the list** (with Task 10's, at the start); they add, drop or reorder. Write it into the register. *(done 2026-12-08)*
- [x] **Step 2: Walk each flow** as Task 10 Step 2. *(done 2026-12-08: 4.34–4.42 walked; P4-01…P4-91 in all)*
- [x] **Step 3: Close the session** as Task 10 Step 3. Then the fix round (Task 12). *(done 2026-12-08: rule 11's checks clean, the session-log row, the memory note; the ten policy questions put to the owner)*

---

### Task 12: Part 4 fix round and re-check

*The shape of Task 8; written in full after the walk, when the problems are known.*

**Files:**
- Modify: `project-docs/production-walkthrough/register.md` — a section "Part 4 fix round — the list" (decided / kept / settled later / answered, as part 1's and parts 2–3's), the Fix and Re-check columns of the Part 4 table, and each P4-NN row's status
- Modify: this plan — Tasks 12.1, 12.2, … appended under this task, in build order, with a coverage table (every P4-NN problem in exactly one task, or in "Not in this round" with its reason; a column "chapter sections it touches" naming any section of chapters 1 to 3 the fix changes)
- Modify: `CLAUDE.md` — the lines a fix makes false, and a bullet for each new rule a test enforces (as Tasks 8.1–8.22 did)

**Interfaces:**
- Consumes: the Part 4 rows and P4-NN problems (Tasks 10 and 11), the owner's answers to the questions the walk put to them, the inventory's code observations.
- Produces: fixed flows, each re-walked; the Re-check column filled; Tasks 12.N in this plan; the list of chapter 1–3 sections a fix changed (for Task 13 Step 0).

- [ ] **Step 1: Go through the problems with the owner.** In plain words, most serious first; each fix that needs a policy or design choice is asked, not guessed (design §6.2); defaults taken without asking are listed for the owner to overrule, as Task 8 did. A change that turns out to be a new feature (for example a credentials screen, OBS-A3, a working review cycle, OBS-C24, or a pay-run reversal, OBS-B5) is decided case by case: build it in this round or split it off (design §6, "Big changes"). **A fix that needs Team-app code** (for example a completable reading module, OBS-C3, the learner seeing feedback, OBS-C4, the quiz clock, OBS-C6, the HR Administrator in the Team app, OBS-A7, unpaid leave on the payslip, OBS-B15, the payslip's units, OBS-B2) **is a scope decision for the owner** (design §3: the Team app is out of this walkthrough): build it here or split it off.
- [ ] **Step 2: Append the fix tasks to this plan** (Tasks 12.1 onward): read-only code surveys first, one Sonnet agent per group of problems, reports as files; each problem in exactly one task, with a coverage table checked against the register; then independent read-only reviewers who get the register and the plan, not the author's conclusions, and a third who verifies their fixes (the owner's rule of 2026-11-11). Every fix says what it does to the rows the walk left (for OBS-B1: the salaries saved during the walk are entered again, or converted, in the practice copy; a salary entered again counts only in a run whose period ends on or after the day it was saved). Expected: the owner says "Go" on the list.
- [ ] **Step 3: Build the fixes**, in order, under **Task 8's "Rules for every fix task"** (test first, targeted tests only, the breakage check of every new rule, the database residue check after any integration test, `pnpm typecheck:tests` as the hard CI gate, Biome on the touched files, `pnpm audit:contracts` when a route or a frontend call changes, Sonnet agents only, one independent review per task). HR-app tests: `pnpm --filter hr test <files>` (Node by default; a `.test.tsx` opts into jsdom with `// @vitest-environment jsdom`). **Team-app code, if the owner brings it in:** proved by backend and HR tests, the Team app's typecheck and a browser check by the test person; the team test suite is never run (the owner's rule), and the task's report says so. A migration takes the next free number (the last today is `0247_store_stock_in_items`), gets its `_journal.json` entry and its Drizzle edit, and is applied to the walk database by the controller with `cd backend && node scripts/dev-local.mjs node migrate.mjs` only after the owner says so (a data migration is copied out first, read-only). Local commits only, staged by name, never pushed.
- [ ] **Step 3b: The one full test run — only when the owner asks** (Task 8 Step 3b's recipe; the reports and team suites are never run).
- [ ] **Step 4: Re-check in the browser.** The owner restarts `pnpm --filter backend dev:local` once the backend fixes are in (the HR app and the Team app reload by themselves); check that the process on `[::]:3000` is new before believing a backend fix is live (the owner's `tsx watch` has twice stopped reloading). Walk (a) every fixed flow, (b) every kept flow a fix touched, (c) whatever the first pass could not reach (a walk-again list at the end of this task), under Task 10's rules. **Publishing a pay run is asked again here, in plain words, before anything is pressed:** one run, once the figures are right; it is permanent (a journal entry dated the period's end, the period locked, the payslips in Sarah's Team app) and it gives part 5 a run to disburse. Expected: each fixed flow's Re-check column reads `works`.
- [ ] **Step 5: Fix what the re-check finds** — test-first like the rest, as further Tasks 12.N, each re-walked. Then Task 13.

**Not code (go-live items for the owner, the accountant or the technical contact; kept as Task 8 kept them):** the accountant's PAYE and SSNIT tables for the payroll year (P1-10); the registration link's address in Doppler `prd` (`VITE_TEAM_APP_URL` or `VITE_PWA_APP_URL`, OBS-A20); the clinic's own leave allocation, request types and handbook; anything the fix round adds. **If P2-291's open half is fixed in the HR editor's export**, re-prove the guide-loading recipe on a scratch module before Task 13 Step 3 (`guide-noop-roundtrip.js` and `stored-check.cjs`, `README-guide-loading.md` steps 8–12), never on a guide module (rule 1).

---

### Task 13: Chapter 4, into the HR app

**Files:**
- Create: `project-docs/staff-guide/04-hr-admin.md`; its pictures `project-docs/staff-guide/screenshots/ch04-NN-….png`; the chapter writer's and reviewer's rules for part 4, `chapter-walk-rules-ch4.md` and `chapter-review-brief-ch4.md` in the ledger folder
- Modify: chapters 1 to 3 where a part-4 fix changed a screen they teach (Step 0); `CLAUDE.md`'s project-docs table (a row for `04-hr-admin.md`)
- In the app: one training module in the HR app, **"Staff guide — HR Administrator"**; the three existing guide modules reloaded where Step 0 changed their chapter

**Interfaces:**
- Consumes: Part 4's register rows (only *keep*, and *change* once fixed) and the re-check screens; Task 12's list of chapter 1–3 sections a fix changed; the approved chapter format (register header); chapters 1 to 3 as the model; the loading recipe `tools/README-guide-loading.md` in the project memory.
- Produces: an approved chapter 4 and its unpublished module; chapters 1 to 3 brought up to date; the plan for part 5.

- [ ] **Step 0: Bring chapters 1 to 3 up to date** (as Task 9 Step 0 did for chapter 1): for every part-4 fix that changed a screen a chapter teaches (candidates today: chapter 1 §7 step 3, the payroll-tax tab; §12, Add Staff; §14, Edit access; chapter 3 §11, which says doctors receive memos, against OBS-C15), change the chapter's Markdown and its pictures; the owner approves; reload its module by the existing-module recipe (still unpublished and unassigned; `guide-module-check.cjs` afterwards).
- [ ] **Step 1: Write the chapter** in the approved format, from flows seen working after the fix round, in the walk's order; at each hand-off say in one line what the other person does (for example "Sarah sees the approved leave in the Team app's My Requests"). Pictures: light theme, 1440×900, no contact detail legible (`chapter-pic-prep.js` in the ledger folder blurs phone numbers and e-mails and hides the developer-tools button), never a password or a sign-in code on screen. **The chapter writer follows `chapter-walk-rules-ch4.md`**, written for this step from `chapter-walk-rules.md` (which was written for the portal chapters and forbids touching training modules): it carries Task 10's rules 1–12 and the inventory's send table (section E); the windows (`hr-dan`, `hr-admin`, `portal-sarah`, and `team-sarah` signed in by the owner); training pictures taken on the walk test module only, never on a guide module or on the chapter-4 module itself; no pay run published unless the owner decided it at the re-check; and how many texts the pictures may cost, each named and agreed by the owner beforehand. The independent reviewer follows `chapter-review-brief-ch4.md`, `chapter-review-brief.md` with the same additions, before the owner reads the chapter.
- [ ] **Step 2: Owner approves the chapter** *(gate)*. Changes go back into the Markdown file.
- [ ] **Step 3: Load it into the HR app** as the module **"Staff guide — HR Administrator"** by the recipe in `tools/README-guide-loading.md` (build the HTML, restructure the numbered lists, check them, upload the pictures through the app's own upload call, paste, Save content, check the editor and the stored copy). **Not published, nobody assigned.** A chapter is changed in its Markdown and reloaded by the recipe, never renumbered in the HR editor.
- [ ] **Step 4: Confirm it stays a draft** with `guide-module-check.cjs` (four guide rows, each `published = false`, `publishedAt` null, `assignedTo = []`, 0 progress rows, 0 signed links left), and fill the register's Chapter column for the Part 4 flows (the input-only rows read "— (input only)").
- [ ] **Step 5: Put away the walk's practice data, the owner deciding each item** (keep, or remove), once chapter 4's pictures no longer need it:
  - the walk test module "Walk test module — delete after part 4" — unpublish, then ⋮ → "Delete" (it also removes Sarah's progress row and both attempts; it cannot be undone);
  - the throwaway staff member — offboarded by the administrator (final; its payslip rows, excuses, off-days, document file and Attendance ID mapping stay with the archived record);
  - memo 1 and task 1 (kept for the pictures) — Delete;
  - the walk's draft pay run(s) and their payslips — "Delete draft run", or kept for part 5 (a run Task 12 Step 4 published stays for good);
  - the PAYE / SSNIT table(s) seeded in the walk — kept until the accountant's table replaces them;
  - the sample salaries of Sarah, Dan and the throwaway — kept, or cleared in the pay builder;
  - Sarah's approved leaves and their excused days — kept (no screen undoes an approval);
  - the pending emergency-support request — kept, or rejected (a rejection texts the owner, E4);
  - the uploaded punches — kept (no screen deletes a punch; harmless while the lateness policy is off);
  - Sarah's Attendance ID, her override and her fix approval — kept, or the ID cleared;
  - the field changed through Sarah's profile change (4.20) — put back;
  - the staff document's file in storage — stays (Delete removes only the row, OBS-A23);
  - a roster shift or a review cycle, if one was made — stays (no screen deletes either);
  - if rule 4's lateness run was made: Sarah's lateness query row — stays (its level counts every earlier query for ever, OBS-B22);
  - if 4.37's lead flow was walked: Sarah's "Breakfast lead" flag (switched off), the portal's breakfast items and the submission with its stock decrement (kept or corrected by the administrator);
  - if 4.36 edited the handbook: the edit — put back by hand (no history, OBS-C28);
  - the pictures uploaded for the walk test module, memo 1 and the throwaway's photo — stay in private storage (no screen deletes a stored file);
  - the HR settings rows rule 12 writes when it puts a default back (before the walk no HR key existed) — harmless, kept;
  then plan part 5 (admin back office) at the start of a new session, its flow list shown to the owner first.
