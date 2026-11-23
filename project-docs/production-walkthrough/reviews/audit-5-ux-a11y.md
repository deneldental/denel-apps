# Audit 5 — UI, user experience and accessibility (lens `UX`)

Auditor 5 of 6. Read-only. No browser was available; everything below comes from reading the components, computing contrast from the real theme tokens, and running the DOM tests.

## Verdict

**Approved with fixes.** There is no Critical finding: nothing a screen of this round does deletes data or takes a wrong action on its own, and the copy that states consequences (sign-out confirmations, the HR deactivate / delete / offboard dialogs, the matrix Save and Return questions, the My profile device list) is accurate and mostly well worded. But 16 Important defects sit in the paths the owner will walk first: a reminder stage that can be saved with no hours and then never fires; unlabelled controls in the stage dialog and in the HR password reset; dialogs that cannot scroll; the new "this template is unavailable" reasons shown at about 2:1 contrast and unreachable by keyboard; failed loads shown as empty lists; a Bulk SMS and a Cron "Run" that act on real people without asking; HR sign-in errors (including the new "deactivated" message) not announced; the PWA to Team app sweep missing the Roles and Bundles tables; unsaved matrix ticks and unsaved brand uploads lost silently; a hand-over password that cannot be checked; a My profile page that contradicts itself after a password change; and a portal Offboard dialog that does not say what it does. Twenty Minor items follow.

**Counts: Critical 0 · Important 16 · Minor 20.**

Evidence base: portal DOM tests 29 files / 247 tests, HR 8 files / 136, `@denel/utils` 4 files / 106, `@denel/app-kit` 1 file / 9, reports 1 file / 6 — all pass. They do not cover the defects below (for example `appointment-reminders-section.test.tsx` never touches the "Hours Before" field, and `profile-signed-in-devices.test.tsx` never ties a password change to the device list). Contrast figures were computed from `packages/ui/src/theme/base.css` and `dark.css`.

---

## Critical

None.

---

## Important

**UX-1 — A "Before Appointment" reminder stage can be saved with no, zero or negative hours; it then never sends.** CONFIRMED
- `portals/src/features/settings/components/appointment-reminders-section.tsx:190-221` (`saveRuleDialog` checks only the template), `:460-470` (the "Hours Before" box: `min="1"` on a number input that is not inside a `<form>`, so nothing enforces it), `:374-376` (the table prints `${rule.offsetHours} hours before`).
- Repro: Settings → Scheduling → Reminders → Add Stage → trigger "Before Appointment" → clear "Hours Before" (or type 0 or -5) → Save Stage. `parseInt('', 10)` is NaN and is sent as `null`. The server accepts it (`offsetHours: z.number().nullable().optional()`, `backend/src/routes/appointment-type-reminders.ts:131`) and the scheduler silently skips it (`if (!offsetHours || offsetHours <= 0 || ...) continue`, `backend/src/lib/scheduler.ts:207-208`). The owner sees "Reminders updated successfully" and a row reading "null hours before"; patients never get that reminder. A one-hour stage reads "1 hours before".
- Fix: for `before_appointment` require a whole number of 1 or more before saving; keep the dialog open and say, beside the field (role="alert", linked with `aria-describedby`): "Enter how many hours before the appointment to send it (1 or more)." Disable Save Stage until valid. Print `${n} ${n === 1 ? 'hour' : 'hours'} before`. (The server should refuse it too: see Other lenses.)

**UX-2 — Four controls on the Appointment Reminders screen have no accessible name.** CONFIRMED
- Same file: Appointment Type select (`<Label>` at `:292` without `htmlFor`, trigger at `:294` without an `id`), Trigger Type select (`:445-451`), Hours Before input (`:462-468`), SMS Template select (`:473-478`). `Label` associates only through `htmlFor` (`packages/ui/src/label.tsx`), so a screen-reader user hears "combobox" or "spin button" with no purpose, and speech control cannot target "Hours Before". This dialog is the one the owner must use to change a reminder. The new pickers elsewhere in the round (Bulk SMS `sms-template`, Holidays `holiday-template`, Schedule a Reminder `sr-template`) do it correctly; this one is the odd one out.
- Fix: give each trigger / input an `id` and its `<Label htmlFor>`; point Hours Before at the hint from UX-1 with `aria-describedby`.

**UX-3 — Deleting a reminder stage is instant and unconfirmed, and saves can overlap.** No-confirm CONFIRMED; overlap PLAUSIBLE
- `appointment-reminders-section.tsx:223-226` (`deleteRule` saves at once), `:406-424` (the icon buttons are disabled only while loading or failed, `stagesLocked` `:143-144`, not while a save or the refetch is running). Every save REPLACES all of the type's stages with the list on screen (the component's own comment `:140-142`; the server deletes then inserts, `appointment-type-reminders.ts:170-185`).
- Scenario: trash on stage A, then (before the refetch lands) edit stage B: the second save is built from the list that still contains A, so A comes back. Even without the race, one mis-click on the red trash icon beside the pencil silently removes a patient-facing reminder with no undo.
- Fix: confirm first ("Delete the 24-hours-before reminder? Patients will stop getting it. You can add it again with Add Stage.", button "Delete stage"); disable every stage control while `updateRemindersMutation.isPending` or the list is refetching.

