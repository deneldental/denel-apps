# Audit 6 of 6 — TEST QUALITY and PREDICTING THE ONE FULL RUN

STATUS: DONE (auditor 6, 2026-10-29; read-only; no integration file run; no send; nothing written to any database; the only writes inside the repo folder are the gitignored by-products of the commands the brief allows: `.turbo/*.log` from `pnpm lint` and `team|patient/tsconfig.app.tsbuildinfo` from `tsc -b`).

## Verdict

**Approved with fixes.** Every suite an auditor can run is green right now (backend unit and routes, portal, hr, team, reports, utils, app-kit, 9 typechecks, `pnpm lint`, lint ratchet, contract audit and both root self-tests, backend and portal and HR builds). The one full run will go green only after ONE test is fixed (6-1: `must-change-password.test.ts:379` will fail, CONFIRMED by trace) and, to make green mean something, after the run list is completed (6-2), the deploy order is pinned by a test (6-3), a global send guard is added and the owner's backend is stopped (6-4). The test suite of the round is generally strong (438 mutation checks recorded in the implementers' spec files, reported CAUGHT in the ledger; SQL-rendering IDOR tests; negative "nothing was written" assertions); the weak spots are the raw-text source guards, the HR app (no DOM tests) and text-only migration tests.

## Counts

Critical 0 / Important 6 / Minor 9.

## Timing note (the repo moved while I worked)
My runs were made between about 20:00 and 22:05 UTC on the tree as the round left it (before the fix wave). From about 22:13 UTC the fix wave began editing the same tree (seen by file times: `backend/src/routes/internal-cron.ts`, `backend/src/scripts/payment-method-audit.ts`, `packages/utils/src/{date,first-name,sms-placeholders,index}.ts` and tests, six new portal test files such as `message-details.test.ts`, `sms-length.test.ts`). Nothing that wave wrote is covered by my results, except that `@denel/utils` re-ran green at 22:32 UTC (13 files / 215 tests). None of fix-batch B1, B3, F1, S1 mentions `must-change-password.test.ts`, so 6-1 is still open; B3's brief (L2-3) already plans the assertions of 6-3. Everything below must be re-checked by the one full run after the wave.

## 1. What I actually ran (all DB-free; no file under tests/integration; every command from the repo as the brief allows)

