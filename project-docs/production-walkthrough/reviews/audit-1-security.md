# Audit 1 — SECURITY, authentication, authorization, sessions
Production walk, part 1 fix round (Tasks 4.1–4.8). Auditor 1 of 6. Read-only: no repository file was edited, no server started,
no integration test run, no database touched, nothing sent. Evidence below is code reading plus three throw-away harnesses that
live in the session scratchpad (`C:\Users\Melarc.py\AppData\Local\Temp\claude\e--Projects-Denel\75817d06-0b61-46e6-8d3b-129c3671dd27\scratchpad\`):
`closed-door-fuzz2.mjs` (Hono 4.12.4 + the real better-call 1.3.5 router), `ba-surface.mjs` / `ba-surface2.mjs` (the real Better Auth
1.6.2 kernel on an in-memory adapter, configured like `backend/src/auth.ts`).

## 1. Verdict

**Approved with fixes.** The new surfaces this round added are sound: the closed Better Auth doors cannot be reached by any spelling I
could build (16,065 probes, 0 breaches, control run 298), the self-only `/api/profile/sessions` and the Sessions-tab routes are
IDOR-safe, passwords are checked by one rule on every setter I found, secrets stay out of logs/audit/status endpoints, and the deploy
edits are correct. But the round's headline access rule — an HR Administrator may not take over a login whose role they may not manage
(OQ-5a, `canManageLoginOf`) — is bypassable in one request sequence (sec-1: edit the person's staff phone, then use the SMS "Forgot
password?"), and "deactivated means deactivated" still has doors the round did not close: the specialist routes (self-lockout of the
only administrator; lock out any login), the kiosk, `verifySession()` routes, and task reminders. **sec-1 should be fixed before go-live**; sec-2 and sec-3 before the
clinic relies on the HR/Access separation. Nothing found is an unauthenticated remote compromise.

Counts: **Critical 1 · Important 2 · Minor 13.**

## 2. Findings

### Critical

**sec-1 — An HR Administrator can take over any login whose role they may not manage (an Administrator, a Doctor, another HR
Administrator) by editing that person's staff phone and using the text-code "Forgot password?". OQ-5a / `canManageLoginOf` is
bypassed.** CONFIRMED (every step traced in code; no step is guarded).
- Where: `backend/src/routes/staff-core.ts:925-930` (`PATCH /api/staff/:id` is gated by `staff:update` only — `hr_admin` holds
  `staff:*` through `bundle_staff_full`); `:1152-1167` (the only check on `phone` is uniqueness); `:1091-1109` (`canManageLoginOf` is
  applied to a change of **status** only). `backend/src/lib/staff-phone.ts:36-60` (`findActiveStaffByPhone` maps a number to the staff
  record's linked login whatever its role). `backend/src/routes/staff-portal.ts:1620-1672` (`/forgot-password/request-otp`),
  `:1675-1735` (`verify-otp`), `:1738-1856` (`reset`, `setUserPassword` at `:1822`, `clearPasswordChange` at `:1827`). No role test,
  no second factor, no notice to the old number. The portal's and HR app's own "Forgot password?" pages use exactly this flow
  (`portals/src/features/auth/pages/forgot-password/actions.ts`), so the SMS number is the recovery factor of every administrator.
- Reproduction (no code needed): HR Administrator H opens Administrator A's staff record and sets Phone to a SIM H controls →
  `POST /api/staff-portal/forgot-password/request-otp {phone}` → code arrives on H's phone → `verify-otp` → `reset {resetToken,
  newPassword}` → H signs in to `portal.deneldental.com` as A (A holds `portal`+`hr`; H's role is documented as "no clinic-portal
  access"). H gets every patient record, the ledger and the rest. Same path takes a Doctor (clinical data) or another HR Administrator.
  Traces left: the staff-update audit row (H, new phone in clear) and a `password_reset … via text code` row with **A** as actor.
- Why it matters: it defeats exactly what 4.5/4.8 added — reset-password, deactivate, delete and sign-out are refused to H for those
  roles (`:2081-2090`, `:1091-1109`, `:1343-1356`, `:1500`, `:1587`), yet one `PATCH` + three public calls does more than all of them.
  Nothing tests it (`backend/tests/routes/staff-login-actions.test.ts` never touches `phone`).
- Fix: (a) in `PATCH /api/staff/:id`, when `data.phone` (and `data.email`) changes on a record that has a login, require
  `canManageLoginOf(isAdminUser(authUser), loginRoleById(db, before.userId))`; refuse `403 ADMINISTRATOR_ONLY` with a new
  `LOGIN_ACTION_REFUSALS.changeContact` sentence (HR app: disable the field with the same sentence). (b) Defence in depth in the text-code
  flow: do not accept a number changed in the last N hours (add `phoneChangedAt`, or read the audit), and text the **previous** number
  ("your phone number was changed"). (c) Consider e-mail-link-only recovery for `admin`/`hr_admin` logins. Add the test beside
  `staff-login-actions.test.ts`.
- Related door, same cause (PLAUSIBLE, needs a staff record with no login): `POST /api/staff/:id/setup-credentials`
  (`staff-core.ts:2153-2204`) links a login-less staff record to **any existing login whose e-mail equals the record's e-mail** (no role
  or ownership check); an HR Administrator who can set that e-mail first gets a staff record owned by, say, the Administrator's login —
  and then the phone/SMS path above applies to it. Fix with the same `canManageLoginOf` test on `existingUser`.

### Important

**sec-2 — The specialist routes are a second door onto logins and carry neither the own-account guard nor `canManageLoginOf`: the only
Administrator can lock themself out, and a holder of `specialists:create`+`delete` can lock out any login.** CONFIRMED (code).
- Where: `backend/src/routes/specialists.ts:626-633` (`PATCH /:id {isActive:false}`) and `:668-680` (`DELETE /:id`) call
  `setSpecialistActive` (`backend/src/lib/specialist-status.ts:43-70`), which — per Task 4.8 — suspends the linked login and ends every
  session. The own-account rule exists only in `staff-core.ts:1096,1346` (`OWN_ACCOUNT_REFUSALS`); in `backend/src` `grep OWN_ACCOUNT` finds nothing else (besides the OpenAPI text).
  `POST /api/specialists` (`:240-345`) with `specialistType:'internal'` and a `userId` links the new specialist to **any** existing login
  (`linkExistingUserId`, only "already linked to another specialist" is refused).
- Scenario 1 (small clinic, very likely): the owner is the Administrator **and** a specialist → Portal → Specialists → Deactivate on their own
  row → their login is banned and every session ended; if they are the only Administrator, nobody can undo it short of SQL. 4.8 added
  the guard to the staff routes "or the only Administrator could lock themself out"; this sibling door has the same effect.
- Scenario 2: a custom Finance role (`bundle_financial_full` includes `specialists:*`, `backend/src/config/bundles.config.ts:133`) → `POST /api/specialists {name, specialistType:'internal',
  userId:<administrator id>}` then `DELETE /api/specialists/<new id>` → the Administrator's login is suspended (`suspendLogin`) and signed out. An accountant outranks HR here.
- Fix: one helper shared by `staff-core.ts` and `specialists.ts`: `userId === authUser.id` → `400 OWN_ACCOUNT`; else `canManageLoginOf(isAdminUser(authUser), roleOf(userId))`. On create-with-`userId`, require the same test on the linked login (or `access_management:update`) and refuse an `admin` login. Tests next to `specialist-status-route.test.ts`.

**sec-3 — The kiosk honours neither a suspended login nor an administrator's scope decision: a person deactivated only as a specialist keeps kiosk access, and every PIN
unlock silently re-grants the `portal` scope (and a `doctor` role if the login has none).** CONFIRMED (code); needs the paired station and the PIN.
- Where: `backend/src/routes/kiosk.ts:779-803` (unlock) and `:1203-1209` (`verifyKioskSession`) gate on `staff.status`/`deletedAt` only — `user.banned` is never read
  (`grep isAccountDisabled` finds `rbac.ts`, `staff-session.ts` and the server-session plugin only). `:889-899` upserts `user_scopes(portal) = granted:true`
  on **every** unlock (`onConflictDoUpdate`), and `:880-885` sets `role/roleId = COALESCE(existing,'doctor')`. `issueUserSession` failure for a banned login is swallowed (`:952`) and the unlock still answers `success` with the kiosk cookie.
- Scenario: Doctor D is deactivated from Portal → Specialists (login banned, sessions and kiosk epoch reset) but not in HR (`staff.status` stays `active`). D walks in, unlocks the consents
  station with the PIN → kiosk session; `GET /consents/patients?q=` lists patient names and phones, `POST /consents/sign` writes under the operator. 4.8's "kiosk epoch" ends the *old* token; the next unlock mints a new one.
  Independently: an administrator removes a Receptionist's portal access (`user_scopes` `granted:false`); the next kiosk unlock turns it back on.
- Fix: in both kiosk gates also read the login (`isAccountDisabled`) and answer the same uniform 401; drop the per-unlock scope/role upsert (do it once when an operator is provisioned, and never over a `granted:false` row); test beside `kiosk` route tests.

### Minor

**sec-4 — `verifySession()` never checks the ban, so 53 routes accept a suspended login's surviving session.** CONFIRMED (code + kernel probe).
`backend/src/rbac/middleware/verifySession.ts:41-80` resolves `auth.api.getSession` and stops; the "banned on every session read" contract
(`lib/account-sessions.ts:23,57`, `lib/rbac.ts:122-129`) is applied only by `getCurrentUser`. Users of `verifySession()`: `routes/integrations.ts` (33), `routes/patient-cases.ts` (16 — clinical cases),
`routes/reminder-templates.ts` (4). Probe: after `banned=true` the kernel's `get-session` still returns the session (200). Every suspension path ends sessions, so this needs a
race (a sign-in that read `banned=false` just before the suspension's commit leaves a 7-day session), or a ban older than 4.8's revocations — but one line closes it: have `verifySession` use `getCurrentUser(c)` (or `isAccountDisabled(session.user)`), plus a test.

**sec-5 — The closed-door list is a denylist; two reachable endpoints no app uses undercut P1-04/P1-36.** CONFIRMED (kernel probe).
`POST /api/auth/verify-password` is not in `CLOSED_AUTH_PATHS` (`app.ts:189-196`) and not rate-limited like `/change-password` (`auth.ts:427`): 30 wrong guesses in a minute all answered 400, while `/change-password` returned 429 from the 6th. Any
session holder (an unlocked desk, a stolen cookie) can test current passwords at the global 100/min, outside the per-account lockout. `POST /api/auth/update-session {impersonatedBy:"<id>"}` returns 200 — the admin plugin's session field is client-writable (`appScope` itself is correctly refused, `input:false`); harmless today because `/admin/stop-impersonating` is closed.
Apps call only `getSession, signOut, signIn.email, changePassword, resetPassword, requestPasswordReset`. Fix: close both, and move from a denylist to an allowlist of the seven paths the apps use, or use Better Auth's own `disabledPaths` (normalised by the router itself).

**sec-6 — The Team-app code request is a phone-number oracle for "active staff with a login"; and a banned login that holds the Team scope would get a 500 after its device was already trusted.** CONFIRMED (code) for the oracle; the 500 is an edge case.
`backend/src/routes/staff-auth.ts:129-165` (`POST /login`) answers `enabled:false`/"isn't set up" (`:147`) for a number that is not an active staff login and `requiresOtp`+`phoneHint` for one that is; `verify-otp` answers 401 "not recognised" (`:181`) vs 400 "Invalid or expired code" — only the forgot-password flow was made uniform (M1), and the per-IP limit is spoofable (sec-14), so anyone can test which numbers belong to current staff. Edge: `verify-otp` (`:172-226`) and `/session` (`:230-247`) call `issueUserSession` without a catch; a login that is banned yet holds the `pwa` scope and an active staff record (a per-person scope exception, or any future ban) makes the plugin throw `BANNED_USER` → `app.onError` (`app.ts:792`) → 500 + Sentry, after `trustStaffDevice` (`:224`) has already stored a trusted-device row. (A Doctor is portal-only, so `hasTeamAppAccess` 403s first; the default roles do not reach it.) Fix: make `login` and `verify-otp` answer one sentence for every non-success; catch the ban → 403 with `SUSPENDED_SIGN_IN_MESSAGE`; trust the device only after the session exists.

**sec-7 — The unauthenticated forgot-password routes now do an O(N) wide-row scan per call, have no IP limit, and 500 on a `null` body.** CONFIRMED (code); impact PLAUSIBLE.
`findActiveStaffByPhone` (`lib/staff-phone.ts:41-57`) selects `staff.*, user.*` for **every** active staff and filters in JS; `staff-portal.ts:1634` and `:1689` replaced a one-row `eq(staff.phone, …)` lookup with it, on routes with no limiter (`staff-auth.ts` has one, `staff-portal.ts` none). `staff.profileImage` may hold a data URL up to ~1 MB (`staff-core.ts:80-103`), so a request can pull tens of MB. `verify-otp` (`:1677`) and `reset` (`:1740`) destructure `await c.req.json()`; `null`/invalid JSON → TypeError → 500 + Sentry capture per request. Fix: query by normalised phone in SQL with only the needed columns, reuse the Team-app IP limiter, `?? {}` the bodies.

**sec-8 — Deactivated, deleted and offboarded staff keep receiving task reminders by SMS and push.** CONFIRMED (code).
`lib/cron/jobs/task-reminders.ts:34-43` selects every pending recurring assignment with no staff-status filter; `lib/task-notify.ts:60-102` texts `staff.phone` and pushes to `userId` for whoever the assignment names. `pushSubscriptions` rows are never removed at suspension (`login-suspension.ts`, `staff-status.ts`, `specialist-status.ts`, offboarding). Real SMS is ON: a daily "Reminder: <task title>" keeps going to a former employee (and costs credit). Fix: join `staff` and require `status='active' AND deletedAt IS NULL`; delete the login's push subscriptions in `cutOff`/`setSpecialistActive`/offboard.

**sec-9 — `routes/users.ts` is a parallel people-management door with none of the new rules.** CONFIRMED (code); reachable only by `users:*` holders (`bundle_users_manage`, `bundle_settings_full`; no built-in role but the Administrator).
`PATCH /api/users/:id` (`:79-157`) sets `roleId`, e-mail and password for anyone (no `canDelegateRoleChange`, no `canManageLoginOf`, no own-account guard; the other fields are saved before a weak password is refused); `POST /` (`:159`) creates a login with any `roleId`; `PUT /:id/scopes` (`:268`) deletes a person's scope overrides (including offboarding's `granted:false`) and grants scopes; `DELETE /:id` (`:321`) hard-deletes any login, the caller's included. Fix: apply the same helpers or retire the write routes if no screen uses them.

**sec-10 — `canManageLoginOf` judges by role label only, so a "no role" login with per-user bundles or scope exceptions counts as manageable by an HR Administrator.** PLAUSIBLE.
`packages/rbac/src/index.ts:200-206` treats `null` as manageable. A person created without a role but given powerful bundles (`user_bundles`) or scopes by an Administrator can still be password-reset, deactivated or signed out by HR (and, with sec-1, taken over). Fix: treat a role-less login that holds any manual bundle/scope exception as `other` (Administrator-only).

**sec-11 — Opposite lock order between offboarding and staff deactivation can deadlock.** PLAUSIBLE.
`access-management.ts:313-362` updates `user` first, then `staff`; `lib/staff-status.ts:44-51,58-63` locks `staff` (`FOR UPDATE`) then `user` (`lockLogin`). One administrator offboarding while HR deactivates the same person can deadlock; Postgres aborts one with a 500. Fix: make offboarding call `softDeleteStaff` first (or lock `staff` before `user`).

**sec-12 — `specialistRecordHolds` can reopen a deactivated specialist's login.** PLAUSIBLE (needs `staff.isClinicalPractitioner=false`, the default for legacy staff records).
`lib/login-suspension.ts:129-151` ignores a deactivated specialist whose staff record's clinical switch is off. Sequence: staff deactivated (reason "Staff deactivated") → specialist deactivated (left as is) → staff reactivated → `releaseLogin('staff')` finds no holder and lifts the ban while the specialist is still deactivated. Fix: record why a specialist was retired (`deactivatedBy='clinical_switch'`) instead of inferring it.

**sec-13 — Self-service `update-user` accepts any `name`/`image`, and the audit-log view shows the live name.** CONFIRMED (code + probe).
The allowlist hook (`auth.ts:195-202`) checks keys only: a Receptionist can rename themselves "Administrator" (`audit-logs.ts:60` joins `user.name`, so past and future actor labels change; the e-mail beside it does not) and store a ~1 MB `image` string that every Access listing returns (`access-management.ts:126,177`). Probe: `{name:"Administrator"}` and a 900,000-character `image` both 200. Fix: validate (`name` 1–200 chars no control characters; `image` a storage URL or `private-file://` ≤ 2 KB), and show the audit actor from the staff record or a snapshot.

**sec-14 — Per-IP controls and the P1-23 address still trust caller-settable headers until the tunnel is live.** CONFIRMED (code); already documented as pending.
`staff-auth.ts:56` falls back to `X-Forwarded-For` (the chain `clientIp()` was written to forbid), so rotating it defeats the 30/5 min limit; `lib/audit.ts` writes `x-forwarded-for` first into every generic audit row; the P1-23 rows use `clientIp(c)` ("what the trusted proxy reports") which is the caller's own `cf-connecting-ip` until Cloudflare Tunnel fronts the origin. Fix: use `clientIp(c)` in both places; make "tunnel live, `TRUSTED_IP_MODE=enforce`" an explicit go-live item.

**sec-15 — `PUT /api/appointment-type-reminders/:typeId` has no cap on stages and no integer/range check on `offsetHours`.** CONFIRMED (code).
`routes/appointment-type-reminders.ts:127-136`: `z.array(...)` without `.max`, `offsetHours: z.number()` (the column is `integer`). A user with `appointments:update` (the Receptionist) can store thousands of stages (the 1 MB body allows ~10,000); every appointment then schedules one SMS per stage (real sends are on) — and `0.5`/`1e20` end in a 500. Fix: `.max(24)` stages, `offsetHours: z.number().int().min(0).max(24*30)`, reject duplicate (trigger, offset, template).

**sec-16 — Cron surface: the Run button echoes job error text; the internal secret is compared with `!==`.** CONFIRMED (code).
`lib/cron/run-reply.ts` returns up to 500 characters of a failed job's error to the browser ("a failed query can carry its whole parameter list" — the file says so); `routes/internal-cron.ts:60` compares the shared secret non-constant-time on an unauthenticated route. Fix: log the error and send the job's summary or a generic line; use `timingSafeEqual`.

### 2b. Bypass map (ranked by exploitability for a real clinic)
1. `canManageLoginOf` (OQ-5a): **sec-1** (HR Administrator → Administrator/Doctor, one `PATCH` + SMS reset), then sec-2 (any `specialists:*` holder; the owner-dentist on themself), sec-9 (`users:*` holders), sec-10 (role-less logins).
2. `canDelegateRoleChange`: sec-9 (`PATCH/POST /api/users` write `roleId` freely); sec-3 (a kiosk unlock gives a role-less operator the `doctor` role).
3. The deactivation ban: sec-3 (kiosk), sec-4 (`verifySession` routes), sec-8 (reminders/push), sec-12 (specialist ban reopened); sec-6 (edge).
4. The audit trail: sec-14 (caller-set address), sec-13 (self-renaming rewrites the actor label of old rows). Sign-in/change/reset rows and the new session/status rows are written and carry no secret.
5. The password rule: **no bypass found** — every route/hook that writes a password calls it (the seeded admin is the documented exception, §3).

### 2c. Deactivation / suspension, channel by channel
| Channel | After 4.8 |
|---|---|
| Password sign-in (portal, HR, reports) | Refused (403 `BANNED_USER`) after the password is checked; sessions, legacy rows and kiosk epoch ended in the same transaction. |
| Session read (`getCurrentUser`) | Refuses a banned login. **`verifySession()` does not (sec-4).** |
| Team-app phone code / trusted device | Closed for deactivated, suspended, deleted staff (`findActiveStaffByPhone`, trust cleared first). A banned login that still holds the Team scope would get a 500 (edge case, sec-6). |
| Forgot-password text | Not sent to, and cannot reset, an inactive record. |
| Kiosk PIN unlock / token | Checks `staff.status` only (sec-3). |
| Impersonation | Closed at the edge (`/admin/*`). |
| Cached sessions | Cache cleared inside the transaction and again after commit. |
| Push / SMS / reminders | Not cut (sec-8). |
| Share links, confirmation links | Token links, unchanged by design. |
| Reactivation | Lifts only the side's own reason and only when nothing else holds it (row-locked); sec-12 is the one blind spot. |
| Only administrator locking themself out | Guarded on staff status/delete/offboard/role; **open on the specialist routes (sec-2)** and `DELETE /api/users/:id` (sec-9). |

## 3. Judgement: the P1-03 go-live risk (seeded admin) is stated accurately but incompletely
Accurate: the seeded admin is never forced to change its password, and every production deploy re-syncs it from Doppler (`seed-admin.ts`; `deploy.yml:609-610`) so an in-app change is reverted. Not said, and worth saying in the admin-setup chapter: (1) the re-sync bypasses `checkPasswordPolicy` (`SEED_ADMIN_PASSWORD` is unchecked), writes no audit row and leaves open sessions alone; (2) each deploy re-promotes `admin@deneldental.com` to `admin` (an Administrator who removes that role is overruled; the ban, if set, survives); (3) the seeded login has no staff record, hence no SMS recovery — only the e-mailed link to that address works; (4) the register's citation `deploy.yml:586-594` is stale (this round's own edit moved the seed commands to 609-610).