**UX-4 — Dialogs cannot scroll: the title and the Save / Create button can fall outside the viewport and be unreachable.** CSS CONFIRMED; occurrence PLAUSIBLE
- `packages/ui/src/dialog.tsx:38` and `alert-dialog.tsx:35`: `fixed top-[50%] translate-y-[-50%]` with no `max-h` and no `overflow-y-auto`, and Radix locks page scrolling while a dialog is open. The round's tall dialogs set no height rule: the CRM SMS Templates editor (`portals/src/features/crm/pages/sms-templates.tsx:429-523`: header, name, 5-row textarea, chips, notice, Admin-only switch, footer, roughly 600 px or more), Edit SMS Template (`appointment-reminders-section.tsx:521-588`), Add / Edit Reminder Stage (`:435-518`), and HR Delete / Offboard with the reason box. On a 360 x 640 phone, or a 1366 x 768 laptop at 125 to 150 percent zoom (common for older staff), the top and bottom are outside the viewport and the page behind cannot be scrolled. Older HR dialogs already add `max-h-[90vh] overflow-y-auto` (for example `registrations-panel.tsx:471`), so the fix is known. Sheets are fine (the changed ones carry `overflow-y-auto`).
- Fix: put `max-h-[calc(100dvh-2rem)] overflow-y-auto` on `DialogContent` and `AlertDialogContent` (one change repairs every caller).

**UX-5 — The reason a template is unavailable is the least legible text on the screen, and keyboard users never reach it.** CONFIRMED
- `portals/src/shared/components/template-select-items.tsx:27-30` renders `<SelectItem disabled>` with "— needs details a reminder can't fill" in `text-muted-foreground`; `packages/ui/src/select.tsx:111` dims a disabled item to 50 percent (`data-[disabled]:opacity-50`). Computed contrast: muted-foreground is 4.83:1 on white, at 50 percent it is **1.97:1**, below even the 3:1 large-text floor. Radix skips disabled items in arrow-key and type-ahead navigation, so a keyboard or screen-reader user hears only the usable templates and is never told why, say, "Appointment — Confirmation link" is missing. Same code in the stage dialog (`appointment-reminders-section.tsx:482-496`) and in Bulk SMS, Holidays, both Schedule a Reminder screens and the patient-chart Schedule SMS Reminder dialog (six pickers).
- Fix: keep unavailable options focusable (`aria-disabled`, and ignore the choice in `onValueChange`) and show the reason at full opacity (`data-[disabled]:opacity-100`), or list them under the select: "Not offered: Appointment — Confirmation link (needs a confirmation link)."

**UX-6 — A failed load looks like an empty list.** CONFIRMED
- SMS Templates: `sms-templates.tsx:176-181` (`load` has no failure branch) leads to `:307-323` "No templates yet / Create first template" and the Suggested templates. Holidays history: `holidays.tsx:90-95` leads to "No SMS history yet." Specialists list: `portals/src/features/specialists/pages/index.tsx:62-66` (a toast, then `res.data` is undefined) leads to the "No specialists yet" empty state with an Add button. Portal Portal Matrix and Team app Matrix pages: `access-management/pages/matrix.tsx:5-25` and `pwa-matrix.tsx:146-166` show "Loading roles…" forever when `/api/roles` fails (the HR `matrix.tsx` has an error state with retry; the portal copy does not).
- Scenario: the API hiccups, the administrator opens SMS Templates, sees an empty library and is invited to create, or to re-add the suggested "New Patient Welcome", a template that already exists.
- Fix: keep an `error` flag and show "Could not load the templates. Try again" with a button, as the Appointment Reminders screen does (`appointment-reminders-section.tsx:332-348`).

**UX-7 — Bulk SMS sends to every ticked patient with no confirmation, and the button says "1 Recipients".** CONFIRMED
- `portals/src/features/messaging/components/bulk-sms-tab.tsx:333-346` (label `Send SMS to {n} Recipients`) and `:90-121` (`handleSend` goes straight to `sendSMS`). After the audience resolves, everyone is ticked by default (`:76-79`). Real texts are ON and cost credit. Holidays asks first (`holidays.tsx:148-155`); the Birthday and Follow-up "Send All" buttons do not either.
- Fix: confirm ("Send this text to 143 patients? Each patient gets it once and it uses SMS credit. A sent text cannot be recalled." button "Send to 143 patients") and label the button `Send to ${n} ${n === 1 ? 'patient' : 'patients'}`.

**UX-8 — Cron Engine "Run" fires the job at once, with no question.** CONFIRMED
- `portals/src/features/integrations/components/cron-engine-config-card.tsx:229-245` (button "Run", handler `runNow` `:77-86`). The registry (`backend/src/lib/cron/registry.ts`) includes `scheduler-tick` (sends due reminders and birthday texts), `lateness-policy-weekly` (issues staff lateness queries by SMS), `audit-retention-monthly` (purges audit rows), `no-show-auto-mark`, `compliance-renewal-reminders`. The card's own text calls Run "useful for sanity-checking" (`:156-157`). A curious click sends real messages or deletes rows.
- Fix: ask per job, with its description: "Run scheduler-tick now? Every 15 minutes: scheduled reminders, credential/document expiry checks, birthday SMS. This runs it once, immediately; texts and e-mails go to real people." (button "Run now").