| Suite | Command (cwd) | Result | Time |
|---|---|---|---|
| backend tests/unit | `node scripts/dev-local.mjs vitest run tests/unit` (backend) | 95 files / 1647 tests PASS | 144 s |
| backend tests/routes + tests/lifecycle-tasks.test.ts | `node scripts/dev-local.mjs vitest run tests/routes tests/lifecycle-tasks.test.ts` (backend) | 49 files / 668 tests PASS | 188 s |
| hr | `node node_modules/vitest/vitest.mjs run` (hr) | 8 files / 136 tests PASS | 5 s |
| @denel/utils | same (packages/utils) | 12 files / 185 tests PASS | 2 s |
| @denel/app-kit | same (packages/app-kit) | 1 file / 9 tests PASS | 3 s |
| portal, the 46 test files changed by the round | explicit file list (portals) | 46 files / 378 tests PASS | 64 s |
| portal, the other 97 test files (so all 143 ran) | explicit file list (portals) | 97 files / 807 tests PASS | 175 s |
| team | same (team) | 4 files / 38 tests PASS | 29 s |
| reports | same (reports) | 6 files / 28 tests PASS | 7 s |
| patient | `vitest run --passWithNoTests` | no tests exist | - |
| @denel/ui, @denel/rbac, @denel/types, @denel/assets | no `test` script (rbac is exercised through backend tests/unit/rbac-*) | n/a | - |
| website | `node node_modules/vitest/vitest.mjs run` | **cannot start**: `Cannot find module '@vitejs/plugin-react'` (website/node_modules lacks `@vitejs`; this clone, baseline, not the round) | - |
| `node --test scripts/deploy-workflow.test.mjs` (root; CI runs it, NOT in the controller's list) | root | 16/16 PASS | <1 s |
| `node --test scripts/api-contract-audit.test.mjs` + `node scripts/api-contract-audit.mjs` (root; CI runs both) | root | 22/22 PASS; 0 blocking (14 allowlisted) | 7 s |
| typecheck backend (src+tests), hr, portal, reports, team, patient, @denel/utils, @denel/ui, @denel/app-kit | `pnpm --filter <p> typecheck` | all EXIT 0 | 95 / 40 / 71 / 24 / 27 / 12 / 5 / 17 / 12 s |
| `pnpm lint` (turbo, biome) | root | 7/7 tasks successful, 0 errors | 20 s |
| `node scripts/lint-ratchet.mjs` (CI gate, NOT in the controller's list) | root | OK: backend 1354 (baseline 1358), portals 472 (477), hr 1, team 78, patient 13, reports 256 (equal) | 14 s |
| biome on the 321 changed files | `biome check --diagnostic-level=error` | 0 errors | 2 s |
| backend CI build `tsup` (into a scratch dir, repo untouched) | `node node_modules/tsup/dist/cli-default.js --out-dir <scratch>` | build success | 10 s |
| portal and HR `vite build` (into a scratch dir) | `node node_modules/vite/bin/vite.js build --outDir <scratch>` | both EXIT 0 | 2 min / 1 min |
| migrations hygiene invariants for 0236/0237 (replicated `migrations.test.ts` logic by script) | node | journal = files (237/237), idx strictly increasing, no unguarded ADD CONSTRAINT | - |

After all my runs I re-read the owner's database through a read-only session (`default_transaction_read_only=on`): `sms_messages` still holds only the 2 `test` rows the owner made, `email_messages` 0, `audit_logs` 63, `user` 4. My runs left nothing behind.

The risk of the one full run is therefore concentrated in `backend/tests/integration` (122 files, about 1031 `it(` sites, all of them gated by `skipIf`) and in what no local run covers (section 5).

## 2. Predicted failures of the integration folder (not runnable by an auditor; traced by reading)

Context: per the controller's ledger the last WHOLE-suite run was the Task 1 run of 2026-10-27 (3374/3375), before this round, before Hubtel and R2 were saved in the database (`clinic_settings.updatedAt`: `integration_hubtel` 2026-10-27 23:37 UTC, `integration_r2` 2026-10-28 17:16 UTC) and before the walk added rows. During the round only individually named real-DB files were run, each when its own task finished. So about 100 integration files have not run against the final code.

| id | file:line | test | why it fails | fix | status |
|---|---|---|---|---|---|
| 6-1 | backend/tests/integration/must-change-password.test.ts:379-387 | "Better Auth /admin/set-user-password, called directly" | It expects HTTP 200 and `flagOf(target) === true`. `app.ts` (`CLOSED_AUTH_PREFIXES = ['/api/auth/admin/']`, review I3; file last edited 16:43) answers every `/api/auth/admin/*` with 404 before the kernel runs, for an administrator too. The test file was last edited 03:47; the controller changed `auth-update-user.test.ts` for I3 (ran it: 30 passed) but not this file (ledger: `must-change-password` last ran 24/24 at 4.2, before I3). `asAdmin` is an unflagged admin, so `enforcePasswordChange` passes it and the catch-all closes the door: 404 (`isClosedAuthPath('/api/auth/admin/set-user-password')` is true). | Delete the test, or assert 404 and that the target's flag stays false. The hook that flags an admin-set password is still covered in-process (`tests/unit/auth-hardening.test.ts`) and by the `/api/users` and `/api/staff` tests of the same file. KEEP the neighbouring test at :436 ("an admin who is flagged is refused Better Auth's admin endpoints too"): it still gets 403 `PASSWORD_CHANGE_REQUIRED` because `enforcePasswordChange` (registered earlier) runs before the closure. | CONFIRMED by trace |

Everything else I could trace is consistent with the final code. What I checked and found NOT to fail is in section 7.

PLAUSIBLE, not provable without running (watch these first if the run is red): the fixed-delay polls for fire-and-forget audit writes (`waitFor` 60 x 50 ms, `setTimeout(300)`) in `auth-audit-trail.test.ts`, `resetRowsOf` in `must-change-password.test.ts`, and the `profile-sessions` / `staff-sessions` real-DB tests can time out on a loaded machine (6-13).

## 3. Danger check — can any test send, call out, or write outside a rolled-back transaction?

### 3.1 What the test process looks like (measured, not assumed)
- `dev-local.mjs` runs vitest under `doppler run` with the owner's `dev` config. Probe (names only): `SMS_DEV_SEND_TO_REAL_RECIPIENTS="true"`, `SMS_REDIRECT_PHONE` set, `RESEND_API_KEY` set, VAPID keys set, `NODE_ENV`/`APP_ENV` unset, Hubtel/R2/Cloudinary/Google env keys unset.
- `backend/vitest.config.ts` blanks the first three (`''`). A probe run inside the same config showed the worker sees `NODE_ENV="test"`, `SMS_DEV_SEND_TO_REAL_RECIPIENTS=""`, redirect phone unset, `RESEND_API_KEY` unset.
- The owner's database holds LIVE service config: `clinic_settings` has `integration_hubtel` (real keys, encrypted), `integration_r2` (real bucket), `integration_cron_engine`, `integration_branding`. Hubtel and R2 do NOT come from env, so the blanked env vars do not protect them.
- E-mail: every sender reads `process.env.RESEND_API_KEY` (src/email.ts via auth.ts, lib/email.ts, routes/email.ts, aging-digest): blank in the worker, so no test can send e-mail. SOUND.
- SMS: with `NODE_ENV="test"`, `resolvedEnvironment()` returns `'production'` (unrecognised value fails closed), so `isDevEnvironment()` is false. An unmocked `sendSMS` in a test that does not stub the env therefore does not "simulate": it throws first, because `env` is a Proxy that throws until `validateBackendEnv()` has run, and that schema refuses `NODE_ENV=test` (`credentialsFrom` -> `env.HUBTEL_CLIENT_ID`). A test that stubs `NODE_ENV=development` gets the simulated path, which WRITES a committed `dev_simulated` row to the owner's `sms_messages` via `getDb(DATABASE_URL)`. Only a test that runs as production/staging (or with the real-recipient switch on) AND leaves Hubtel unstubbed would text for real (live creds are in the DB): none does. Production/staging and `SMS_DEV_SEND_TO_REAL_RECIPIENTS=true` are set only through the helper configs of `sms-delivery.test.ts` and `sms-redaction.test.ts` (both stub `fetch`, the Integrations KV, branding and the database) and in pure env/URL tests (`public-urls`, `env-public-urls`); `seed-populate-real-texts.test.ts` only mentions the switch in a comment.
- So the protection is real but rests on three independent things (per-file `vi.mock` of `lib/sms`, an `env` proxy that happens to throw, and the dev stub), not on the config. The comment in `vitest.config.ts` ("a test that reaches the real sendSMS without a mock is simulated — it texts no one") is true only for the dev-stubbed case.

### 3.2 Reachability audit (what I read)
- Every backend test file that imports `src/app`, a send-capable route (`appointments`, `appointment-workflow`, `patients`, `payment-plans`, `labs`, `reminders`, `sms`, `integrations`, `staff-core`, `staff-registration`) or a send-capable lib (`scheduler`, `appointment-reminders-service`, `compliance-reminders`, `lateness-policy`, `memo-notify`, `task-notify`, `patient-otp`, `staff-otp`, `payment-*-sms`) was classified: 45 integration files and 14 route/unit files mock `src/lib/sms`; the ones that do not either never reach a sender (`auth-update-user`, `patient-cases-permissions`, `staff-personal-children`, `staff-profile-change-requests` -> `routes/staff-payroll` has no send path, `doctor-onboarding`/`grant-login-route`/`specialist-*-route` -> `routes/specialists` and `lib/doctor-onboarding` call no sender, `admin-v1-phase5` -> pure selectors and builders, `patient-reminders-feed`, `lookups-*`, `services-stepped-routes`, `exports-keep-private-refs`, `appointment-type-reminders`), or intercept `fetch` (`sms-log-exposure`, `admin-v1-integrations-crypto`, `sms-delivery`, `sms-redaction`), or run on a mocked database (all `tests/routes` and `tests/unit`).
- Push: `push_subscriptions` is empty (0 rows), `staff_credentials` 0, `staff_documents` 0, `compliance_documents` 0, `appointments` 0, `patients` 0 in the owner's database, so `hr-routes.test.ts` (calls `runCredentialExpiryCheck`, which uses web-push with the real VAPID keys) and any unmocked push path have nobody to notify.
- Storage: tests that upload mock `storage-router` or `lib/integrations` (`documents-upload`, `expense-bulk-attachments`, `upload-access`, `private-files-roundtrip`, `exports-keep-private-refs`, `backup-status`); `param-routes-writes` (profileImage: null) and the registration tests never upload. Google Calendar is mocked in every app-booting test that touches appointments. `child_process` is mocked (`backup-status`, `backup-run`).
- I found NO test that can reach a real Hubtel, Resend, R2, Google or push call. No change is required to be safe TODAY; 6-4 makes it structural.

### 3.3 Cross-process hazard (not a test, a precondition)
The owner's own backend on :3000 runs node-cron (`integration_cron_engine` saved), with default reminder stages (2 h and 24 h before, every appointment type) and real-recipient SMS ON. Integration tests COMMIT fixtures (appointments at now+1 h in `appointment-check-in`, now+3 h in `appointment-status-endpoints`, patients with phone numbers, `backup-status` writes `integration_backup {enabled:true}` for the duration of its test). A live scheduler or backup tick landing in that window processes the fixtures with the owner's real Hubtel/R2. Probability is low and the window is seconds, but it is the only path I found to a real text caused by a test run: stop the :3000 backend (and any other dev server) before the run.

### 3.4 Integration files that COMMIT (not `withRollback`) — 55 by my scan (a script over `db.insert` / `createLoginUser` / `signInAs`)
- With `isLocalDb` / `IS_LOCAL` / `hasBackendSecrets` guards (refuse a non-local database): 48. Without any local-database guard (gated by `DATABASE_URL` presence only, so under a remote `DATABASE_URL` they would commit into it): `grant-login-route`, `specialist-create-route`, `specialist-status-route`, `staff-personal-children` (all four changed by the round), `lookups-employment-departments`, `staff-profile-change-requests`, `staff-registration-approve` (6-11). Under `dev-local.mjs` the target is `localhost:5434/denel`.
- Every one has an `afterAll`/`afterEach` or a `sweep()`; the ones that insert patients, invoices and ledger rows clean through helper sweeps that a direct `.delete(` grep cannot see (patients cascade invoices/payments; `deleteLoginUsers` falls back to banning when a user authored a ledger entry, which is what the residue check counts). I could not prove completeness without running them; the evidence is the ledger ("residue clean after each") for the 20 files the round changed, and the 2026-10-27 full run ending at residue 0 for the rest.
- Writes the residue check CANNOT see (tables it does not query): `staff`, `specialists`, `staff_trusted_devices`, `sms_messages`, `auth_events`, `clinic_settings` keys, `payment_methods`, `reminder_templates`, `audit_logs`. Measured: `auth_events` already holds 486 rows, 452 with a `.test` identifier and 479 with a NULL user (FK is ON DELETE SET NULL, so they survive the fixture user); 273 were added on 2026-10-27, the day of the last full run. Expect roughly +270 more `.test` rows after the full run. That is the old, harmless behaviour, but it will make a before/after baseline diff non-empty (6-10).

### 3.5 Tests that depend on a table being empty or of a fixed size (walk database)
Walk state (read-only): `payment_methods` 6, `appointment_types` 5, `reminder_templates` 22 keyed, `appointment_type_reminders` 2 default stages (2 h and 24 h, type NULL, active), `lab_case_statuses` 8 with `{clinicName}` texts, 4 users, 2 staff, 1 specialist, 0 patients, 4 services, `clinic_settings` 9 keys (including `operating_hours` Sunday closed, `crm:automation_policies` with quiet hours 20:00-08:00). Findings:
- The two known victims (`appointment-type-reminder-sends`, `scheduler-sms-timezone`) are already neutralised (`tx.update(appointmentTypeReminders).set({ isActive: false })`). Only these two integration files run the scheduler (`grep processAppointmentTypeReminders`). Quiet hours do not affect appointment reminders (scheduler.ts says so); `operating_hours` is not read by any `src` code.
- `legacy-payment` (inserts `cheque`, `it_retired` in a rollback), `unknown-payment-method` (commits an inactive `transfer`, removes it), `settings-export-roundtrip` (`integration_r2` insert is `onConflictDoNothing` inside a rollback, cannot overwrite the real row), `database-import` (refusals only) and `appointment-type-reminders` / `appointment-reminders-service-timezone` (own type and stage) do not depend on emptiness. `anyUserId()` picks `SELECT id FROM "user" LIMIT 1` (may be the owner's real admin) but only inside rollbacks. No other count- or emptiness-dependent test found. PLAUSIBLE residue: none identified.

## 4. Test quality — 36 tests / files sampled (each opened and read at least in its set-up and key assertions), by mental mutation

| # | Test | Verdict | Mutation that survives / note |
|---|---|---|---|
| 1 | unit/session-app-stamp.test.ts | sound | hook called directly on the real instances; fails if the hook, the mapping or `input:false` goes. Does not prove Better Auth APPLIES the hook's result (the real-DB `staff-sessions` does). |
| 2 | unit/user-sessions.test.ts | strong | renders the WHERE to SQL and asserts `userId AND id AND live`; dropping the owner filter or using OR fails; never selects the token. |
| 3 | unit/issue-session.test.ts | sound | asserts headers forwarded and no `request` property. |
| 4 | unit/staff-status.test.ts | OK with a disclosed gap | fake DB ignores `where`; the "does anything else hold the login" SQL is proven only by real-DB `staff-deactivation`. |
| 5 | routes/staff-sessions.test.ts | OK | fake `where: () => b`; IDOR protection comes from the unit SQL test + real-DB file, not from this one. |
| 6 | routes/staff-login-actions.test.ts | strong | authz matrix x action; `expectNothingDone()` after every refusal. |
| 7 | routes/auth-catch-all.test.ts | strong | kernel mocked; closed doors assert 404 and that the handler is never called, 15 endpoints x slash + odd spellings; audit rows asserted without secrets. |
| 8 | routes/access-management.test.ts | OK | 12 refusals but no explicit "nothing written"; the `{}` db mock throws if touched (implicit). |
| 9 | routes/staff-forgot-password.test.ts | sound | asserts the OTP sender is NOT reached for inactive / deleted / shared numbers. |
| 10 | routes/appointment-workflow.test.ts (send-confirmation text) | sound | regex of the full text and link; the date part formats with the same `toLocaleDateString` in test and code (tautological for that fragment). |
| 11 | unit/auth-hardening.test.ts (password hook) | sound | four endpoints, same sentence, address variants, fail-open on lookup error. Does not assert the hook is registered in `betterAuth({hooks.before})` (real-DB `auth-audit-trail` weak-password case does). |
| 12 | unit/password-routes-use-policy.test.ts | foolable tripwire | see 4.1 |
| 13 | unit/seed-defaults-migration.test.ts | text only | never executes the SQL; passes for a textually matching but wrong statement (6-8). |
| 14 | unit/sms-template-defaults.test.ts | sound | registry vs migrations vs senders; `respelled()` replicates the migration's transform in the test. |
| 15 | unit/sign-in-code-texts.test.ts | sound | four senders, prefix and fallback chain. |
| 16 | unit/sms-delivery.test.ts | sound | `fetch` stub, routing matrix; fails if a guard is removed. |
| 17 | unit/sms-redaction.test.ts | sound | flips the real-recipient switch only with `fetch` stubbed. |
| 18 | integration/auth-audit-trail.test.ts | strong, flake risk | real stack; fixed-delay polls (6-13). |
| 19 | integration/must-change-password.test.ts | one stale test | 6-1; rest sound. |
| 20 | integration/hr-admin-privilege-limits.test.ts | sound | authz through real logins. |
| 21 | integration/sms-log-exposure.test.ts | sound | Hubtel intercepted, env stubbed, rows cleaned by TAG. |
| 22 | integration/backup-status.test.ts | sound, hazard | restores the previous backup config, but writes `enabled:true` into the owner's DB while it runs (3.3). |
| 23 | integration/hr-routes.test.ts "flip side-effect" tests (pre-existing) | tautology | "Replicate the PATCH handler's flip side-effect" re-implements the handler in the test; cannot fail if the route breaks. |
| 24 | integration/migrations.test.ts | sound for hygiene | static; does not execute. |
| 25 | scripts/deploy-workflow.test.mjs | strong on conditions, gap | does not pin migrate-before-start (6-3). |
| 26 | portals/tests/unit/_source-scan.ts + source-scan.test.ts | strong | a real scanner (strings, templates, regexes, JSX), verified against TypeScript's parser per the ledger. |
| 27 | portals/tests/unit/pwa-wording-guard.test.ts | blind spot | 6-5. |
| 28 | portals/tests/unit/commission-wording-guard.test.ts | weak | exact-phrase list on RAW text (a comment containing a phrase fails it: safe; a paraphrase passes it); scans `portals/src` + `hr/src` only. |
| 29 | portals/tests/unit/profile-signed-in-devices-source.test.ts | foolable | regexes on comment-stripped code, but strings and dead branches count: `{false && <SignedInDevices devices={ownSessions.devices} .../>}` passes. |
| 30 | portals/tests/unit/matrix-screens-in-sync.test.ts | sound drift guard | function-source equality between the portal and HR copies; words checked with `toContain`. |
| 31 | portals/tests/unit/login-actions.test.ts | sound | mocks Better Auth's error shape; the real shape is proven by the real-DB `staff-deactivation` banned-message assertion. |
| 32 | portals/tests/unit/role-permission-matrix.test.tsx | strong | DOM; "Cancel sends nothing", "Save sends nothing until confirmed". |
| 33 | portals/tests/unit/profile-signed-in-devices.test.tsx | sound | `lastActiveAt` is `new Date()` (dynamic), `createdAt` an absolute string: no time bomb. |
| 34 | hr/tests/unit/staff-sessions-tab-source.test.ts, staff-record-actions-source.test.ts | weak | raw `toContain` on un-stripped source, exact JSX formatting: a comment containing the string passes, a Biome re-wrap fails (6-6). |
| 35 | packages/utils/src/session-display.test.ts, hr/tests/unit/staff-sessions.test.ts | sound | fixed `now` argument; no wall-clock dependence. |
| 36 | portals/tests/e2e/*.spec.ts + reports/team specs | unaffected | assert URLs and generic labels, none of the changed wording; team specs are skipped/stale. |

### 4.1 Can the source-scan guards be fooled? (demonstrated where marked)
- Portal scanner (`_source-scan.ts`): hard to fool by comments or by `/*` inside strings (it is a scanner). Remaining limits: a violation built at run time (`'P'+'WA'`, `\u0050WA`), violations in non-`.ts/.tsx` files or outside `portals/src` and `hr/src` (shared packages, backend-served strings).
- Backend `tests/unit/_source-scan.ts` (`codeLines`) is line-based and was NOT upgraded when the portal one was. DEMONSTRATED with a scratch script (repo untouched): a line `/* tolerate */ if (err.code === '23505') return conflict()` is DROPPED entirely (the violation is invisible to `no-raw-sqlstate-checks`, `no-hardcoded-public-urls`, `no-direct-lab-case-inserts`); a trailing `// checkPasswordPolicy(pw)` on a line that calls `hashPassword(pw)` is kept as code and satisfies `password-routes-use-policy`'s "must call" check; calling `checkPasswordPolicy` and ignoring `.ok` also passes it (6-7).
- HR guards (6-6): `toContain` on raw source; comment or dead branch passes.

### 4.2 Critical behaviours with NO test at all
1. Deploy order: `node migrate.mjs` BEFORE `docker compose up -d`, the `.env` restore when the migration fails, and `deploy-backend-staging needs: [..., migrate-staging]` (6-3). Moving the migration back after `up -d` would reintroduce the sign-in outage 0237 exists to avoid and no test fails.
2. The `loginRole` field of `GET /api/staff` and `GET /api/staff/:id` (staff-core.ts, new): the HR screens decide Offboard / reset / status controls from `staff.loginRole ?? staff.role`; no backend test asserts the field (only `hr/tests/unit/role-access.test.ts` consumes it). If it were dropped, an administrator whose Better Auth `role` is `admin` with no `roleId` would be offered actions the server then refuses (6-9).
3. Migration 0236/0237 BEHAVIOUR on a populated database (idempotent re-run, "skipped where an equivalent exists", the exact-old-text rewrite) — only text/regex tests plus the controller's one-off proof (6-8).
4. HR app UI behaviour (Sessions tab controls, status/Delete controls, My profile devices, Roles page Save-asks-first): no DOM tests; only raw-text assertions (6-6). The portal copies are DOM-tested, HR's own files are different files.
5. OpenAPI: no test checks the documents against the closed doors or the new routes (only the password-rule scan reads `openapi-spec.ts`). The closed endpoints are not documented (grep), so no inconsistency today.
6. Playwright smokes (portal pre-deploy in the `check` job, post-deploy jobs) cannot run locally; the portal specs assert URLs and generic labels only, and I found no changed label in them.

## 5. Recommended order and commands for the ONE full run

All commands from `E:\Projects\Denel`. Run sequentially, never two heavy suites at once (portal tests have 30 s timeouts; backend files hold row locks).

0. Preconditions (2 min): stop the owner's :3000 backend and every dev server (cron + real-recipient SMS are live there, 3.3); confirm Doppler is logged in. Fix first (section 6): 6-1 (mandatory), then 6-3 / 6-4 if wanted. Save a baseline outside the repo: `cd backend && node scripts/dev-local.mjs node C:/Users/Melarc.py/.claude/projects/e--Projects-Denel/memory/tools/db-baseline.cjs > C:/Users/Melarc.py/AppData/Local/Temp/denel-before.txt`.
1. Fast root gates (about 1 min): `node --test scripts/deploy-workflow.test.mjs scripts/api-contract-audit.test.mjs` ; `pnpm audit:contracts` ; `pnpm lint` (20 s) ; `node scripts/lint-ratchet.mjs` (14 s; add `--update` only to tighten after the round, deliberately).
2. Typechecks (about 5 min total, measured): `pnpm --filter backend typecheck` (95 s), `portal` (71 s), `hr` (40 s), `team` (27 s), `reports` (24 s), `@denel/ui` (17 s), `patient` (12 s), `@denel/app-kit` (12 s), `@denel/utils` (5 s). Prefer these per-package commands over root `pnpm typecheck` / `pnpm test`: turbo adds `^build` and also runs `website`, whose vitest cannot start in this checkout (6-12).
3. Build smoke (optional but it is what CI does): `cd backend && pnpm build` (10 s); portal and HR `vite build` took 2 min and 1 min.
4. Package suites (about 5 min): `cd packages/utils && node node_modules/vitest/vitest.mjs run` (2 s); `packages/app-kit` (3 s); `hr` (5 s); `reports` (7 s); `team` (29 s); `portals` (4 min: 143 files / 1185 tests).
5. Backend, one command, about 11 min: `cd backend && node scripts/dev-local.mjs vitest run > C:/Users/Melarc.py/AppData/Local/Temp/denel-run-backend.log 2>&1` (unit 144 s + routes 188 s + integration about 6 min, files run one at a time by config). Do not pass `--bail` (see every failure at once). First line must read `[dev-local] database: localhost:5434/denel`; refuse to continue otherwise.
6. Read the summary FIRST for `skipped`: it must be 0. Every real-DB file is behind `describe.skipIf` (70 files on `DATABASE_URL`, 47 on `isLocalDb && BETTER_AUTH_SECRET`); run without Doppler or against a non-local URL and the suite reports green with almost nothing executed. Expected: all files pass, 0 skipped, about 3.4k to 3.6k tests (unit 1647 + routes 668 measured today, integration about 1.1k to 1.3k; the last full run had 3374).
7. After the run: `node scripts/dev-local.mjs node C:/Users/Melarc.py/.claude/projects/e--Projects-Denel/memory/tools/residue-check.cjs` (expect 0 in every category, exit 0), then `db-baseline.cjs > C:/Users/Melarc.py/AppData/Local/Temp/denel-after.txt` and diff it against `denel-before.txt`. Expected differences: `auth_events` +about 270 rows (fixture e-mails ending `.test`, user NULL) and `cron_job_runs` only if a backend ran; anything else (sms_messages, staff, specialists, clinic_settings, payment_methods, patients) is residue to investigate.
8. Clean-database migration proof + `pnpm --filter backend db:drift` against that database (CI's `schema-drift` job).
9. On a failure: run ONLY that file again (`node scripts/dev-local.mjs vitest run tests/integration/<file>`), run `residue-check.cjs`, fix, re-run only the files the fix touches (the owner's rule: no second whole-suite run). A fixture left behind carries its TAG in the e-mail or name (`mustchange-…`, `authtrail-…`, `smslog-…`).

## 6. Findings

### Important

**6-1  backend/tests/integration/must-change-password.test.ts:379-387 will fail.** CONFIRMED. See section 2. Fix: delete the test or assert 404 (and that the flag stays false).

**6-2  The controller's run list omits gates CI enforces.** CONFIRMED. `.github/workflows/deploy.yml` `check` job also runs: the lint ratchet, `deploy-workflow.test.mjs`, `api-contract-audit.test.mjs`, `pnpm --filter backend build`, `pnpm turbo run test --force` (which includes `website`), the portal Playwright smoke, and (separate job) `db:drift` on a replayed database. I ran every one I could: all green (section 1) except `website`, whose vitest cannot start in this checkout (missing `@vitejs/plugin-react` in `website/node_modules`; baseline, unrelated to the round, CI installs it). Fix: add the commands in section 5 steps 1, 3 and 8 to the run list; do not use root `pnpm test` locally.

**6-3  Nothing pins the new deploy order.** CONFIRMED. `scripts/deploy-workflow.test.mjs` asserts job conditions, required-key list and gates, but not that `docker compose run --rm backend node migrate.mjs` precedes `docker compose up -d` in `deploy-backend-production`, that its failure restores `.env.bak` and exits 1, or that `deploy-backend-staging` `needs` includes `migrate-staging`. That order is the whole protection for 0237 (a column Better Auth reads). Fix-batch B3 (L2-3) already plans these assertions; this stays open until they land. Fix: add three text assertions to that file (it already reads the workflow as text): index of `migrate.mjs` < index of `docker compose up -d` inside the production job; the failure branch contains `install -m 600 ".env.bak.$TS" .env` and `exit 1`; `job('deploy-backend-staging')` matches `needs: \[check, schema-drift, changes, migrate-staging\]`. Mutation to prove it (move the block below `up -d`) must go red.

**6-4  The first whole-suite run on a database with LIVE Hubtel and R2 credentials rests on per-file mocks, not on structure.** CONFIRMED facts, no failing path found (section 3). Precedent that the net has leaked before: the ledger notes that before Task 4.2a every run of `must-change-password.test.ts` tried one real Resend e-mail to a fixture address, and Task 1 added the SMS guard for the same class; each time the fix was per file. Fix (cheap, no behaviour change): add `setupFiles: ['./tests/setup-no-network.ts']` to `backend/vitest.config.ts` that wraps `globalThis.fetch` and throws for `sms.hubtel.com`, `api.resend.com`, `*.r2.cloudflarestorage.com`, `*.googleapis.com`, `api.cloudinary.com` unless a test stubbed `fetch` itself (those tests replace the wrapper), and correct the header comment ("simulated" holds only for the dev-stubbed case; otherwise `env` throws). Operationally: stop the owner's backend during the run (3.3).

**6-5  The "PWA" wording guard is green while screens still say "PWA".** CONFIRMED. `pwa-wording-guard.test.ts` scans `portals/src` and `hr/src` only. The portal Bundles screens print the bundle name from the API (`portals/src/features/users/components/bundles-section.tsx:292,432`), and the owner's database holds `PWA Standard Access`, `PWA Training Only`, `PWA Lab Technician` (`permission_bundles`, seeded from `backend/src/config/bundles.config.ts:509,525,538`). Other backend strings shown to people: `access-management.ts:1172` "PWA access is already disabled", `:1111,:1205` "Failed to list/revoke patient PWA access", `analytics-crm.ts:326` funnel stage "PWA enabled", `roles.config.ts:156` role description, `settings-registry.ts:193`. Fix: rename the three bundles (seed is an upsert) and the strings, and extend the guard to `backend/src/config`, `backend/src/routes` error/label strings and `packages/*/src`. Lens 4 (A4-5) found the same strings and batch B2 will rename them; the guard extension is the test-side fix. Also a UX defect for lenses 4/5.

**6-6  The HR app's new screens are tested only by raw-text assertions.** CONFIRMED. `hr/tests/unit/staff-sessions-tab-source.test.ts` and `staff-record-actions-source.test.ts` use `expect(SRC).toContain('…exact JSX…')` on un-stripped source: they pass when the string sits in a comment or a dead branch, and fail on a harmless reformat. HR's vitest is node-only, so Sessions-tab controls, status/Delete controls and My profile devices have no behavioural test (the portal twins do). Fix: run HR source through the portal `withoutComments` (move `_source-scan.ts` to a shared place) and, better, add jsdom + Testing Library to HR for those three components (the portal's `profile-signed-in-devices.test.tsx` is the template).

### Minor

**6-7  Backend `_source-scan.ts` is line-based and foolable (demonstrated).** Four guard tests depend on it. Fix: port the portal scanner (or reuse TypeScript's scanner) and add the three fooling cases from 4.1 as the scan's self-test.

**6-8  Migration tests do not execute SQL.** `seed-defaults-migration.test.ts` and the others read text. Fix: a rolled-back real-DB test that runs the 0236 statements twice on a populated fixture (payment method with an equivalent slug, appointment type with the display name, an edited lab text) and asserts row counts and untouched edits.

**6-9  `loginRole` is untested server-side.** Add one assertion to a staff list route test.

**6-10  The residue check does not cover the tables the new tests write.** Use `db-baseline.cjs` before/after (section 5 step 7); expect `auth_events` +about 270 `.test` rows.

**6-11  Seven committing integration files have no local-database guard** (`grant-login-route`, `specialist-create-route`, `specialist-status-route`, `staff-personal-children`, `lookups-employment-departments`, `staff-profile-change-requests`, `staff-registration-approve`); `isLocalDb` elsewhere checks only the host, not the database name. Always run through `dev-local.mjs`; add `isLocalDb` to the seven.

**6-12  Root `pnpm test` fails locally at `website`** (missing module in this checkout; baseline). Run per package.

**6-13  Fixed-delay polling in new real-DB tests** (PLAUSIBLE): replace `setTimeout(300)` with a bounded poll that asserts a count has settled.

**6-14  Pre-existing tautologies** (not from the round): `hr-routes.test.ts` "Replicate the PATCH handler's flip side-effect" tests; leave or convert to route calls.

**6-15  The test folders of portal, HR, team, reports and app-kit are outside every `tsc` gate** (their tsconfigs include only `src`; only the backend includes `tests`, which is why backend test type errors are caught and these are not). CONFIRMED with a scratch tsconfig outside the repo (`tsc --noEmit` over `portals/src` + `portals/tests/unit`, 63 s): 30 errors. One is in a file the round changed: `portals/tests/unit/_source-scan.ts:133` TS7022 (`const property` is circular through `previous`; annotate it `: boolean`). 23 are in older, untouched tests (`receive-payment-dialog.test.tsx` 11 mock shapes, `appointment-conflicts.test.ts` 5, `rbac-can.test.ts` 5, `receipt-display.test.ts` 1, `patient-table-edit-gate.test.tsx` 1) and 6 in six test files the fix wave was writing at the time (their source modules did not exist yet). One of the old ones is a vacuous test: `rbac-can.test.ts:59-61,192-193` use `MODULES.CLINICAL`, which does not exist, so "can manage clinical records and xrays" compares `undefined` with `undefined` and passes by accident. (For HR the scratch check was inconclusive: the scratch config lacked node types.) The controller already plans this as batch T1; add a `tsconfig.tests.json` + script per package and wire it into the `check` job.

## 7. Checked and found sound
- All DB-free suites and gates of section 1 (green).
- Closed doors: `auth-update-user` (updated for I3, expects 404) and `auth-catch-all` (15 endpoints, odd spellings); the flagged-admin test still passes because middleware order is `enforcePasswordChange` before the catch-all.
- Passwords: every password literal in backend/tests (about 30) satisfies the final policy (12+ characters, none of `password qwerty letmein welcome admin changeme denel framada dental clinic`, none contains the fixture e-mail's local part); `TEST_PASSWORD = Correct-Horse-Battery-93`.
- SMS text semantics: `renderSms` case-insensitive single pass, `fillBulkSms` single braces, `clinicNameForSms`, `DEFAULT_SMS_TEMPLATES` derivation (only `constants.test.ts` and `body-limit.test.ts` import `lib/constants`; no test mocks it); the integration text assertions (`GHS 150.00`, `for Night guard`, `balance is GHS 300.00`, `${PORTAL}/c/`) hold with either spelling of the stored placeholders.
- Sessions: only `specialist-status.test.ts` and `profile-sessions.test.ts` insert `session` rows with explicit columns; `appScope` is nullable.
- Audit rows: other tests filter by module/entity; `audit_logs.userId` cascades, so deleting fixture users removes the new sign-in rows.
- Migrations: 0236/0237 are in the journal (idx 236/237, `when` increasing), have files, no `ADD CONSTRAINT`.
- Time: no hard-coded date is compared with the real clock (`profile-signed-in-devices` uses `new Date()` for last-active; helpers take an explicit `now`; fixed 2026-11-03/05 dates are only formatted or returned by faked DB rows).
- e2e specs: no changed label is asserted; the portal smokes assert URLs and `/email|username/i`, `/password/i`, `/sign in|log ?in/i`, none touched by the round.
- Mutation evidence: 438 mutation checks are recorded in `.superpowers/sdd/.../*mutations*.json`, covering closed doors, password hook, session scoping, suspension, commission engine, text registry.

## 8. Not verifiable without a browser or a running server
- The portal Playwright smoke (CI `check` job) and post-deploy e2e jobs.
- `deploy.yml` on the VPS (migrate-before-up, `.env` restore branch) and Render/staging ordering.
- Whether any integration file passes: by rule none was run (only 6-1 is predicted red).
- Real Hubtel/R2 behaviour (not touched, by rule).
- HR screens' behaviour (no DOM tests).

## 9. Other lenses
- Lens 4/5: the three "PWA ..." bundle names show in the portal Bundles screens (6-5).
- Lens 2: `backup-status.test.ts` writes `integration_backup {enabled:true}` into the owner's database during its test; run only with the backend stopped.
- Lens 1: `isLocalDb` checks the host, not the database name (6-11).