## 4. Checked and found sound
- **Closed doors.** `scratchpad\closed-door-fuzz2.mjs`: real Hono router + a verbatim copy of `isClosedAuthPath` in front of the real better-call/rou3 router with fake endpoints at every real admin/`list-sessions`/username path. 16,065 probes — case, `//`, `%2F`/`%2f`, `%5c`, `\`, trailing `/`, `.`, `/./`, `%2e`, `..`, `;x`, `#`, `?`, `%23`, `%3f`, tab/newline/space, doubled and embedded base path, look-alike Unicode, every character percent-encoded in turn, seven methods incl. HEAD/OPTIONS, detected through a handler side channel — reached **0** closed endpoints; with the check disabled the same run reaches 298 (so the harness works). Why: Hono 4.12.4 `getPath` strips `?`/`#`, node-server hands `new URL().href` (dot segments and backslashes already normalised), better-call does not decode, rou3 is case-exact, `//` and trailing `/` 404 — the check is a superset. All 15 admin endpoints live under `/admin/`; the username plugin has exactly the two closed paths; `server-session/create` is `SERVER_ONLY` (better-call's router skips such endpoints — read in `router.mjs`, not probed) and in any case refuses `ctx.request` and a banned user.
- **What else Better Auth exposes (probed on the real kernel):** sign-up 400 (`disableSignUp`); change-email/delete-user disabled; `update-user` refuses `roleId` at the kernel (`input:false`) and by the hook's allowlist; list-accounts strips password/tokens (`parseAccountOutput`); social/link/get-access-token need a configured provider (404/400 before any account is read); unlink of the last account refused; reset callback and `redirectTo` refuse untrusted origins (403); `/error` output is escaped; cookie-bearing POSTs need a trusted Origin/Referer (`validateOrigin`) so `/api/auth/*` is CSRF-safe although the double-submit layer bypasses it; revoke-session/-sessions/-other-sessions touch only the caller's sessions; `/change-password` 5/min (429 on the 6th) and the password hook runs on every endpoint that writes one.
- **BANNED_USER message.** Wrong password → 401 "Invalid email or password"; correct password on a banned login → 403 with the sentence (probed). It tells a guesser only that a correct password was found on a deactivated account; `recordFailure` is not incremented for 403, which is right.
- **Sessions/IDOR.** `/api/profile/sessions` takes no id, body or query; the login is `getCurrentUser`, the kept session is `getCurrentSessionId` (null → 409, nothing ended); lookups and deletes are `(id, userId)`; tokens are never selected. Staff Sessions routes: `denyUnless(apps, staff:read|update)` → owner by staff id → `canManageSessionsOf` → own-session guard → trust cleared before the session in one transaction; session id pattern restricted. Team-app calls are refused by app and by `blockTeamAppFromStaffAdmin`.
- **Suspension logic.** Both sides lock the login row first; reasons are exact strings; offboarding writes its own; `releaseLogin` hands over to the other side; a soft-deleted record keeps the login suspended; cache cleared in the transaction and again after commit; `lib/rbac.ts` refuses a banned account on every `getCurrentUser`; own-account guards on staff status/delete/offboard/role/self-demotion.
- **Passwords.** Every setter I found calls `checkPasswordPolicy` (staff create/reset/setup-credentials, users, specialists create/onboard/grant-login, registration approval, forgot-password reset, `/change-password`, `/reset-password`, create-user); the policy has linear regexes (no ReDoS) and tolerates non-strings; reset token HMAC is single-use through the credential fingerprint; OTPs are 6-digit, hashed, 5 attempts, 3 requests/15 min/staff/purpose, uniform answers on the forgot-password flow; `mustChangePassword` is set/cleared where documented.
- **Injection/output.** `renderSms` is one pass over a `Map` with a function replacer (no `$` patterns, no prototype keys); the placeholder regexes are linear; template length capped at 1000 before parsing; `fillBulkSms` expands only first name/full name/clinic name (no cross-person leak). No `dangerouslySetInnerHTML`, `innerHTML` writes, `document.write` or `window.open` in changed frontend files; stored URLs are rendered with `rel="noopener noreferrer"` and React 19 (blocks `javascript:` hrefs). No dynamic SQL in new code; migrations 0236/0237 are static and idempotent; `migrate.mjs` is transactional per migration.
- **Other changed routes.** `GET/PUT /api/roles/:id/permissions`: administrator-only (`requireAdmin`, `roleId==='admin'`), scope validated, the role row locked `FOR UPDATE`, `expectedMode` 409 on a stale page, only known `module:action` pairs stored and audited, rows of an app the role no longer uses removed with the scopes (`RoleService.setRoleScopes`). `PUT /api/settings/kv/:key`: per-key registry gate (`write: 'admin'` or module/action), value parsed by the key's schema; dropping `onWrite` removes the only server-side side effect, nothing else reads it. `GET /api/access-management/staff/:userId`: sends a fixed sentence (`suspensionSentence`), never `banReason`/`banExpires`. `PATCH/POST /api/reminder-templates`: `messaging:*` gate, 1,000-character cap before parsing, placeholder refusal; its only weakness is `verifySession` (sec-4). Integrations hub: every route is `settings:read|update` behind a session; the manual cron run needs no secret and is logged by `runJob` + the audit row (a 200 on purpose).
- **No new CSRF/origin gap.** `BYPASS_PATTERNS` (`lib/csrf.ts`) is unchanged; every new state-changing route (`DELETE /api/profile/sessions/others`, the staff session DELETEs, role matrix PUT, template/stage writes) sits behind the double-submit check; `/api/auth/*` relies on Better Auth's Origin check (above). No method-override header is honoured by Hono or better-call. No two-factor or passkey plugin is registered, so none of their endpoints exist.
- **Uploads touched.** Only the new `logo-horizontal-dark` slot, through the same `validateUpload(uploadProfiles.logo)` as the other logo slots and a fixed key (`branding/<kind>.<ext>`); SVG logos are accepted on a prefix check only (public bucket, other origin) — pre-existing, unchanged.
- **Forgot-password timing.** The SMS is detached, but a known number still costs two extra statements (request count + insert) — a measurable, weak oracle; the bodies and statuses are uniform.
- **Secrets.** `GET /api/integrations/{r2,do-spaces,cloudinary,hubtel,anviz,cron-engine}` return booleans and `••••` + last four characters; `GET /resend` returns one boolean; the public branding payload adds only `shortName` and `logoHorizontalDarkUrl`; no token/password/OTP in any log call or audit row in the changed files (`redactSecrets` at the write point; `signedInUserOf` reads four fields); a regex sweep of 347 changed files found no key, token or PEM.
- **Deploy.** `set -eu` + `if ! docker compose run … migrate.mjs; then … exit 1` is correct (an `if !` does not trip `-e`); the old container is untouched on a failed migration and `.env` is restored from `.env.bak.$TS`; secrets are never echoed (names only); `deploy-backend-staging` needs `migrate-staging` under the identical `if`, so it is skipped together with it; no expression injection (`github.ref_name` is only compared); `needs` graph consistent. **No dependency change anywhere in the round** (`git diff HEAD` on every `package.json`, `pnpm-lock.yaml`, workspace file: empty; a scan of 330 changed source files found no undeclared package import).