**UX-9 — HR sign-in errors are not announced, and the HR auth pages have no heading.** CONFIRMED
- `hr/src/features/auth/pages/login.tsx:69` renders the error as a plain `<p className="text-sm text-destructive">`, without `role="alert"` (the portal's `login/index.tsx:67-72` has it; so do HR `change-password.tsx:101` and the last step of `forgot-password.tsx:222`). Forgot-password steps 1 and 2 (`hr forgot-password.tsx:146`, `:176`) have the same gap. The new "Your account has been deactivated. Please contact your administrator." reaches HR through app-kit `signIn` (`packages/app-kit/src/auth/create-auth.tsx:193`, `error.message`), and a screen-reader user hears nothing. `AuthShell` (`hr/src/features/auth/components/auth-shell.tsx:31-69`) has no heading element (the "Human Resources" pill is a Badge), so these pages have no h1, unlike the portal's `AuthLayout`.
- Same line of code: `error.message || 'Invalid credentials'` means a server outage with an empty body reads "Invalid credentials" in HR; the portal says "Authentication service error. Please try again shortly." (`portals/.../login/actions.ts:34-39`).
- Fix: `role="alert"` on those three paragraphs; an `<h1 className="sr-only">` (or a visible title) in `AuthShell`; map 5xx and network failures as the portal does.

**UX-10 — The PWA to Team app sweep missed the Roles and Bundles tables, and the two apps differ.** CONFIRMED
- Portal Access Management → Roles: `portals/src/features/users/components/roles-section.tsx:319-321` (badge `{scope}` with `capitalize` reads "Pwa"), `:406-413` (Application Access check-boxes "Portal" / "Pwa"), `:440-441` (bundle badge "Pwa"); `bundles-section.tsx:305-310` ("Pwa") although its own select (`:394-397`) now says "Team app". HR: `hr/.../roles.tsx:99-103` (TagBadge `{s}` gives "Pwa", "Hr"), `:295-297`, `bundles.tsx:81-83` (uppercase "PWA"), while the HR checkboxes were changed to "Team app" (`roles.tsx:38-42`). The portal role editor offers only Portal and Pwa (no HR app); HR's offers all three. HR copy also says "interface scopes", "no scopes", "slug-locked" (`roles.tsx:68`, `:106`, `:258`).
- Fix: one scope-to-label map (Portal / Team app / HR app / All apps) used by both apps' tables, badges and checkboxes; offer the HR app in the portal role editor or say why not; "Apps this role can sign in to", "no apps".

**UX-11 — In the permission matrix, switching to another role's tab silently throws away unsaved ticks.** CONFIRMED
- `portals/src/features/access-management/components/role-permission-matrix.tsx:306-330` (`grantMap` and `dirty` are local to `MatrixEditor`) and `:665-700` (Radix `TabsContent` unmounts the inactive tab; `packages/ui/src/tabs.tsx` has no `forceMount`). No prompt, no leave-page guard. The HR copy is identical. The "Unsaved changes" badge (`:470-474`) promises the edits are held; clicking "Doctor" to compare erases them.
- Fix: keep edits per role in `RolePermissionMatrix`, or ask "Discard unsaved changes to Receptionist?" on a tab change (the existing discard dialog), and arm `beforeunload` while dirty.

**UX-12 — The temporary password an administrator types for someone else can be neither revealed nor checked.** CONFIRMED
- `portals/.../specialists/components/add-specialist-sheet.tsx:312-319` and `grant-login-dialog.tsx:126-133` use a bare `<Input type="password">`: no show/hide, no confirm field. HR's equivalents use `PasswordInput` with the eye (`hr/.../edit-access-sheet.tsx:422`, `team-member-sheet.tsx` `tm-password`). A typo is invisible; the doctor is handed a password nobody knows and cannot sign in until an administrator resets it, and after creation the screen only toasts "… created with a portal login".
- Fix: use the portal `PasswordInput`; for a password someone else must receive, add "Confirm password" or reveal it once after creation.

**UX-13 — HR Edit access → Reset password: unlabelled field, bare "Reset" button.** CONFIRMED
- `hr/src/features/staff/components/edit-access-sheet.tsx:412-453`: the `PasswordInput` (`:422-429`) has no `<Label htmlFor>` (only an `<h4>` above), so no accessible name; the button reads "Reset" (`:438`) and becomes a spinner with no text while it works (no name at all for that moment); the rule hint (`:441`) and the problem line (`:442-444`) are not linked with `aria-describedby`. "This staff" (`:418`, `:447`) should be "this staff member".
- Fix: `<Label htmlFor="edit-reset-password">New password for {name}</Label>`, `aria-describedby` to the hint and the problem, button "Reset password" (keep the text while it spins).

**UX-14 — After a password change, My profile still lists the devices it has just signed out.** CONFIRMED
- `portals/src/features/profile/pages/index.tsx:139-150` and `hr/src/features/profile/pages/index.tsx:64-78`: `ChangeOwnPasswordForm` (`packages/ui/src/blocks/profile.tsx:77`, `:109-113`) says "Password changed. You were signed out of your other devices." but nothing refreshes `useOwnSessions` (no `retry()` after `{ ok: true }`). Better Auth ends every session and issues this browser a new one (the page's own comment, portal `index.tsx:25-28`), so the list keeps the other devices and a "This device" row for a session that no longer exists. "Sign out my other devices" stays enabled and, pressed, asks "This signs you out on 3 other devices…" and then answers "You were not signed in on any other device."
- Fix: on success call `ownSessions.retry()` in both pages (or give the block an `onChanged`).

**UX-15 — The portal's Offboard (the doctor's Access tab) was not brought in line with the HR one.** CONFIRMED
- `portals/src/features/staff/components/permissions-tab.tsx:172-173` says "Unsets the role, revokes portal and Team app access, bans the account, and soft-deletes the staff record in one transaction." (developer words). `:180` the button is enabled for everyone, including the viewer's own account and non-administrators (HR checks `offboardRule`, `hr permissions-tab.tsx:72-77`, `:216`). `:196-203` the dialog says only "Captured on the audit log for compliance. Required (≥3 characters)." — it never says what will happen or that it cannot be undone from the app (HR's does, `hr permissions-tab.tsx:242-245`); a failure is a toast, not an inline message; the title has no question mark (`:198`). This is the only place a doctor can be offboarded (used only by `specialists/components/specialist-access-step.tsx:55`), and that file (`:49-52`) promises "role + scope + per-user bundle grants. The same controls HR uses" — the tab has none of those controls.
- Fix: reuse HR's text and `offboardRule`; dialog "Offboard {name}? Their role and app access are removed, they are signed out everywhere and cannot sign in again, and their record is archived. This cannot be undone from the app." (button "Offboard"); reword "Access summary" to say what is there.

**UX-16 — Brand Assets: an upload is not saved until the button at the bottom, and neither the toast nor the page says so.** CONFIRMED
- `portals/src/features/integrations/components/branding-config-card.tsx:224-236` (an upload only edits local state and toasts `${kind.replace(/-/g, ' ')} uploaded`, for example "logo horizontal dark uploaded"), `:283-292` (save), `:1142-1146` (the Save button; only hint "Changes apply on the next page load."). There is no "Unsaved changes" cue and no leave guard, and the Settings tab strip (buttons, `settings/pages/detail.tsx:276-293`) unmounts the card, so choosing another tab loses the pictures. This is the new-system flow ("upload your logos").
- Fix: toast "Dark-background logo uploaded. Press Save brand assets to use it."; an "Unsaved changes" chip beside the button; a guard on tab change and `beforeunload` while changed. (See Other lenses: a same-extension re-upload overwrites the live file at once.)

---

## Minor

**UX-17 — Delete template: the confirmation is incomplete and the likely failure is unexplained.** PLAUSIBLE
- `sms-templates.tsx:525-534` says only "Patient-specific reminders using this template will not be affected." Nothing about reminder stages or Bulk SMS. `appointment_type_reminders.templateId` is a plain FK (`backend/src/db/schema/comms.ts:155-157`) and DELETE never checks use (`backend/src/routes/reminder-templates.ts:178-209`), so deleting a custom template a stage uses should end in the 500 "Failed to delete template" with no reason (read from the schema, not run).
- Fix: backend check plus "A reminder stage uses this template. Choose another template for that stage first."; confirmation: "Reminder stages and messages that use this template will need another template."

**UX-18 — SMS template cards show the internal key and an illegible character count.**
- `sms-templates.tsx:347-355` prints the system template's key in a mono badge (the backend comment names keys such as `lab_status:*`; tooltip "System template — sent automatically (key)"); `:404-406` "{n} chars" is `text-[10px] text-muted-foreground/50` = 1.97:1.
- Fix: badge "System" (tooltip "Sent automatically by the system"); `text-xs text-muted-foreground`.

**UX-19 — "in braces" appears in about ten patient-safety messages; in a dental clinic "braces" are orthodontic braces.**
- `sms-templates.tsx:87,89,90,291-292,433`; `appointment-reminders-section.tsx:199,257,262-263,503`; `bulk-sms-tab.tsx:87`; `holidays.tsx:76`; server strings shown in toasts: `backend/src/routes/reminder-templates.ts:64`, `appointment-type-reminders.ts:123`. The same idea is also called "details" (new copy), "placeholders" (Settings title "SMS Templates & Placeholders", `settings-groups.ts:223`) and "Tags" (`crm-automations-section.tsx:136-139`).
- Fix: "the patient would see {url} typed out as it is"; use "details" everywhere, never "braces" or "tags".