## 5. Not verifiable without a browser or a running server
Real races (sign-in vs suspension, offboarding vs deactivation deadlock); whether Cloudflare/the tunnel is in front and `cf-connecting-ip` arrives; how the portal renders `BANNED_USER` and the 403 `OWN_ACCOUNT`/`ADMINISTRATOR_ONLY` copy; whether production staff rows hold data-URL profile images (sec-7 magnitude); browser handling of `target=_blank` stored URLs; Doppler `prd`/VPS `.env` values (`SCOPE_ENFORCEMENT`, `TRUSTED_IP_MODE`, `PORTAL_URL`); the SSH/SCP actions and the migrate-first sequence on the real VPS; Hubtel/Resend delivery; the kiosk hardware flow.

## 6. Other lenses (one line each)
- Hygiene: a zero-byte file named `{console.error(e.message)})` was left in `backend/` (untracked, created during the round) — delete it.
- Performance: `findActiveStaffByPhone` (sec-7) loads every active staff and user row per call, on five endpoints.
- Texts: `lib/sms.ts` now runs `fillBulkSms` over **every** outgoing message (OTPs and system texts included), after `renderSms` already filled them — a patient or memo title containing `{firstName}`/`{clinicName}` is expanded a second time (harmless, unintended), and a `{clinicName}` triggers a branding read.
- Docs: register P1-03 cites `deploy.yml:586-594` (now 609-610).
- Tests: no test covers phone edits vs `canManageLoginOf` (sec-1), specialist own-account/link (sec-2), the kiosk ban/scope (sec-3), `verifySession` ban (sec-4).
- Dev tooling: `backend/scripts/own-postgres.mjs` `resetTarget` trusts the host name only; a `localhost` SSH tunnel to another database would pass its "local only" check.