**UX-20 — Device / session / sign out: three words for one thing.**
- My profile badge "This device" (`packages/ui/src/blocks/profile.tsx:368`) vs HR Sessions badge "This session" (`hr/.../staff-sessions-tab.tsx:291`) and note "To end it, sign out from your menu" (`session-display.ts:163`) while the menu item says "Logout" (`portals/.../user-menu.tsx:178`, `hr/.../user-menu.tsx:132`; toast "Logged out successfully"). HR announces "(3 sessions ended)" (`packages/utils/src/session-display.ts:309`) where My profile says "Signed out of 3 other devices." "Show all 7 devices" (`profile.tsx:304`) counts sessions, so one PC with several kiosk unlocks reads as many devices (the comment at `:204` admits it). HR's intro "Where Jane is signed in: the portal, the HR app, reports and the Team app." (`hr session-display.ts:54-57`) reads as a status, as if Jane were signed in to all four.
- Fix: say "device" for people everywhere ("This device", "3 devices signed out"), count distinct device + app pairs or say "sign-ins", name the menu item "Sign out", intro "Jane's sign-ins on the portal, HR app, Reports and Team app."

**UX-21 — Deactivate / suspend / ban / offboard / delete: five words for one family.**
- HR menu "Deactivate" and "Delete" (which offboards, `role-access.ts:228-235`); the Access tab "Offboard" (`hr permissions-tab.tsx:196`); "Their login is suspended" (`:206-208`) and "Login suspended: …" (`packages/rbac/src/index.ts:252-257`); portal "bans the account" (`portal permissions-tab.tsx:172`) and a "Banned" badge (`access-management/pages/index.tsx:284-288`); sign-in says "deactivated" (`rbac index.ts:244-245`). After reactivating a specialist whose login stays suspended the portal toast only says "{name} reactivated" (`specialist-status-button.tsx:46`), while HR explains why the person still cannot sign in (`role-access.ts:260-268`).
- Fix: "Deactivated" = cannot sign in until reactivated; "Offboarded" = has left; drop "suspended / banned / bans" from screen text; tell the portal user when the login stays suspended.

**UX-22 — Spelling, term and format variants between screens.**
- "Specialty" (Add / Edit sheets) vs "Specialisation" (detail field, list fallback "Specialisation not set", Settings noun); "doctor" (Services step 3 "Doctors & commission", "Add doctor", role "Doctor") vs "Specialist" (menu, Add specialist); "E-mail" (`profile.tsx:50`, `PASSWORD_RULE_HINT`) vs "Email" (sign-in labels, Add specialist, "Email From"); dates "Oct 29, 2026 · 8:00 AM" (`scheduled-reminders-tab.tsx:355`, Holidays history `holidays.tsx:339`, reminders page `fmtDate`) vs "29 Oct 2026, 08:00" (`packages/utils/src/date.ts`, en-GB 24-hour, used by the new session rows) vs en-GH previews (`portals/src/shared/utils/reminder-preview.ts:19-30`).
- Fix: UK spelling ("Specialisation", "Email") and one date helper (`formatDateTime`).

**UX-23 — Raw ids and developer words on access and automation screens.**
- "What this person can do" prints module and action ids (`financial_records`, `access_management`) in both apps (`hr permissions-tab.tsx:175-184`, `portal permissions-tab.tsx:148-157`) although the matrix has labels (`humaniseModuleName`); "Who can do X?" lists raw role ids such as `hr_admin` (`portal access-management/pages/index.tsx:266-270`; the backend returns `viaRoles: grantingRoleIds`, `access-management.ts:658`), raw module / action ids in its selects, "Banned" (`:284-288`) and "Admins bypass this check via the admin-role short-circuit." (`:257-259`); the Team app "Enabled Modules" switches are named `${mod} enabled` (`pwa-matrix.tsx:126`, for example "my_payslips enabled"); HR Edit access "Surface access" and "Granular access — per-user bundles" (`edit-access-sheet.tsx:462`, `:497`); CRM Automations "enforced by the payment-reminder route", "first scheduler run" (`crm-automations-section.tsx:228-231`); Hubtel "overrides env" (`hubtel-config-card.tsx:51,77`).
- Fix: run ids through `roleLabel` and the matrix labels; plain sentences ("Administrators are not checked: they can do everything.").

**UX-24 — Integrations hub wording and status words.**
- `integrations/pages/index.tsx`: Cron Engine "Pick the scheduler (in-process node-cron, QStash, or both)…" (`:221-223`), Database Backup "Scheduled pg_dump backups…" (`:204`), Storage Routing "Map each file category…" (`:230-231`), e-mail "Set on the server" with no next step (`:420-422`); one idea in three labels, "Needs Config" / "Not set up" / "Not Connected" (`:310-312`, mixed capitals); a "Fix" button that names nothing (`:380`); the warning prints provider ids "r2, do-spaces" (`:342-344`); the Cron card itself is node-cron / QStash / Redis lock (`cron-engine-config-card.tsx:97-99,143,156-157`).
- Fix: "Scheduled jobs — runs the clinic's timed tasks, such as sending reminders; see when each last ran"; "Needs setup"; "Open storage setup"; "Ask your technical contact to add the Resend key".

**UX-25 — Contrast and tiny type.** Computed from the theme tokens:
- `text-destructive` is 3.76:1 on white and 3.75:1 (card 3.53:1) in dark mode, so every inline error of the round (stage notice, template notice, My profile alerts, delete-reason error) is 12 to 14 px text below 4.5:1. "Unsaved changes" `text-amber-600` 3.19:1 (`role-permission-matrix.tsx:471`, `pwa-matrix.tsx:83`); "Follows this matrix" white on emerald-600 3.77:1 (`role-permission-matrix.tsx:462`); Holidays counter `text-orange-500` 2.80:1 (`holidays.tsx:242`); the HR tax note `text-amber-700` without a `dark:` variant, about 3.7:1 on the HR dark card (`hr tax-config/pages/index.tsx:324`; HR follows the OS dark setting). Hints and chips are 10 to 11 px (`service-doctors-section.tsx:250-269,409`).
- Fix: an error text token of at least 4.5:1 (red-700 light, red-400 dark); amber-700 / emerald-700 with dark variants; 12 px minimum for hints.

**UX-26 — Small targets.**
- Matrix tick boxes are 16 px and the only clickable part of a 72 px cell (`packages/ui/src/checkbox.tsx:12`; `role-permission-matrix.tsx:537-543,562-570`); the pencil that edits a stage's template text is 24 x 24 with a 12 px icon (`appointment-reminders-section.tsx:384-392`); SMS template card icons are 28 px (`sms-templates.tsx:360-380`).
- Fix: pad the checkbox to at least 24 px (44 px on touch); make "Edit text" a text button.

**UX-27 — Errors reach the user only as toasts with no field marked, and some give no reason.**
- Add / Edit specialist: `toast.error(problem)` (`add-specialist-sheet.tsx:130-135`, `edit-specialist-sheet.tsx:123-128`), no `aria-invalid`, no focus, while Grant login shows the same kind of problem inline with `role="alert"` (`grant-login-dialog.tsx:140-144`). Both Schedule-a-Reminder screens answer any failure with "Failed to schedule reminder" (`appointments/pages/reminders.tsx:399-405`, `scheduled-reminders-tab.tsx:146-152`) though the server may say why, and neither refuses a time in the past, which the patient chart's dialog does (`patient-reminders-tab.tsx:194-199`).
- Fix: inline `role="alert"` under the field, focus it, `aria-invalid`; show `res.error`; add the "must be in the future" guard.

**UX-28 — Add specialist / Grant login: no discard guard, unexplained fields, conflicting copy.**
- Closing the sheet by overlay click or Esc resets the whole form, password included (`add-specialist-sheet.tsx:171-177`); HR sheets and the portal's patient sheets use the dirty guard. "Withholding %" (`:276-283`) and "TIN" (`:286-292`) are unexplained. Grant login says "ask them to change it after the first sign-in" (`grant-login-dialog.tsx:135-137`) while Add specialist says "They will be asked to choose their own password" (`add-specialist-sheet.tsx:321-324`); the system forces the change. After creation nothing tells the administrator what to hand over (address of the portal, e-mail, password).
- Fix: `useFormDirtyGuard`; hints "Tax the clinic holds back when it pays commission — leave blank if unsure" and "Taxpayer identification number (optional)"; use the "will be asked to choose their own" sentence in both.

**UX-29 — False "Leave site?" prompt on CRM → SMS Templates (register P1-37, now reproducible).**
- `sms-templates.tsx:270-278` computes `isDirty` against `editing` (a stale copy after a save) and nothing clears the form after Create, Update or Discard, while the portal hook arms `beforeunload` for the whole life of the page (`portals/src/shared/hooks/use-form-dirty-guard.ts:54-65`). After creating or editing one template, reloading or closing the tab asks "Leave site?" with everything saved: the P1-28 complaint, fixed in HR only.
- Fix: reset the form on save / discard, or port HR's `open`-aware hook (`hr use-form-dirty-guard.ts:21-45`).

**UX-30 — Reminder stage screen: two pencils, developer words, thin empty state, pointer label mismatch.**
- Two pencils in one row mean different things (24 px "Edit Template text" beside the template name, 40 px "Edit stage" at the right: `appointment-reminders-section.tsx:384-392` vs `:406-414`), so changing the SMS text is easy to miss; "Trigger", "Interval", "overrides" (`:316-318,359-362`); the empty state "No reminder stages configured." does not say patients will get no reminders or what to do (`:352-354`); the CRM pointer says "Scheduling → Appointment Reminders" (`crm-automations-section.tsx:81`) but the tab is labelled "Reminders" (`settings-groups.ts:249`).
- Fix: "Edit text" link; columns "When / Send / Message"; empty text "No reminders are set up, so patients won't get appointment texts. Use Add Stage to create one."; pointer "Scheduling → Reminders".

**UX-31 — Messaging tabs speak three placeholder dialects and only Bulk warns; Holidays has a misleading counter.**
- Bulk uses `{{firstName}}` chips and converts `{firstName}` from templates (`bulk-sms-tab.tsx:240-243,301-314`); Birthday uses `{{name}}` / `{{age}}` and Follow-up `{{name}}` / `{{type}}` / `{{date}}` with no check (`birthday-sms-tab.tsx:46-48,152`, `followup-sms-tab.tsx:45-47,159`), so typing `{{firstName}}` there sends it raw; SMS Templates teach `{firstName}`. Holidays: "123 / 160" with a real limit of 918 reads as a cap and turns orange at 161 (`holidays.tsx:229,241-245`); the select placeholder says "Pick a reminder template…" (`:203`); the chosen template name stays after the text is edited (Bulk resets it, `bulk-sms-tab.tsx:291`); the history refresh button is icon-only with no name (`:283-285`); the confirm says "to 1 patients" (`:151`).
- Fix: one syntax and one warning component for all four tabs; "~n SMS" like Bulk; `aria-label="Refresh history"`; plural-aware counts.

**UX-32 — Matrix polish.**
- The most important consequence of Save for a built-in role — the next system update wipes it (`seed-rbac.ts:165` runs on every production deploy, `deploy.yml:609`) — is the last of five sentences in the one-time Save question (`packages/rbac/src/matrix-copy.ts:107-111`) and appears nowhere on the page, so "Follows this matrix" reads as permanent. The first question's button says "Replace bundles" (`matrix-copy.ts:116`) though the bundles stay attached (title: "Switch … to the matrix?"). "Other" modules are sentence case ("Access management", `role-permission-matrix.tsx:521`) beside Title Case labels. The Team app page stacks three tab rows (`pwa-matrix.tsx:153-172`). No screen exists for the HR app's matrix although the component and API support `scope=hr` (`MATRIX_TITLES.hr`), so HR Administrator and External Trainer only ever see "does not use the portal / the Team app".
- Fix: add the one-line built-in-role warning to `modeHint`; button "Use the matrix"; Title Case for "Other".

**UX-33 — Focus and announcements on My profile and Sessions.**
- After "Sign out my other devices" the trigger is disabled (`pending`, then "You are only signed in on this device.", `session-display.ts:223-237`), so Radix cannot return focus and keyboard focus drops to the top of the page (`profile.tsx:316-330`); HR's Sessions row disappears after its Sign out (`staff-sessions-tab.tsx:126`). The success sentence is spoken twice, once by the toast (`use-own-sessions.ts:45`) and once by the block's live line (`profile.tsx:337-347`); the loading skeleton is `aria-hidden` with no "Loading…" text (`:283-286`); the password-changed `role="status"` is inserted together with its text (`:175-179`) rather than pre-rendered.
- Fix: move focus to the status line (`tabIndex={-1}`) or the list heading after the action; do not toast what the block announces; give the skeleton a visually hidden "Loading your devices".

**UX-34 — Recovery copy for people who cannot sign in.**
- Portal forgot-password's code step says "We sent a 6-digit code to the number ending …" and offers only "Use a different number" (`forgot-password/index.tsx`, OTP step); a deactivated or unknown number gets no text (Task 4.8, `lib/staff-phone.ts`), so the person waits with no hint and no "Send again". The Team app tells a deactivated person "This phone number is not recognised." (`backend/src/routes/staff-auth.ts:181,238`) — it is their number.
- Fix: "If this number is on an active account, a code arrives within a minute. Nothing yet? Check the number or ask your administrator."; Team app "We can't sign you in with this number. Please contact your administrator."

**UX-35 — Password refusals that do not say why.**
- `packages/utils/src/password-policy.ts:92-98` answers "Password contains a word that is too easy to guess. Choose something unrelated to the clinic." without naming it, and the test is a substring match, so "accidental-sunshine-2026" is refused because it contains "dental" ("administration" for "admin", "clinical" for "clinic"); the hint lists only the clinic's name, the e-mail and "password", not welcome / admin / qwerty / letmein / changeme. Every new account meets this at the forced first change.
- Fix: name the word ("Password cannot contain "dental": …"), match whole words, list the denied words in the hint.

**UX-36 — Unnamed or mis-named controls on screens the round touched.**
- CRM Automations: the "Queue Birthday SMS" switch (`crm-automations-section.tsx:107-113`) and the three recall-month inputs (`:168-215`, `<Label>` without `htmlFor`) have no accessible name. The SMS template "Admin only" switch carries `aria-label="Restrict this template to administrators"` (`sms-templates.tsx:506`), which hides the visible label from speech control. `PasswordInput`'s show / hide button does not expose its state (`packages/ui/src/password-input.tsx:30-39`).
- Fix: `id` + `htmlFor` / `aria-label` matching the visible text; `aria-pressed` on the reveal button.

---

## Checked and found sound

- **My profile (portal + HR, shared blocks in `packages/ui/src/blocks/profile.tsx`):** labels tied with `htmlFor`/`useId`, `noValidate` so every refusal reads the same, double-submit ref, `aria-describedby` for the rule, long e-mails / names wrap (`break-words`), device rows wrap and carry badges, a disabled "Sign out my other devices" explains why in visible text beside it (`aria-describedby`), stable `aria-live` line for the sign-out result, "Show all" with `aria-expanded` / `aria-controls`, confirmation text states the count, the devices and the Team-app phone consequence. Portal and HR pages and hooks are kept identical.
- **HR Sessions tab:** stable live region, visible reasons for every disabled or limited state ("Only an Administrator can sign this person out."), per-row `aria-label` contains the visible "Sign out", wraps at 360 px, addresses hidden for people the viewer may not manage, load failure with Try again.
- **HR staff list / Edit access / Offboard (HR):** Deactivate and Delete menu items show the refusal beside them, confirmations name the consequences ("signed out everywhere … until you reactivate them"), delete / offboard errors stay inside the dialog with `role="alert"`, the result is announced in a stable `role="status"` line, own-account and administrator-only rules are explained, "Offboard" is not offered on one's own account.
- **Sign-in (portal):** `role="alert"`, the deactivated sentence ("Your account has been deactivated. Please contact your administrator.") shown only for the `BANNED_USER` refusal, generic text for other 403s; AuthLayout landmarks and heading; dark-surface logo with fallback (`BrandLogoOnDark`), kiosk logo.
- **Password pages:** portal change / forgot / reset, HR change / forgot (reset step) and reports reset use `role="alert"` and the shared hint; portal and reports tests pass.
- **Matrix:** portal and HR components differ only in badge tones and the data layer (diffed); every checkbox has an `aria-label` ("Label: Write (tick Read first)"); disabled Write explains itself; the 72 px grid fits 360 px; the empty-grid case ("does not use the portal") is explained; the 409 `ROLE_CHANGED` path reloads; the empty Save is refused with a sentence.
- **Appointment Reminders:** load-failure alert with Try again and locked controls (no replace-all over unseen stages), stable `role="status"` notices that change only when the state changes (not per keystroke), "Add Stage" disabled with a visible reason while loading, counter and length limit on the template text.
- **Services step 3 (service-doctors-section):** every control labelled, `aria-invalid` + `aria-describedby`, remove button named per doctor, failure state with retry, plain-language per-row hints; plan-line footnote ("No commission" / "Commission: n%") consistent with the link rule.
- **Specialists:** commission copy shared by Add / Edit (`commission-rate-copy.ts`), required rate with a hint, "no default" wording consistent between list and Commission tab, specialty names shown through `specialtyLabel`, status dialog states the login consequence.
- **Integrations hub:** six tiles; "Couldn't check" instead of a false "Needs Config"; e-mail tile honest ("Set on the server"); the dark-logo slot preview on navy; sender-ID pointer to the Hubtel page.
- **Role names:** one `roleLabel` everywhere in the name menus and HR lists; custom roles fall back to their stored name.
- **Duplicate checks:** no "free-form", "registry", "appScope" or scope keys leak into screen text (only the "Pwa"/"Hr" case in UX-10).

## Not verifiable without a browser or a running server

- Real cut-off / unreachable footers of dialogs at 360 x 640 and at 125 to 200 percent zoom (UX-4 is computed from the CSS).
- Focus return and tab order in Radix dialogs, selects and menus; what a screen reader actually says for the toast plus live-region duplicate, for `role="status"` inserted with its text, and for skipped disabled options (UX-5, UX-33).
- Measured contrast in the rendered pages and the real dark-mode look of the HR app (figures here are computed from the tokens).
- Whether the browser really shows "Leave site?" (UX-29), password-manager handling of the hidden username field in `ChangeOwnPasswordForm`.
- Touch behaviour and target feel on a tablet; sonner toast timing against the longer messages.
- The delete-template foreign-key failure (UX-17) and Better Auth's replacement of the current session on `changePassword` (UX-14 relies on the page's own comment and Better Auth's documented behaviour).
- Very long real device names from live user agents.

## Other lenses

- **Backend (reminders):** `PUT /api/appointment-type-reminders/:id` accepts `offsetHours` null / 0 / negative / fractional (`appointment-type-reminders.ts:131`) and the scheduler skips such a stage silently (`scheduler.ts:207-208`) — validate on the server too.
- **Backend (templates):** `DELETE /api/reminder-templates/:id` does not check use by `appointment_type_reminders` (`reminder-templates.ts:178-209`; FK `comms.ts:155-157`).
- **Product / ops (matrix):** `seed-rbac` runs on every production deploy and deletes every system role's matrix rows (`seed-rbac.ts:165`, `deploy.yml:609`), so a matrix saved for any of the seven built-in roles does not survive the next deploy; the Save question says so, but the feature is close to decorative for built-in roles — an owner decision.
- **Backend (branding):** single-slot brand assets are stored at a fixed key (`branding/logo-horizontal-dark.png`, `integrations.ts:623-632`), so a same-extension re-upload overwrites the live file before anyone presses Save; "unsaved" and "live" can differ.
- **Backend (copy):** server error strings that reach toasts say "in braces" (`reminder-templates.ts:64`, `appointment-type-reminders.ts:123`).
- **Password policy:** denylist substring matching (`password-policy.ts:92`) refuses ordinary words ("accidental", "administration", "clinical").
- **Team app:** a deactivated person is told "This phone number is not recognised." (`staff-auth.ts:181,238`).
